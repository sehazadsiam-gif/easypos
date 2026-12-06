import os
import time
from datetime import datetime, timezone, timedelta
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request
from app.database import SECRET
from app.dependencies import get_db, auth
from app.models import Tenant, Branch, Terminal, User
from app.security import hp, vp, check_rate_limit, record_failed_attempt, clear_rate_limit
from app.schemas import LoginIn
from pydantic import BaseModel

# How long a device stays signed in without being used. Each use renews it (POST /auth/refresh),
# so a till in daily use never signs out; an idle device must sign in again after this.
TOKEN_HOURS = int(os.getenv("TOKEN_HOURS", "72"))


class UnlockIn(BaseModel):
    password: str


def _issue(t, u):
    now = datetime.now(timezone.utc)
    token_data = {
        "tid": t.id,
        "uid": u.id,
        "role": u.role,
        "name": u.name,
        "branch_id": u.branch_id,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=TOKEN_HOURS)).timestamp())
    }
    return jwt.encode(token_data, SECRET, algorithm="HS256")

router = APIRouter(prefix="/auth", tags=["auth"])

@router.post("/login")
def login(b: LoginIn, request: Request, db=Depends(get_db)):
    client_ip = request.client.host if request.client else "unknown"
    tenant_code = (b.tenant or "crown").strip() or "crown"
    emp_id = (b.emp_id or "").strip()
    rate_key = f"login:{client_ip}:{tenant_code}:{emp_id or 'pin'}"
    
    if not check_rate_limit(rate_key, max_attempts=10, window_seconds=60):
        raise HTTPException(429, "Too many failed login attempts. Please wait 1 minute.")

    t = db.query(Tenant).filter_by(code=tenant_code).first()
    if not t or not t.active:
        record_failed_attempt(rate_key)
        raise HTTPException(401, "Invalid business code or account disabled")

    u = None
    if emp_id:
        cand = db.query(User).filter_by(tenant_id=t.id, emp_id=emp_id).first()
        if cand and vp(b.password, cand.pw):
            u = cand
    else:
        # Password/PIN-only login: match against tenant staff accounts automatically
        candidates = db.query(User).filter_by(tenant_id=t.id).order_by(User.id.asc()).all()
        for cand in candidates:
            if vp(b.password, cand.pw):
                u = cand
                break

    if not u:
        record_failed_attempt(rate_key)
        raise HTTPException(401, "Invalid security PIN or password")
    
    clear_rate_limit(rate_key)
    branch = db.query(Branch).filter_by(tenant_id=t.id, id=u.branch_id).first() if u.branch_id else None

    tok = _issue(t, u)
    return {
        "token": tok,
        "name": u.name,
        "role": u.role,
        "tenant": t.name,
        "tid": t.id,
        "branch": branch.name if branch else "Main Branch",
        "plan": t.plan
    }


def _session_user(db, claims):
    u = db.query(User).filter_by(id=claims.get("uid"), tenant_id=claims.get("tid")).first()
    t = db.query(Tenant).filter_by(id=claims.get("tid")).first()
    if not u or not t or not t.active:
        raise HTTPException(401, "Account no longer active")
    return t, u


@router.post("/refresh")
def refresh(u=Depends(auth), db=Depends(get_db)):
    """A signed-in device swaps its token for a fresh one, so daily use keeps it signed in."""
    t, user = _session_user(db, u)
    return {"token": _issue(t, user), "name": user.name, "role": user.role}


@router.post("/unlock")
def unlock(b: UnlockIn, request: Request, u=Depends(auth), db=Depends(get_db)):
    """Idle lock screen: the same person's PIN unlocks the device. A wrong PIN counts toward the rate limit."""
    client_ip = request.client.host if request.client else "unknown"
    rate_key = f"unlock:{client_ip}:{u.get('uid')}"
    if not check_rate_limit(rate_key, max_attempts=10, window_seconds=60):
        raise HTTPException(429, "Too many wrong PINs. Please wait 1 minute.")
    t, user = _session_user(db, u)
    if not vp(b.password, user.pw):
        record_failed_attempt(rate_key)
        raise HTTPException(401, "Wrong PIN for " + user.name)
    clear_rate_limit(rate_key)
    return {"token": _issue(t, user), "name": user.name, "role": user.role}
