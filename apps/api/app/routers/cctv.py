"""CCTV table tracking.

A small agent on a café computer (apps/cctv-agent) reads the cameras on the café network, finds people
with an AI model, counts how many sit inside each table's outline, and reports the counts here every
second or two. This router turns those counts into a table state (free / occupied / needs cleaning),
keeps a visit history for the day's figures, and alerts the owner when a table waits too long to be cleaned.

Only counts and one small, latest picture per camera reach the server: no video, no faces, no recordings.
"""
import base64
import hashlib
import hmac
import json
import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional

from fastapi import APIRouter, BackgroundTasks, Depends, Header, HTTPException, Response
from pydantic import BaseModel, Field

from app.database import Session, now
from app.dependencies import get_db, auth, apply_postgres_rls
from app.models import CctvCamera, CctvTable, CctvVisit, CctvSetting, User
from app.services.push import notify_tenant

router = APIRouter(prefix="/cctv", tags=["cctv"])
log = logging.getLogger("easypos.cctv")

DHAKA = timezone(timedelta(hours=6))
CAMERA_OFFLINE_AFTER = timedelta(seconds=45)
MAX_SNAPSHOT_BYTES = 400_000
SETUP_ROLES = ("owner",)
VIEW_ROLES = ("owner", "manager", "cashier")


# ---------- schemas ----------
class CameraIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    key: Optional[str] = Field(default=None, max_length=30)
    active: bool = True
    sort_order: int = 0

class TableIn(BaseModel):
    camera_id: int
    label: str = Field(min_length=1, max_length=30)
    seats: int = Field(default=2, ge=1, le=30)
    polygon: List[List[float]] = Field(min_length=3, max_length=40)
    sort_order: int = 0

class SettingsIn(BaseModel):
    leave_grace_sec: int = Field(ge=10, le=900)
    dirty_alert_min: int = Field(ge=1, le=120)
    long_stay_min: int = Field(ge=10, le=600)

class ReportIn(BaseModel):
    camera_key: str = Field(min_length=1, max_length=30)
    counts: Dict[str, int] = {}          # table id -> people inside its outline
    people_total: int = 0                # everyone the camera sees
    snapshot_jpeg_b64: Optional[str] = None
    error: Optional[str] = Field(default=None, max_length=300)  # camera unreachable, etc.


# ---------- helpers ----------
def _aware(dt: Optional[datetime]) -> Optional[datetime]:
    """SQLite gives back naive datetimes; everything here is stored in UTC."""
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)

def _iso(dt):
    dt = _aware(dt)
    return dt.isoformat() if dt else None

def _role(u, roles):
    if u.get("role") not in roles:
        raise HTTPException(403, "Not allowed for your role")
    return u

def _settings(db, tid) -> CctvSetting:
    st = db.query(CctvSetting).filter_by(tenant_id=tid).first()
    if not st:
        st = CctvSetting(tenant_id=tid, leave_grace_sec=90, dirty_alert_min=5, long_stay_min=90)
        db.add(st)
        db.flush()
    return st

def _settings_dict(st: CctvSetting):
    return {"leave_grace_sec": st.leave_grace_sec or 90, "dirty_alert_min": st.dirty_alert_min or 5,
            "long_stay_min": st.long_stay_min or 90}

def _hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()

def _polygon(t: CctvTable):
    try:
        return json.loads(t.polygon_json or "[]")
    except ValueError:
        return []

def _clean_polygon(points: List[List[float]]):
    out = []
    for p in points:
        if len(p) != 2:
            raise HTTPException(400, "Each outline point needs an x and a y")
        out.append([round(min(1.0, max(0.0, float(p[0]))), 4), round(min(1.0, max(0.0, float(p[1]))), 4)])
    return out

def _next_camera_key(db, tid):
    taken = {c.key for c in db.query(CctvCamera).filter_by(tenant_id=tid).all()}
    n = 1
    while f"cam{n}" in taken:
        n += 1
    return f"cam{n}"

def _camera_dict(c: CctvCamera, at: datetime):
    seen = _aware(c.last_seen_at)
    return {"id": c.id, "key": c.key, "name": c.name, "active": bool(c.active), "sort_order": c.sort_order or 0,
            "online": bool(seen and at - seen < CAMERA_OFFLINE_AFTER), "last_seen_at": _iso(seen),
            "last_error": c.last_error, "people_now": c.people_now or 0,
            "has_snapshot": c.snapshot is not None, "snapshot_at": _iso(c.snapshot_at)}

def _table_dict(t: CctvTable, st: CctvSetting, at: datetime):
    since = _aware(t.state_since) or at
    mins = (at - since).total_seconds() / 60
    s = _settings_dict(st)
    return {"id": t.id, "camera_id": t.camera_id, "label": t.label, "seats": t.seats or 2, "sort_order": t.sort_order or 0,
            "polygon": _polygon(t), "state": t.state or "free", "state_since": _iso(since), "guests": t.guests or 0,
            "maybe_leaving": bool(t.state == "occupied" and t.empty_since),
            "long_stay": t.state == "occupied" and mins >= s["long_stay_min"],
            "late_clean": t.state == "dirty" and mins >= s["dirty_alert_min"]}


# ---------- the state machine ----------
def apply_count(db, t: CctvTable, people: int, at: datetime, grace_sec: int):
    """One camera reading for one table.

    free/dirty + people   -> occupied (a new visit starts)
    occupied + people     -> stays occupied, guest count updated
    occupied + empty      -> after `grace_sec` of being empty: needs cleaning (the visit ends when they left)
    """
    people = max(0, int(people))
    state = t.state or "free"
    if people > 0:
        t.empty_since = None
        if state == "occupied":
            t.guests = people
            v = db.get(CctvVisit, t.visit_id) if t.visit_id else None
            if v and people > (v.max_guests or 0):
                v.max_guests = people
            return
        v = CctvVisit(tenant_id=t.tenant_id, table_id=t.id, started_at=at, max_guests=people,
                      seated_at_dirty=(state == "dirty"))
        if state == "dirty" and t.visit_id:
            old = db.get(CctvVisit, t.visit_id)
            if old and not old.cleaned_at:
                old.cleaned_at = at  # never cleaned, but the table is in use again
        db.add(v)
        db.flush()
        t.visit_id, t.state, t.state_since, t.guests, t.last_alert_at = v.id, "occupied", at, people, None
        return
    if state != "occupied":
        return
    if not t.empty_since:
        t.empty_since = at
        return
    left_at = _aware(t.empty_since)
    if (at - left_at).total_seconds() >= grace_sec:
        v = db.get(CctvVisit, t.visit_id) if t.visit_id else None
        if v:
            v.ended_at = left_at
        t.state, t.state_since, t.guests, t.empty_since, t.last_alert_at = "dirty", left_at, 0, None, None


def _mark_free(db, t: CctvTable, user_id: Optional[int], at: datetime):
    v = db.get(CctvVisit, t.visit_id) if t.visit_id else None
    if v:
        if not v.ended_at:
            v.ended_at = at
        if not v.cleaned_at:
            v.cleaned_at, v.cleaned_by = at, user_id
    t.state, t.state_since, t.guests, t.empty_since, t.last_alert_at, t.visit_id = "free", at, 0, None, None, None


def _send_alerts(tenant_id: int, messages: List[str]):
    db = Session()
    try:
        apply_postgres_rls(db, tenant_id)
        owners = [u.id for u in db.query(User).filter_by(tenant_id=tenant_id, role="owner").all()]
        for body in messages:
            notify_tenant(db, tenant_id, owners, "Table needs cleaning", body, url="/")
    except Exception as e:  # alerts must never break the agent's report
        log.warning("CCTV alert failed: %s", e)
    finally:
        db.close()


# ---------- agent (café computer) ----------
def _agent_tenant(db, token: Optional[str]) -> CctvSetting:
    if not token or "." not in token:
        raise HTTPException(401, "Missing CCTV agent key")
    tid_s, secret = token.split(".", 1)
    try:
        tid = int(tid_s)
    except ValueError:
        raise HTTPException(401, "Invalid CCTV agent key")
    apply_postgres_rls(db, tid)
    st = db.query(CctvSetting).filter_by(tenant_id=tid).first()
    if not st or not st.agent_token_hash or not hmac.compare_digest(st.agent_token_hash, _hash_secret(secret)):
        raise HTTPException(401, "Invalid CCTV agent key. Make a new one in CCTV > Setup.")
    return st


@router.get("/agent/config")
def agent_config(x_cctv_key: Optional[str] = Header(None), db=Depends(get_db)):
    st = _agent_tenant(db, x_cctv_key)
    tid = st.tenant_id
    cams = db.query(CctvCamera).filter_by(tenant_id=tid, active=True).order_by(CctvCamera.sort_order, CctvCamera.id).all()
    tables = db.query(CctvTable).filter_by(tenant_id=tid).all()
    st.agent_last_seen_at = now()
    db.commit()
    return {"cameras": [{"key": c.key, "name": c.name,
                         "tables": [{"id": t.id, "label": t.label, "polygon": _polygon(t)} for t in tables if t.camera_id == c.id]}
                        for c in cams]}


@router.post("/agent/report")
def agent_report(b: ReportIn, bg: BackgroundTasks, x_cctv_key: Optional[str] = Header(None), db=Depends(get_db)):
    st = _agent_tenant(db, x_cctv_key)
    tid, at = st.tenant_id, now()
    cam = db.query(CctvCamera).filter_by(tenant_id=tid, key=b.camera_key).first()
    if not cam:
        raise HTTPException(404, f"No camera '{b.camera_key}' in CCTV > Setup")
    st.agent_last_seen_at = at
    if b.error:
        cam.last_error = b.error
        db.commit()
        return {"ok": True}
    cam.last_seen_at, cam.last_error, cam.people_now = at, None, max(0, b.people_total)
    if b.snapshot_jpeg_b64:
        try:
            raw = base64.b64decode(b.snapshot_jpeg_b64, validate=True)
        except Exception:
            raise HTTPException(400, "Snapshot is not valid base64")
        if len(raw) > MAX_SNAPSHOT_BYTES:
            raise HTTPException(413, "Snapshot too large; send a smaller picture")
        if raw[:2] != b"\xff\xd8":
            raise HTTPException(400, "Snapshot must be a JPEG")
        cam.snapshot, cam.snapshot_at = raw, at

    s = _settings_dict(st)
    alerts = []
    for t in db.query(CctvTable).filter_by(tenant_id=tid, camera_id=cam.id).all():
        if str(t.id) in b.counts:
            apply_count(db, t, b.counts[str(t.id)], at, s["leave_grace_sec"])
        if t.state == "dirty":
            waited = at - (_aware(t.state_since) or at)
            last = _aware(t.last_alert_at)
            if waited >= timedelta(minutes=s["dirty_alert_min"]) and (not last or at - last >= timedelta(minutes=15)):
                t.last_alert_at = at
                alerts.append(f"{t.label} has waited {int(waited.total_seconds() // 60)} min to be cleaned.")
    db.commit()
    if alerts:
        bg.add_task(_send_alerts, tid, alerts)
    return {"ok": True}


# ---------- staff app ----------
@router.get("/board")
def board(u=Depends(auth), db=Depends(get_db)):
    _role(u, VIEW_ROLES)
    tid, at = u["tid"], now()
    apply_postgres_rls(db, tid)
    st = _settings(db, tid)
    cams = db.query(CctvCamera).filter_by(tenant_id=tid).order_by(CctvCamera.sort_order, CctvCamera.id).all()
    tables = db.query(CctvTable).filter_by(tenant_id=tid).order_by(CctvTable.sort_order, CctvTable.id).all()
    seen = _aware(st.agent_last_seen_at)
    db.commit()
    return {"server_now": _iso(at), "settings": _settings_dict(st),
            "agent": {"has_key": bool(st.agent_token_hash), "key_hint": st.agent_token_hint,
                      "online": bool(seen and at - seen < CAMERA_OFFLINE_AFTER), "last_seen_at": _iso(seen)},
            "cameras": [_camera_dict(c, at) for c in cams],
            "tables": [_table_dict(t, st, at) for t in tables]}


@router.get("/cameras/{cid}/snapshot")
def snapshot(cid: int, u=Depends(auth), db=Depends(get_db)):
    _role(u, VIEW_ROLES)
    apply_postgres_rls(db, u["tid"])
    c = db.query(CctvCamera).filter_by(id=cid, tenant_id=u["tid"]).first()
    if not c or c.snapshot is None:
        raise HTTPException(404, "No picture from this camera yet")
    return Response(content=bytes(c.snapshot), media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@router.post("/tables/{table_id}/free")
def mark_free(table_id: int, u=Depends(auth), db=Depends(get_db)):
    """Staff cleaned the table (or the camera got it wrong and the table is actually free)."""
    _role(u, VIEW_ROLES)
    apply_postgres_rls(db, u["tid"])
    t = db.query(CctvTable).filter_by(id=table_id, tenant_id=u["tid"]).first()
    if not t:
        raise HTTPException(404, "Table not found")
    _mark_free(db, t, u.get("uid"), now())
    db.commit()
    return {"ok": True}


# ---------- setup (owner) ----------
@router.post("/cameras")
def add_camera(b: CameraIn, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    tid = u["tid"]
    apply_postgres_rls(db, tid)
    key = (b.key or "").strip().lower() or _next_camera_key(db, tid)
    if not key.replace("_", "").replace("-", "").isalnum():
        raise HTTPException(400, "Camera key: letters, numbers, - and _ only")
    if db.query(CctvCamera).filter_by(tenant_id=tid, key=key).first():
        raise HTTPException(409, f"There is already a camera with key '{key}'")
    c = CctvCamera(tenant_id=tid, key=key, name=b.name.strip(), active=b.active, sort_order=b.sort_order)
    db.add(c)
    db.commit()
    return _camera_dict(c, now())


@router.put("/cameras/{cid}")
def edit_camera(cid: int, b: CameraIn, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    apply_postgres_rls(db, u["tid"])
    c = db.query(CctvCamera).filter_by(id=cid, tenant_id=u["tid"]).first()
    if not c:
        raise HTTPException(404, "Camera not found")
    c.name, c.active, c.sort_order = b.name.strip(), b.active, b.sort_order
    db.commit()
    return _camera_dict(c, now())


@router.delete("/cameras/{cid}")
def delete_camera(cid: int, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    apply_postgres_rls(db, u["tid"])
    c = db.query(CctvCamera).filter_by(id=cid, tenant_id=u["tid"]).first()
    if not c:
        raise HTTPException(404, "Camera not found")
    if db.query(CctvTable).filter_by(tenant_id=u["tid"], camera_id=c.id).count():
        raise HTTPException(400, "Delete this camera's tables first")
    db.delete(c)
    db.commit()
    return {"ok": True}


@router.post("/tables")
def add_table(b: TableIn, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    tid = u["tid"]
    apply_postgres_rls(db, tid)
    if not db.query(CctvCamera).filter_by(id=b.camera_id, tenant_id=tid).first():
        raise HTTPException(404, "Camera not found")
    t = CctvTable(tenant_id=tid, camera_id=b.camera_id, label=b.label.strip(), seats=b.seats, sort_order=b.sort_order,
                  polygon_json=json.dumps(_clean_polygon(b.polygon)), state="free", state_since=now(), guests=0)
    db.add(t)
    db.commit()
    return _table_dict(t, _settings(db, tid), now())


@router.put("/tables/{table_id}")
def edit_table(table_id: int, b: TableIn, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    tid = u["tid"]
    apply_postgres_rls(db, tid)
    t = db.query(CctvTable).filter_by(id=table_id, tenant_id=tid).first()
    if not t:
        raise HTTPException(404, "Table not found")
    if not db.query(CctvCamera).filter_by(id=b.camera_id, tenant_id=tid).first():
        raise HTTPException(404, "Camera not found")
    t.camera_id, t.label, t.seats, t.sort_order = b.camera_id, b.label.strip(), b.seats, b.sort_order
    t.polygon_json = json.dumps(_clean_polygon(b.polygon))
    db.commit()
    return _table_dict(t, _settings(db, tid), now())


@router.delete("/tables/{table_id}")
def delete_table(table_id: int, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    apply_postgres_rls(db, u["tid"])
    t = db.query(CctvTable).filter_by(id=table_id, tenant_id=u["tid"]).first()
    if not t:
        raise HTTPException(404, "Table not found")
    db.query(CctvVisit).filter_by(tenant_id=u["tid"], table_id=t.id).delete()
    db.delete(t)
    db.commit()
    return {"ok": True}


@router.put("/settings")
def save_settings(b: SettingsIn, u=Depends(auth), db=Depends(get_db)):
    _role(u, SETUP_ROLES)
    apply_postgres_rls(db, u["tid"])
    st = _settings(db, u["tid"])
    st.leave_grace_sec, st.dirty_alert_min, st.long_stay_min = b.leave_grace_sec, b.dirty_alert_min, b.long_stay_min
    db.commit()
    return _settings_dict(st)


@router.post("/agent-key")
def new_agent_key(u=Depends(auth), db=Depends(get_db)):
    """Makes a new key for the café computer. Shown once; the old key stops working."""
    _role(u, SETUP_ROLES)
    tid = u["tid"]
    apply_postgres_rls(db, tid)
    st = _settings(db, tid)
    secret = secrets.token_urlsafe(24)
    st.agent_token_hash, st.agent_token_hint = _hash_secret(secret), secret[-4:]
    db.commit()
    return {"key": f"{tid}.{secret}"}


# ---------- figures ----------
@router.get("/stats")
def stats(day: Optional[str] = None, u=Depends(auth), db=Depends(get_db)):
    """One day's visits (Dhaka time): guests seated, how long they stayed, how long tables waited to be cleaned."""
    _role(u, VIEW_ROLES)
    tid, at = u["tid"], now()
    apply_postgres_rls(db, tid)
    try:
        d = datetime.strptime(day, "%Y-%m-%d").date() if day else at.astimezone(DHAKA).date()
    except ValueError:
        raise HTTPException(400, "day must look like 2026-12-07")
    start = datetime(d.year, d.month, d.day, tzinfo=DHAKA).astimezone(timezone.utc)
    end = start + timedelta(days=1)
    tables = {t.id: t for t in db.query(CctvTable).filter_by(tenant_id=tid).all()}
    visits = (db.query(CctvVisit).filter(CctvVisit.tenant_id == tid, CctvVisit.started_at >= start, CctvVisit.started_at < end)
              .order_by(CctvVisit.started_at).all())

    def mins(a, b):
        return ((_aware(b) - _aware(a)).total_seconds() / 60) if a and b else None

    per = {tid_: {"table_id": tid_, "label": t.label, "visits": 0, "guests": 0, "stay": [], "clean_wait": [], "seated_dirty": 0}
           for tid_, t in tables.items()}
    hours = [0] * 24
    for v in visits:
        p = per.get(v.table_id)
        if not p:
            continue
        p["visits"] += 1
        p["guests"] += v.max_guests or 0
        p["seated_dirty"] += 1 if v.seated_at_dirty else 0
        stay = mins(v.started_at, v.ended_at or at)
        if stay is not None:
            p["stay"].append(stay)
        if v.ended_at and v.cleaned_at:
            p["clean_wait"].append(mins(v.ended_at, v.cleaned_at))
        hours[_aware(v.started_at).astimezone(DHAKA).hour] += 1

    def avg(xs):
        return round(sum(xs) / len(xs), 1) if xs else None

    rows = []
    for p in sorted(per.values(), key=lambda r: (tables[r["table_id"]].sort_order or 0, r["table_id"])):
        rows.append({"table_id": p["table_id"], "label": p["label"], "visits": p["visits"], "guests": p["guests"],
                     "avg_stay_min": avg(p["stay"]), "longest_stay_min": round(max(p["stay"]), 1) if p["stay"] else None,
                     "avg_clean_wait_min": avg(p["clean_wait"]), "seated_at_dirty": p["seated_dirty"]})
    all_stay = [x for p in per.values() for x in p["stay"]]
    all_clean = [x for p in per.values() for x in p["clean_wait"]]
    return {"day": d.isoformat(), "visits": len(visits), "guests": sum(r["guests"] for r in rows),
            "avg_stay_min": avg(all_stay), "avg_clean_wait_min": avg(all_clean),
            "seated_at_dirty": sum(r["seated_at_dirty"] for r in rows),
            "busiest_hour": (max(range(24), key=lambda h: hours[h]) if any(hours) else None),
            "visits_by_hour": hours, "tables": rows}
