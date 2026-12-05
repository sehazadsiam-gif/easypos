"""Web Push: a phone notification to the owner when a chef sends a bazaar list.

Keys: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (PEM) env vars if set, otherwise a key pair made once and kept
in the push_vapid_keys table. Works on Android Chrome, desktop browsers, and on iPhone (iOS 16.4+) once the
site is added to the Home Screen.
"""
import base64
import json
import logging
import os
from typing import Tuple

from app.models import BazaarPushSub, PushVapidKey

log = logging.getLogger("easypos.push")


def vapid_keys(db) -> Tuple[str, str]:
    pub, priv = os.getenv("VAPID_PUBLIC_KEY"), os.getenv("VAPID_PRIVATE_KEY")
    if pub and priv:
        return pub, priv.replace("\\n", "\n")
    row = db.query(PushVapidKey).order_by(PushVapidKey.id.asc()).first()
    if row:
        return row.public_key, row.private_key
    from cryptography.hazmat.primitives import serialization
    from py_vapid import Vapid
    v = Vapid()
    v.generate_keys()
    raw = v.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    pub = base64.urlsafe_b64encode(raw).rstrip(b"=").decode()
    priv = v.private_pem().decode()
    db.add(PushVapidKey(public_key=pub, private_key=priv))
    db.commit()
    # two workers may race on first use: always use the oldest row
    row = db.query(PushVapidKey).order_by(PushVapidKey.id.asc()).first()
    return row.public_key, row.private_key


def notify_tenant(db, tenant_id: int, user_ids, title: str, body: str, url: str = "/") -> int:
    """Sends to every subscribed device of the given users. Drops subscriptions the browser has revoked."""
    subs = (db.query(BazaarPushSub)
            .filter(BazaarPushSub.tenant_id == tenant_id, BazaarPushSub.user_id.in_(list(user_ids) or [-1]))
            .all())
    if not subs:
        return 0
    try:
        from py_vapid import Vapid
        from pywebpush import WebPushException, webpush
    except ImportError:
        log.warning("pywebpush not installed; no push notifications")
        return 0
    _, priv = vapid_keys(db)
    key = Vapid.from_pem(priv.encode())
    claims = {"sub": os.getenv("VAPID_SUBJECT", "mailto:bazaar@crownpointofsale.online")}
    payload = json.dumps({"title": title, "body": body, "url": url}, ensure_ascii=False)
    sent = 0
    for s in subs:
        try:
            webpush({"endpoint": s.endpoint, "keys": {"p256dh": s.p256dh, "auth": s.auth}}, payload,
                    vapid_private_key=key, vapid_claims=dict(claims), ttl=3600, timeout=10)
            sent += 1
        except WebPushException as e:
            code = getattr(getattr(e, "response", None), "status_code", None)
            if code in (404, 410):
                db.delete(s)  # phone unsubscribed or app removed
            else:
                log.warning("Push to %s failed: %s", s.endpoint[:60], e)
        except Exception as e:
            log.warning("Push failed: %s", e)
    db.commit()
    return sent
