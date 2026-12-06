"""Database backups: list, download and ask for one now.

The `backup` service in docker-compose.yml runs pg_dump every night at 21:00 UTC (03:00 Dhaka) into the
shared `backups` volume, keeps 14 days, and also makes one within a minute whenever the `.request` file
appears. This router only reads that folder.

A dump holds every business on this server, so only an owner may use it, and only of the business named in
BACKUP_TENANT (its code), or of the only business when there is just one.
"""
import os
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.dependencies import auth, get_db
from app.models import Tenant

router = APIRouter(prefix="/backups", tags=["backups"])

NAME_RE = re.compile(r"^crown-[0-9A-Za-z_-]+\.dump$")


def _dir():
    return os.getenv("BACKUP_DIR", "/backups")


def _owner(u=Depends(auth), db=Depends(get_db)):
    if u.get("role") != "owner":
        raise HTTPException(403, "Only the owner can manage backups")
    code = os.getenv("BACKUP_TENANT", "").strip()
    if code:
        t = db.query(Tenant).filter_by(id=u.get("tid")).first()
        if not t or t.code != code:
            raise HTTPException(403, "Backups are managed by the main business on this server")
    elif db.query(Tenant).count() > 1:
        raise HTTPException(403, "Set BACKUP_TENANT to the business code that may download backups")
    return u


def _read(path):
    try:
        with open(path) as f:
            return f.read().strip()
    except OSError:
        return ""


@router.get("")
def list_backups(u=Depends(_owner)):
    d = _dir()
    if not os.path.isdir(d):
        return {"enabled": False, "files": [], "pending": False, "error": ""}
    files = []
    for name in os.listdir(d):
        if NAME_RE.match(name):
            st = os.stat(os.path.join(d, name))
            files.append({"name": name, "size": st.st_size,
                          "created_at": datetime.fromtimestamp(st.st_mtime, timezone.utc).isoformat()})
    files.sort(key=lambda f: f["created_at"], reverse=True)
    return {"enabled": True, "files": files,
            "pending": os.path.exists(os.path.join(d, ".request")),
            "error": _read(os.path.join(d, ".last_error"))}


@router.post("/now")
def backup_now(u=Depends(_owner)):
    d = _dir()
    if not os.path.isdir(d):
        raise HTTPException(503, "Backups are not set up on this server")
    with open(os.path.join(d, ".request"), "w") as f:
        f.write(datetime.now(timezone.utc).isoformat())
    return {"ok": True, "message": "Backup starts within a minute"}


@router.get("/{name}")
def download(name: str, u=Depends(_owner)):
    if not NAME_RE.match(name):
        raise HTTPException(400, "Bad file name")
    path = os.path.join(_dir(), name)
    if not os.path.isfile(path):
        raise HTTPException(404, "Backup not found")
    return FileResponse(path, media_type="application/octet-stream", filename=name)
