"""Bazaar requisitions: chef submits a free-typed list, AI sorts it by shop,
the owner/manager edits and approves, then sends each shop its part on WhatsApp
(tap-to-send links from the approver's own WhatsApp)."""
import logging
import re
import statistics
from datetime import timedelta, timezone
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.exc import IntegrityError

from app.database import Session, now
from app.dependencies import get_db, auth, apply_postgres_rls
from app.models import (
    Tenant, User, BazaarShop, BazaarItemRoute,
    BazaarRequisition, BazaarRequisitionLine, BazaarSend, BazaarSetting, BazaarPushSub,
)
from app.services.push import notify_tenant, vapid_keys
from app.security import hp, vp
from app.services.bazaar_parser import parse_requisition, normalize_key, item_key_from_text, ai_available, LAST_AI_ERROR
from app.services.bangla import dict_bn, translate_bn, has_bangla, has_latin, qty_bn, date_bn, bn_digits

router = APIRouter(prefix="/bazaar", tags=["bazaar"])
log = logging.getLogger("easypos.bazaar")
SORTING_STALE = timedelta(minutes=6)  # a "sorting" list older than this lost its background job (restart)

APPROVERS = ("owner",)
DHAKA = timezone(timedelta(hours=6))


# ---------- schemas ----------
class ShopIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    phone: str = Field(min_length=6, max_length=20)
    sells: str = ""
    active: bool = True
    sort_order: int = 0

class RequisitionIn(BaseModel):
    raw_text: str = Field(min_length=1, max_length=5000)
    note: Optional[str] = None
    needed_by: Optional[str] = None
    client_uuid: Optional[str] = None

class LineEditIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    name_bn: Optional[str] = Field(default=None, max_length=120)
    qty: Optional[float] = None
    unit: str = ""
    shop_id: Optional[int] = None

class LinesUpdateIn(BaseModel):
    lines: List[LineEditIn]
    note: Optional[str] = None
    needed_by: Optional[str] = None

class SettingsIn(BaseModel):
    manager_phone: Optional[str] = Field(default=None, max_length=20)
    business_name_bn: Optional[str] = Field(default=None, max_length=60)
    learning_days: Optional[int] = Field(default=None, ge=0, le=365)  # None = unchanged
    restart_learning: bool = False

class PushSubIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=2000)
    keys: dict

class RejectIn(BaseModel):
    reason: str = ""

class SentIn(BaseModel):
    shop_id: int

class OutboxSentIn(BaseModel):
    shop_id: int
    requisition_ids: List[int] = Field(min_length=1, max_length=200)

class ChefIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    emp_id: Optional[str] = Field(default=None, max_length=20)  # auto-assigned when empty
    password: str = Field(min_length=4, max_length=64)


# ---------- helpers ----------
def _approver(u):
    if u.get("role") not in APPROVERS:
        raise HTTPException(403, "Only the owner can approve and send bazaar lists")
    return u

def _shops(db, tid, active_only=True):
    q = db.query(BazaarShop).filter_by(tenant_id=tid)
    if active_only:
        q = q.filter_by(active=True)
    return q.order_by(BazaarShop.sort_order.asc(), BazaarShop.name.asc()).all()

def _shop_dict(s: BazaarShop):
    return {"id": s.id, "name": s.name, "phone": s.phone, "sells": s.sells or "",
            "active": bool(s.active), "sort_order": s.sort_order or 0, "wa_number": wa_number(s.phone)}

def _routes(db, tid):
    return {
        r.item_key: {"display_name": r.display_name, "shop_id": r.shop_id, "unit": r.unit, "name_bn": r.name_bn}
        for r in db.query(BazaarItemRoute).filter_by(tenant_id=tid).all()
    }

def _settings(db, tid) -> BazaarSetting:
    st = db.query(BazaarSetting).filter_by(tenant_id=tid).first()
    if not st:
        st = BazaarSetting(tenant_id=tid)
        db.add(st)
        db.flush()
    return st

def _fill_bangla(lines: List[dict], routes: dict, translate: bool = True, timeout_ms: Optional[int] = None):
    """Bangla name where we can get one: owner's earlier choice, dictionary, then Gemini.
    Optional: a line without one goes to the shop under the name the chef typed."""
    for ln in lines:
        if ln.get("name_bn") and has_bangla(ln["name_bn"]):
            continue
        route = routes.get(normalize_key(ln["name"]))
        ln["name_bn"] = ln["name"] if has_bangla(ln["name"]) else ((route or {}).get("name_bn") or dict_bn(ln["name"]))
    missing = [ln["name"] for ln in lines if not ln.get("name_bn")]
    found = translate_bn(missing, timeout_ms) if (missing and translate) else {}
    for ln in lines:
        if not ln.get("name_bn"):
            ln["name_bn"] = found.get(ln["name"].strip())
    return lines

def _to_bangla(text: Optional[str]) -> Optional[str]:
    """Free text (needed-by time, note) for the shop message. Keeps the original if it can't be translated."""
    if not text or not has_latin(text):
        return text
    return translate_bn([text]).get(text.strip()) or text

def _get_req(db, tid, rid) -> BazaarRequisition:
    r = db.query(BazaarRequisition).filter_by(tenant_id=tid, id=rid).first()
    if not r:
        raise HTTPException(404, "Bazaar list not found")
    return r

def wa_number(phone: str) -> str:
    """Bangladesh-friendly: 01712345678 -> 8801712345678."""
    d = re.sub(r"\D", "", phone or "")
    if d.startswith("00"):
        d = d[2:]
    if len(d) == 11 and d.startswith("01"):
        d = "88" + d
    elif len(d) == 10 and d.startswith("1"):
        d = "880" + d
    return d

def _delivery_day(dt=None) -> str:
    """Date printed on messages to shops: the day after sending (bazaar is bought for tomorrow), Dhaka time."""
    return date_bn(_local(dt or now()) + timedelta(days=1))


def _local(dt):
    if not dt:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(DHAKA)

def _serialize(db, r: BazaarRequisition, shops_by_id=None):
    shops_by_id = shops_by_id or {s.id: s for s in _shops(db, r.tenant_id, active_only=False)}
    lines = (db.query(BazaarRequisitionLine)
             .filter_by(tenant_id=r.tenant_id, requisition_id=r.id)
             .order_by(BazaarRequisitionLine.sort.asc(), BazaarRequisitionLine.id.asc()).all())
    sends = db.query(BazaarSend).filter_by(tenant_id=r.tenant_id, requisition_id=r.id).all()
    creator = db.get(User, r.created_by) if r.created_by else None
    approver = db.get(User, r.approved_by) if r.approved_by else None
    return {
        "id": r.id,
        "status": r.status,
        "parser": _parser_state(r),
        "raw_text": r.raw_text,
        "note": r.note,
        "needed_by": r.needed_by,
        "note_bn": r.note_bn,
        "needed_by_bn": r.needed_by_bn,
        "reject_reason": r.reject_reason,
        "created_by": creator.name if creator else None,
        "created_at": _local(r.created_at).isoformat() if r.created_at else None,
        "approved_by": approver.name if approver else None,
        "approved_at": _local(r.approved_at).isoformat() if r.approved_at else None,
        "sent_shop_ids": sorted({s.shop_id for s in sends}),
        "lines": [{
            "id": ln.id,
            "name": ln.name,
            "name_bn": ln.name_bn,
            "qty": ln.qty,
            "unit": ln.unit or "",
            "shop_id": ln.shop_id,
            "shop_name": shops_by_id[ln.shop_id].name if ln.shop_id in shops_by_id else None,
            "flagged": bool(ln.flagged),
            "flag_reason": ln.flag_reason,
            "original_text": ln.original_text,
        } for ln in lines],
    }

def _parser_state(r: BazaarRequisition) -> str:
    if r.parser == "sorting" and r.created_at:
        created = r.created_at if r.created_at.tzinfo else r.created_at.replace(tzinfo=timezone.utc)
        if now() - created > SORTING_STALE:
            return "rules"
    return r.parser or "rules"

def _ai_sort(rid: int, tid: int):
    """Runs after the chef's list is saved, so the chef never waits on Gemini.
    Replaces the quick rule-based lines with the AI's, unless the owner already touched the list."""
    db = Session()
    try:
        apply_postgres_rls(db, tid)
        r = db.query(BazaarRequisition).filter_by(tenant_id=tid, id=rid).first()
        if not r or r.parser != "sorting":
            return
        shops = [_shop_dict(s) for s in _shops(db, tid)]
        routes = _routes(db, tid)
        lines, parser = parse_requisition(r.raw_text, shops, routes)
        _fill_bangla(lines, routes, timeout_ms=90_000)  # background: no gateway limit
        _review_hints(db, tid, lines)
        db.refresh(r)
        if r.status != "pending" or r.parser != "sorting":
            return  # owner edited, approved or rejected meanwhile: keep their version
        if lines:
            _replace_lines(db, r, lines)
        r.parser = parser
        db.commit()
    except Exception:
        log.exception("Bazaar background sorting failed for list %s", rid)
        db.rollback()
        try:
            r = db.query(BazaarRequisition).filter_by(tenant_id=tid, id=rid).first()
            if r and r.parser == "sorting":
                r.parser = "rules"
                db.commit()
        except Exception:
            db.rollback()
    finally:
        db.close()

def _learning(db, tid) -> dict:
    """Learning stage: the first N days (default 30) every shop the AI guesses is highlighted to confirm."""
    st = db.query(BazaarSetting).filter_by(tenant_id=tid).first()
    days = 30 if not st or st.learning_days is None else st.learning_days
    start = st.learning_started_at if st else None
    if not start:
        first = db.query(BazaarRequisition).filter_by(tenant_id=tid).order_by(BazaarRequisition.id.asc()).first()
        start = first.created_at if first else None
    start = start or now()
    if start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    day = max(1, (now() - start).days + 1)
    learned = db.query(BazaarItemRoute).filter_by(tenant_id=tid).count()
    return {"active": days > 0 and day <= days, "day": min(day, days) if days else day, "days": days, "learned_items": learned}

def _usual_qty(db, tid) -> dict:
    """(item, unit) -> median quantity over the last 90 days of approved lists (3+ orders only)."""
    since = now() - timedelta(days=90)
    rows = (db.query(BazaarRequisitionLine.name, BazaarRequisitionLine.qty, BazaarRequisitionLine.unit)
            .join(BazaarRequisition, BazaarRequisition.id == BazaarRequisitionLine.requisition_id)
            .filter(BazaarRequisition.tenant_id == tid, BazaarRequisition.status == "approved",
                    BazaarRequisition.created_at >= since, BazaarRequisitionLine.qty.isnot(None))
            .all())
    seen = {}
    for name, qty, unit in rows:
        seen.setdefault((normalize_key(name), unit or ""), []).append(qty)
    return {k: statistics.median(v) for k, v in seen.items() if len(v) >= 3}

def _add_reason(ln: dict, reason: str):
    reasons = [r for r in (ln.get("flag_reason") or "").split("; ") if r]
    if reason not in reasons:
        reasons.append(reason)
    ln["flag_reason"], ln["flagged"] = "; ".join(reasons), True

def _review_hints(db, tid, lines: List[dict]):
    """Highlights for the owner: unusual amounts, and (in the learning stage) shops the AI only guessed."""
    usual = _usual_qty(db, tid)
    stage = _learning(db, tid)
    for ln in lines:
        m = usual.get((normalize_key(ln["name"]), ln.get("unit") or ""))
        q = ln.get("qty")
        if m and q and (q > m * 2.5 or q < m / 2.5):
            _add_reason(ln, f"Unusual amount: usually about {m:g} {ln.get('unit') or ''}".strip())
        if stage["active"] and ln.get("shop_id") and ln.get("shop_source") == "guess":
            _add_reason(ln, f"Check the shop (learning, day {stage['day']} of {stage['days']})")
    return lines

def _notify_new_list(rid: int, tid: int, sender_id: int):
    db = Session()
    try:
        apply_postgres_rls(db, tid)
        r = db.query(BazaarRequisition).filter_by(tenant_id=tid, id=rid).first()
        if not r:
            return
        owners = [x.id for x in db.query(User).filter(User.tenant_id == tid, User.role.in_(APPROVERS)).all()
                  if x.id != sender_id]
        sender = db.get(User, sender_id)
        n = db.query(BazaarRequisitionLine).filter_by(tenant_id=tid, requisition_id=rid).count()
        notify_tenant(db, tid, owners, f"New bazaar list #{rid}",
                      f"{sender.name if sender else 'Chef'} · {n} item{'s' if n != 1 else ''} · tap to approve", "/")
    except Exception:
        log.exception("Bazaar push notification failed")
    finally:
        db.close()

def _replace_lines(db, r: BazaarRequisition, lines: List[dict]):
    db.query(BazaarRequisitionLine).filter_by(tenant_id=r.tenant_id, requisition_id=r.id).delete()
    for i, ln in enumerate(lines):
        db.add(BazaarRequisitionLine(
            tenant_id=r.tenant_id, requisition_id=r.id, sort=i,
            name=ln["name"].strip(), name_bn=(ln.get("name_bn") or "").strip() or None, qty=ln.get("qty"), unit=(ln.get("unit") or "").strip(),
            shop_id=ln.get("shop_id"), flagged=bool(ln.get("flagged")),
            flag_reason=ln.get("flag_reason"), original_text=ln.get("original_text"),
        ))


# ---------- shops ----------
@router.get("/shops")
def list_shops(include_inactive: bool = False, u=Depends(auth), db=Depends(get_db)):
    apply_postgres_rls(db, u["tid"])
    return [_shop_dict(s) for s in _shops(db, u["tid"], active_only=not include_inactive)]

@router.post("/shops")
def create_shop(b: ShopIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    if len(wa_number(b.phone)) < 10:
        raise HTTPException(400, "Enter a valid WhatsApp number, e.g. 01712345678")
    s = BazaarShop(tenant_id=u["tid"], name=b.name.strip(), phone=b.phone.strip(),
                   sells=b.sells.strip(), active=b.active, sort_order=b.sort_order)
    db.add(s)
    db.commit()
    return _shop_dict(s)

@router.put("/shops/{shop_id}")
def update_shop(shop_id: int, b: ShopIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    s = db.query(BazaarShop).filter_by(tenant_id=u["tid"], id=shop_id).first()
    if not s:
        raise HTTPException(404, "Shop not found")
    if len(wa_number(b.phone)) < 10:
        raise HTTPException(400, "Enter a valid WhatsApp number, e.g. 01712345678")
    s.name, s.phone, s.sells = b.name.strip(), b.phone.strip(), b.sells.strip()
    s.active, s.sort_order = b.active, b.sort_order
    db.commit()
    return _shop_dict(s)


# ---------- chef accounts ----------
@router.get("/chefs")
def list_chefs(u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    chefs = db.query(User).filter_by(tenant_id=u["tid"], role="chef").order_by(User.name.asc()).all()
    return [{"id": c.id, "name": c.name, "emp_id": c.emp_id} for c in chefs]

@router.post("/chefs")
def create_chef(b: ChefIn, u=Depends(auth), db=Depends(get_db)):
    if u.get("role") != "owner":
        raise HTTPException(403, "Only the owner can add chef accounts")
    apply_postgres_rls(db, u["tid"])
    emp_id = (b.emp_id or "").strip()
    if not emp_id:
        n = 2001
        while db.query(User).filter_by(tenant_id=u["tid"], emp_id=str(n)).first():
            n += 1
        emp_id = str(n)
    if db.query(User).filter_by(tenant_id=u["tid"], emp_id=emp_id).first():
        raise HTTPException(400, f"Employee ID {emp_id} is already used")
    # Password-only login matches the first account with that password, so passwords must be unique
    for other in db.query(User).filter_by(tenant_id=u["tid"]).all():
        if vp(b.password, other.pw):
            raise HTTPException(400, "That password is already used by another account. Choose a different one.")
    c = User(tenant_id=u["tid"], branch_id=u.get("branch_id"), emp_id=emp_id,
             name=b.name.strip(), role="chef", pw=hp(b.password))
    db.add(c)
    db.commit()
    return {"id": c.id, "name": c.name, "emp_id": c.emp_id}


# ---------- requisitions ----------
@router.get("/status")
def bazaar_status(u=Depends(auth), db=Depends(get_db)):
    apply_postgres_rls(db, u["tid"])
    pending = 0
    if u.get("role") in APPROVERS:
        pending = db.query(BazaarRequisition).filter_by(tenant_id=u["tid"], status="pending").count()
    st = db.query(BazaarSetting).filter_by(tenant_id=u["tid"]).first()
    return {"ai_enabled": ai_available(), "pending": pending,
            "ai_error": LAST_AI_ERROR["message"] if u.get("role") in APPROVERS else None,
            "learning": _learning(db, u["tid"]) if u.get("role") in APPROVERS else None,
            "shops": db.query(BazaarShop).filter_by(tenant_id=u["tid"], active=True).count(),
            "manager_wa": wa_number(st.manager_phone) if st and st.manager_phone else None}

@router.get("/settings")
def get_settings(u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    st = db.query(BazaarSetting).filter_by(tenant_id=u["tid"]).first()
    tenant = db.get(Tenant, u["tid"])
    return {"manager_phone": st.manager_phone if st else "",
            "business_name_bn": (st.business_name_bn if st and st.business_name_bn else "") ,
            "default_business_name": tenant.name if tenant else "",
            "learning": _learning(db, u["tid"])}

@router.put("/settings")
def save_settings(b: SettingsIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    phone = (b.manager_phone or "").strip()
    if phone and len(wa_number(phone)) < 10:
        raise HTTPException(400, "Enter a valid WhatsApp number, e.g. 01712345678")
    st = _settings(db, u["tid"])
    st.manager_phone = phone or None
    st.business_name_bn = (b.business_name_bn or "").strip() or None
    if b.learning_days is not None:
        st.learning_days = b.learning_days
    if b.restart_learning:
        st.learning_started_at = now()
    db.commit()
    return {"manager_phone": st.manager_phone or "", "business_name_bn": st.business_name_bn or "",
            "learning": _learning(db, u["tid"])}

# ---------- phone notifications (Web Push) ----------
@router.get("/push/key")
def push_key(u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    return {"public_key": vapid_keys(db)[0]}

@router.post("/push/subscribe")
def push_subscribe(b: PushSubIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    p256dh, auth_key = (b.keys or {}).get("p256dh"), (b.keys or {}).get("auth")
    if not p256dh or not auth_key:
        raise HTTPException(400, "This browser did not give push keys")
    sub = db.query(BazaarPushSub).filter_by(endpoint=b.endpoint).first()
    if sub:
        sub.tenant_id, sub.user_id, sub.p256dh, sub.auth = u["tid"], u["uid"], p256dh, auth_key
    else:
        db.add(BazaarPushSub(tenant_id=u["tid"], user_id=u["uid"], endpoint=b.endpoint, p256dh=p256dh, auth=auth_key))
    db.commit()
    return {"ok": True}

@router.post("/push/unsubscribe")
def push_unsubscribe(b: PushSubIn, u=Depends(auth), db=Depends(get_db)):
    apply_postgres_rls(db, u["tid"])
    db.query(BazaarPushSub).filter_by(endpoint=b.endpoint, user_id=u["uid"]).delete()
    db.commit()
    return {"ok": True}

@router.post("/push/test")
def push_test(u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    sent = notify_tenant(db, u["tid"], [u["uid"]], "Bazaar alerts are on", "You'll get a notification like this when a chef sends a list.")
    if not sent:
        raise HTTPException(400, "No phone is subscribed yet, or the push service refused it")
    return {"sent": sent}

@router.post("/requisitions")
def submit_requisition(b: RequisitionIn, background: BackgroundTasks, u=Depends(auth), db=Depends(get_db)):
    if u.get("role") not in ("chef",) + APPROVERS:
        raise HTTPException(403, "Only chefs or managers can submit a bazaar list")
    apply_postgres_rls(db, u["tid"])
    if b.client_uuid:
        dup = db.query(BazaarRequisition).filter_by(tenant_id=u["tid"], client_uuid=b.client_uuid).first()
        if dup:
            return _serialize(db, dup)
    shops = [_shop_dict(s) for s in _shops(db, u["tid"])]
    routes = _routes(db, u["tid"])
    # Save straight away with the quick parser; Gemini sorts it in the background (it can take 20-40 s,
    # which used to hit the 60 s gateway limit and show the chef a 504).
    use_ai = ai_available()
    lines, parser = parse_requisition(b.raw_text, shops, routes, use_ai=False)
    _fill_bangla(lines, routes, translate=not use_ai)
    _review_hints(db, u["tid"], lines)
    if use_ai:
        parser = "sorting"
    if not lines:
        raise HTTPException(400, "Couldn't find any items in that list")
    r = BazaarRequisition(
        tenant_id=u["tid"], client_uuid=b.client_uuid, raw_text=b.raw_text.strip(),
        note=(b.note or "").strip() or None, needed_by=(b.needed_by or "").strip() or None,
        status="pending", parser=parser, created_by=u["uid"],
    )
    db.add(r)
    try:
        db.flush()
    except IntegrityError:
        db.rollback()
        dup = db.query(BazaarRequisition).filter_by(tenant_id=u["tid"], client_uuid=b.client_uuid).first()
        return _serialize(db, dup)
    _replace_lines(db, r, lines)
    db.commit()
    if use_ai:
        background.add_task(_ai_sort, r.id, u["tid"])
    background.add_task(_notify_new_list, r.id, u["tid"], u["uid"])
    return _serialize(db, r)

@router.get("/requisitions")
def list_requisitions(status: Optional[str] = None, limit: int = 50, u=Depends(auth), db=Depends(get_db)):
    apply_postgres_rls(db, u["tid"])
    q = db.query(BazaarRequisition).filter_by(tenant_id=u["tid"])
    if u.get("role") not in APPROVERS:
        q = q.filter_by(created_by=u["uid"])  # chefs see only their own lists
    if status:
        q = q.filter(BazaarRequisition.status.in_(status.split(",")))
    rows = q.order_by(BazaarRequisition.id.desc()).limit(max(1, min(limit, 200))).all()
    shops_by_id = {s.id: s for s in _shops(db, u["tid"], active_only=False)}
    return [_serialize(db, r, shops_by_id) for r in rows]

@router.get("/requisitions/{rid}")
def get_requisition(rid: int, u=Depends(auth), db=Depends(get_db)):
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if u.get("role") not in APPROVERS and r.created_by != u["uid"]:
        raise HTTPException(404, "Bazaar list not found")
    return _serialize(db, r)

@router.put("/requisitions/{rid}/lines")
def update_lines(rid: int, b: LinesUpdateIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if r.status != "pending":
        raise HTTPException(400, "This list is already approved or rejected")
    valid = {s.id for s in _shops(db, u["tid"])}
    lines = []
    for ln in b.lines:
        if ln.shop_id is not None and ln.shop_id not in valid:
            raise HTTPException(400, f"Unknown shop for {ln.name}")
        reasons = []
        if ln.shop_id is None:
            reasons.append("No shop found: pick one")
        if ln.qty is None:
            reasons.append("No quantity")
        lines.append({"name": ln.name, "name_bn": ln.name_bn if has_bangla(ln.name_bn) else None,
                      "qty": ln.qty if (ln.qty or 0) > 0 else None, "unit": ln.unit,
                      "shop_id": ln.shop_id, "flagged": bool(reasons),
                      "flag_reason": "; ".join(reasons) or None, "original_text": None})
    if not lines:
        raise HTTPException(400, "A list needs at least one item")
    _fill_bangla(lines, _routes(db, u["tid"]))
    _replace_lines(db, r, lines)
    if r.parser == "sorting":
        r.parser = "rules"  # the owner's edit wins over a background sort still running
    if b.note is not None:
        r.note = b.note.strip() or None
    if b.needed_by is not None:
        r.needed_by = b.needed_by.strip() or None
    db.commit()
    return _serialize(db, r)

@router.post("/requisitions/{rid}/approve")
def approve_requisition(rid: int, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if r.status != "pending":
        raise HTTPException(400, "This list is already approved or rejected")
    lines = db.query(BazaarRequisitionLine).filter_by(tenant_id=u["tid"], requisition_id=r.id).all()
    missing = [ln.name for ln in lines if not ln.shop_id]
    if missing:
        raise HTTPException(400, "Pick a shop for: " + ", ".join(missing))
    # Learn: next time these items go to the same shop automatically
    for ln in lines:
        key = normalize_key(ln.name)
        if not key:
            continue
        route = db.query(BazaarItemRoute).filter_by(tenant_id=u["tid"], item_key=key).first()
        if route:
            route.shop_id, route.display_name, route.unit, route.updated_at = ln.shop_id, ln.name, ln.unit, now()
            route.name_bn = ln.name_bn
        else:
            db.add(BazaarItemRoute(tenant_id=u["tid"], item_key=key, display_name=ln.name, name_bn=ln.name_bn,
                                   unit=ln.unit, shop_id=ln.shop_id))
        if ln.original_text:
            # also remember the chef's own spelling ("peyaj" -> Onion), without its quantity
            okey = item_key_from_text(ln.original_text)
            if okey and okey != key and not db.query(BazaarItemRoute).filter_by(tenant_id=u["tid"], item_key=okey).first():
                db.add(BazaarItemRoute(tenant_id=u["tid"], item_key=okey, display_name=ln.name, name_bn=ln.name_bn,
                                       unit=ln.unit, shop_id=ln.shop_id))
        db.flush()
    free = [t for t in (r.needed_by, r.note) if t and has_latin(t)]
    found = translate_bn(free) if free else {}
    r.needed_by_bn = found.get((r.needed_by or "").strip()) or r.needed_by
    r.note_bn = found.get((r.note or "").strip()) or r.note
    if r.parser == "sorting":
        r.parser = "rules"
    r.status, r.approved_by, r.approved_at = "approved", u["uid"], now()
    db.commit()
    return _serialize(db, r)

@router.post("/requisitions/{rid}/reject")
def reject_requisition(rid: int, b: RejectIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if r.status != "pending":
        raise HTTPException(400, "This list is already approved or rejected")
    r.status, r.reject_reason = "rejected", (b.reason or "").strip() or None
    r.approved_by, r.approved_at = u["uid"], now()
    db.commit()
    return _serialize(db, r)

@router.delete("/requisitions/{rid}")
def delete_requisition(rid: int, u=Depends(auth), db=Depends(get_db)):
    """Owner removes a list for good (any status). Shop choices it taught the app are kept."""
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    db.query(BazaarSend).filter_by(tenant_id=u["tid"], requisition_id=r.id).delete()
    db.query(BazaarRequisitionLine).filter_by(tenant_id=u["tid"], requisition_id=r.id).delete()
    db.delete(r)
    db.commit()
    return {"deleted": rid}

@router.get("/requisitions/{rid}/messages")
def shop_messages(rid: int, u=Depends(auth), db=Depends(get_db)):
    """One Bangla WhatsApp message per shop, with a wa.me link that opens the approver's own WhatsApp,
    plus a full copy for the purchase manager's own number."""
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if r.status != "approved":
        raise HTTPException(400, "Approve the list first")
    tenant = db.get(Tenant, u["tid"])
    st = db.query(BazaarSetting).filter_by(tenant_id=u["tid"]).first()
    business = (st.business_name_bn if st and st.business_name_bn else None) or (tenant.name if tenant else "")
    shops = {s.id: s for s in _shops(db, u["tid"], active_only=False)}
    lines = (db.query(BazaarRequisitionLine).filter_by(tenant_id=u["tid"], requisition_id=r.id)
             .order_by(BazaarRequisitionLine.sort.asc()).all())
    sent = {s.shop_id: s.sent_at for s in db.query(BazaarSend).filter_by(tenant_id=u["tid"], requisition_id=r.id).all()}
    day = _delivery_day()
    needed_by = r.needed_by_bn or r.needed_by
    note = r.note_bn or r.note

    def item_lines(items):
        out = []
        for i, ln in enumerate(items, 1):
            q = qty_bn(ln.qty, ln.unit or "")
            out.append(f"{bn_digits(i)}. {ln.name_bn or ln.name}" + (f" – {q}" if q else ""))
        return out

    def footer():
        out = []
        if needed_by:
            out.append(f"কখন লাগবে: {needed_by}")
        if note:
            out.append(f"নোট: {note}")
        return out

    grouped = {}
    for ln in lines:
        grouped.setdefault(ln.shop_id, []).append(ln)
    order = sorted((sid for sid in grouped if sid in shops), key=lambda sid: (shops[sid].sort_order or 0, shops[sid].name))

    out = []
    for shop_id in order:
        shop, items = shops[shop_id], grouped[shop_id]
        body = [f"*{business} – বাজার #{bn_digits(r.id)}*", f"তারিখ: {day}", ""]
        body += item_lines(items) + [""] + footer()
        body.append("অনুগ্রহ করে নিশ্চিত করুন। ধন্যবাদ।")
        text = "\n".join(body)
        out.append({
            "shop_id": shop.id, "shop_name": shop.name, "phone": shop.phone,
            "item_count": len(items), "text": text,
            "wa_url": f"https://wa.me/{wa_number(shop.phone)}?text={quote(text)}",
            "sent_at": _local(sent[shop.id]).isoformat() if shop.id in sent else None,
        })

    manager_copy = None
    if st and st.manager_phone:
        body = [f"*{business} – বাজার #{bn_digits(r.id)} (সম্পূর্ণ লিস্ট)*", f"তারিখ: {day}"]
        for shop_id in order:
            body += ["", f"*{shops[shop_id].name}*"] + item_lines(grouped[shop_id])
        body += [""] + footer()
        text = "\n".join(body).rstrip()
        manager_copy = {"phone": st.manager_phone, "text": text,
                        "wa_url": f"https://wa.me/{wa_number(st.manager_phone)}?text={quote(text)}"}
    return {"shops": out, "manager_copy": manager_copy}

# ---------- combined sending: one message per shop for every approved list not yet sent ----------
def _outbox(db, tid):
    """Groups every approved, not-yet-sent line by shop across all lists (kitchen + bar...),
    and adds up the same item: chef's onion 5 kg + barista's onion 2 kg -> onion 7 kg."""
    reqs = (db.query(BazaarRequisition).filter_by(tenant_id=tid, status="approved")
            .order_by(BazaarRequisition.id.asc()).all())
    if not reqs:
        return [], {}
    ids = [r.id for r in reqs]
    by_id = {r.id: r for r in reqs}
    sent = {(s.requisition_id, s.shop_id) for s in db.query(BazaarSend)
            .filter(BazaarSend.tenant_id == tid, BazaarSend.requisition_id.in_(ids)).all()}
    lines = (db.query(BazaarRequisitionLine)
             .filter(BazaarRequisitionLine.tenant_id == tid, BazaarRequisitionLine.requisition_id.in_(ids))
             .order_by(BazaarRequisitionLine.requisition_id.asc(), BazaarRequisitionLine.sort.asc()).all())
    shops = {s.id: s for s in _shops(db, tid, active_only=False)}
    groups = {}
    for ln in lines:
        if not ln.shop_id or ln.shop_id not in shops or (ln.requisition_id, ln.shop_id) in sent:
            continue
        g = groups.setdefault(ln.shop_id, {"items": {}, "req_ids": []})
        if ln.requisition_id not in g["req_ids"]:
            g["req_ids"].append(ln.requisition_id)
        key = (normalize_key(ln.name_bn or ln.name), ln.unit or "", ln.qty is None)
        if key in g["items"] and ln.qty is not None:
            g["items"][key]["qty"] += ln.qty
        elif key in g["items"]:
            pass  # same item twice without a quantity: list it once
        else:
            g["items"][key] = {"name": ln.name, "name_bn": ln.name_bn, "qty": ln.qty, "unit": ln.unit or ""}
    return [(shops[sid], g, [by_id[i] for i in g["req_ids"]]) for sid, g in
            sorted(groups.items(), key=lambda kv: (shops[kv[0]].sort_order or 0, shops[kv[0]].name))], shops

def _outbox_text(business, items, reqs, title_suffix=""):
    body = [f"*{business} – বাজার{title_suffix}*", f"তারিখ: {_delivery_day()}", ""]
    for i, it in enumerate(items, 1):
        q = qty_bn(it["qty"], it["unit"])
        body.append(f"{bn_digits(i)}. {it['name_bn'] or it['name']}" + (f" – {q}" if q else ""))
    needed = list(dict.fromkeys(filter(None, ((r.needed_by_bn or r.needed_by) for r in reqs))))
    notes = list(dict.fromkeys(filter(None, ((r.note_bn or r.note) for r in reqs))))
    body.append("")
    if needed:
        body.append("কখন লাগবে: " + " / ".join(needed))
    if notes:
        body.append("নোট: " + "; ".join(notes))
    body.append("অনুগ্রহ করে নিশ্চিত করুন। ধন্যবাদ।")
    return "\n".join(body)

@router.get("/outbox")
def outbox(u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    tenant = db.get(Tenant, u["tid"])
    st = db.query(BazaarSetting).filter_by(tenant_id=u["tid"]).first()
    business = (st.business_name_bn if st and st.business_name_bn else None) or (tenant.name if tenant else "")
    groups, _ = _outbox(db, u["tid"])
    out = []
    for shop, g, reqs in groups:
        items = list(g["items"].values())
        text = _outbox_text(business, items, reqs)
        out.append({
            "shop_id": shop.id, "shop_name": shop.name, "phone": shop.phone,
            "requisition_ids": g["req_ids"],
            "sources": [{"id": r.id, "created_by": (db.get(User, r.created_by).name if r.created_by and db.get(User, r.created_by) else None)} for r in reqs],
            "items": items, "item_count": len(items), "text": text,
            "wa_url": f"https://wa.me/{wa_number(shop.phone)}?text={quote(text)}",
        })
    manager_copy = None
    if out and st and st.manager_phone:
        body = [f"*{business} – বাজার (সম্পূর্ণ লিস্ট)*", f"তারিখ: {_delivery_day()}"]
        for shop, g, _r in groups:
            body += ["", f"*{shop.name}*"]
            for i, it in enumerate(g["items"].values(), 1):
                q = qty_bn(it["qty"], it["unit"])
                body.append(f"{bn_digits(i)}. {it['name_bn'] or it['name']}" + (f" – {q}" if q else ""))
        text = "\n".join(body)
        manager_copy = {"text": text, "wa_url": f"https://wa.me/{wa_number(st.manager_phone)}?text={quote(text)}"}
    return {"shops": out, "manager_copy": manager_copy}

@router.post("/outbox/sent")
def outbox_sent(b: OutboxSentIn, u=Depends(auth), db=Depends(get_db)):
    """Marks this shop as sent on every list that was in the combined message."""
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    n = 0
    for rid in set(b.requisition_ids):
        r = db.query(BazaarRequisition).filter_by(tenant_id=u["tid"], id=rid, status="approved").first()
        if r and not db.query(BazaarSend).filter_by(tenant_id=u["tid"], requisition_id=rid, shop_id=b.shop_id).first():
            db.add(BazaarSend(tenant_id=u["tid"], requisition_id=rid, shop_id=b.shop_id, sent_by=u["uid"]))
            n += 1
    db.commit()
    return {"marked": n}

@router.post("/requisitions/{rid}/sent")
def mark_sent(rid: int, b: SentIn, u=Depends(auth), db=Depends(get_db)):
    _approver(u)
    apply_postgres_rls(db, u["tid"])
    r = _get_req(db, u["tid"], rid)
    if r.status != "approved":
        raise HTTPException(400, "Approve the list first")
    if not db.query(BazaarSend).filter_by(tenant_id=u["tid"], requisition_id=r.id, shop_id=b.shop_id).first():
        db.add(BazaarSend(tenant_id=u["tid"], requisition_id=r.id, shop_id=b.shop_id, sent_by=u["uid"]))
        db.commit()
    return {"status": "sent"}
