import os
import time

import jwt
from fastapi.testclient import TestClient

from app.main import app
from app.database import SECRET

client = TestClient(app)


def _login(pw="258000", emp_id="1001"):
    r = client.post("/auth/login", json={"tenant": "crown", "password": pw, **({"emp_id": emp_id} if pw == "258000" else {})})
    assert r.status_code == 200, r.text
    return r.json()["token"]


def test_token_lasts_and_refresh_renews_it():
    tok = _login()
    c = jwt.decode(tok, SECRET, algorithms=["HS256"])
    assert c["exp"] - c["iat"] >= 72 * 3600 - 5
    time.sleep(1.1)
    r = client.post("/auth/refresh", headers={"Authorization": "Bearer " + tok})
    assert r.status_code == 200
    c2 = jwt.decode(r.json()["token"], SECRET, algorithms=["HS256"])
    assert c2["uid"] == c["uid"] and c2["exp"] > c["exp"]
    assert client.post("/auth/refresh").status_code == 401


def test_expired_token_is_refused():
    tok = _login()
    c = jwt.decode(tok, SECRET, algorithms=["HS256"])
    c["exp"] = int(time.time()) - 10
    old = jwt.encode(c, SECRET, algorithm="HS256")
    assert client.post("/auth/refresh", headers={"Authorization": "Bearer " + old}).status_code == 401


def test_unlock_needs_the_same_persons_pin():
    tok = _login()
    h = {"Authorization": "Bearer " + tok}
    assert client.post("/auth/unlock", headers=h, json={"password": "999999"}).status_code == 401  # chef PIN
    r = client.post("/auth/unlock", headers=h, json={"password": "258000"})
    assert r.status_code == 200 and r.json()["role"] == "owner"


def test_backups_owner_only_and_safe_names(tmp_path, monkeypatch):
    monkeypatch.setenv("BACKUP_DIR", str(tmp_path))
    monkeypatch.setenv("BACKUP_TENANT", "crown")
    owner = {"Authorization": "Bearer " + _login()}
    chef = {"Authorization": "Bearer " + _login("999999")}
    (tmp_path / "crown-2026-12-01-nightly.dump").write_bytes(b"PGDMP-test")
    (tmp_path / "secret.txt").write_text("no")

    assert client.get("/backups", headers=chef).status_code == 403
    r = client.get("/backups", headers=owner).json()
    assert r["enabled"] and [f["name"] for f in r["files"]] == ["crown-2026-12-01-nightly.dump"]

    d = client.get("/backups/crown-2026-12-01-nightly.dump", headers=owner)
    assert d.status_code == 200 and d.content == b"PGDMP-test"
    assert client.get("/backups/secret.txt", headers=owner).status_code == 400
    assert client.get("/backups/crown-..%2F..%2Fetc.dump", headers=owner).status_code in (400, 404)
    assert client.get("/backups/crown-2026-12-01-nightly.dump", headers=chef).status_code == 403

    assert client.post("/backups/now", headers=owner).status_code == 200
    assert (tmp_path / ".request").exists()
    assert client.get("/backups", headers=owner).json()["pending"] is True

    monkeypatch.setenv("BACKUP_TENANT", "someone-else")
    assert client.get("/backups", headers=owner).status_code == 403
