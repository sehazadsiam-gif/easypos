import base64
import uuid
from datetime import timedelta

from fastapi.testclient import TestClient

from app.main import app
from app.database import Session, now
from app.models import CctvTable, CctvVisit
from app.routers.cctv import apply_count

client = TestClient(app)
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 200 + b"\xff\xd9"


def _h(emp_id="1001", pw="258000"):
    r = client.post("/auth/login", json={"tenant": "crown", "emp_id": emp_id, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}


def _setup():
    owner = _h()
    tag = uuid.uuid4().hex[:6]
    cam = client.post("/cctv/cameras", headers=owner, json={"name": f"Front {tag}", "key": f"t{tag}"})
    assert cam.status_code == 200, cam.text
    cam = cam.json()
    t = client.post("/cctv/tables", headers=owner, json={"camera_id": cam["id"], "label": f"T-{tag}", "seats": 4,
                                                          "polygon": [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]]})
    assert t.status_code == 200, t.text
    key = client.post("/cctv/agent-key", headers=owner).json()["key"]
    return owner, cam, t.json(), {"X-Cctv-Key": key}


def test_state_machine_free_occupied_dirty_free():
    db = Session()
    try:
        t = CctvTable(tenant_id=999, camera_id=0, label="X", state="free", state_since=now(), guests=0)
        db.add(t)
        db.flush()
        t0 = now()
        apply_count(db, t, 2, t0, 60)
        assert t.state == "occupied" and t.guests == 2 and t.visit_id
        apply_count(db, t, 3, t0 + timedelta(minutes=10), 60)
        assert t.guests == 3 and db.get(CctvVisit, t.visit_id).max_guests == 3
        # looks empty for a moment (someone went to the counter): still occupied
        apply_count(db, t, 0, t0 + timedelta(minutes=20), 60)
        apply_count(db, t, 0, t0 + timedelta(minutes=20, seconds=30), 60)
        assert t.state == "occupied"
        apply_count(db, t, 2, t0 + timedelta(minutes=21), 60)
        assert t.state == "occupied" and t.empty_since is None
        # really left: dirty from the moment they left
        left = t0 + timedelta(minutes=30)
        apply_count(db, t, 0, left, 60)
        apply_count(db, t, 0, left + timedelta(seconds=61), 60)
        assert t.state == "dirty" and t.guests == 0
        v = db.get(CctvVisit, t.visit_id)
        assert v.ended_at == left
        # new guests sit at the uncleaned table
        apply_count(db, t, 1, left + timedelta(minutes=5), 60)
        assert t.state == "occupied"
        assert db.get(CctvVisit, t.visit_id).seated_at_dirty
    finally:
        db.rollback()
        db.close()


def test_agent_report_board_and_clean():
    owner, cam, table, agent = _setup()
    cfg = client.get("/cctv/agent/config", headers=agent)
    assert cfg.status_code == 200
    mine = [c for c in cfg.json()["cameras"] if c["key"] == cam["key"]][0]
    assert mine["tables"][0]["id"] == table["id"]

    r = client.post("/cctv/agent/report", headers=agent, json={
        "camera_key": cam["key"], "counts": {str(table["id"]): 2}, "people_total": 3,
        "snapshot_jpeg_b64": base64.b64encode(JPEG).decode()})
    assert r.status_code == 200, r.text
    board = client.get("/cctv/board", headers=owner).json()
    bt = [t for t in board["tables"] if t["id"] == table["id"]][0]
    assert bt["state"] == "occupied" and bt["guests"] == 2
    bc = [c for c in board["cameras"] if c["id"] == cam["id"]][0]
    assert bc["online"] and bc["people_now"] == 3 and bc["has_snapshot"]
    assert board["agent"]["online"]

    snap = client.get(f"/cctv/cameras/{cam['id']}/snapshot", headers=owner)
    assert snap.status_code == 200 and snap.content == JPEG

    # cashier can mark it free; chef can't see CCTV at all
    assert client.post(f"/cctv/tables/{table['id']}/free", headers=_h("1003", "admin123")).status_code == 200
    assert client.get("/cctv/board", headers=_h("1004", "999999")).status_code == 403
    board = client.get("/cctv/board", headers=owner).json()
    assert [t for t in board["tables"] if t["id"] == table["id"]][0]["state"] == "free"

    stats = client.get("/cctv/stats", headers=owner).json()
    row = [t for t in stats["tables"] if t["table_id"] == table["id"]][0]
    assert row["visits"] == 1 and row["guests"] == 2


def test_agent_key_and_setup_rules():
    owner, cam, table, agent = _setup()
    assert client.get("/cctv/agent/config", headers={"X-Cctv-Key": "1.wrong"}).status_code == 401
    assert client.get("/cctv/agent/config").status_code == 401
    # a new key replaces the old one
    client.post("/cctv/agent-key", headers=owner)
    assert client.get("/cctv/agent/config", headers=agent).status_code == 401
    # only the owner sets things up
    mgr = _h("1002", "456456")
    assert client.post("/cctv/cameras", headers=mgr, json={"name": "x"}).status_code == 403
    # a camera with tables can't be deleted; a non-JPEG snapshot is refused
    assert client.delete(f"/cctv/cameras/{cam['id']}", headers=owner).status_code == 400
    agent = {"X-Cctv-Key": client.post("/cctv/agent-key", headers=owner).json()["key"]}
    bad = client.post("/cctv/agent/report", headers=agent, json={"camera_key": cam["key"], "snapshot_jpeg_b64": base64.b64encode(b"GIF89a").decode()})
    assert bad.status_code == 400
    assert client.delete(f"/cctv/tables/{table['id']}", headers=owner).status_code == 200
    assert client.delete(f"/cctv/cameras/{cam['id']}", headers=owner).status_code == 200
