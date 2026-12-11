from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from app.dependencies import get_db, auth, apply_postgres_rls
from app.models import ChannelSetting
from app.services.pricing import DELIVERY_CHANNELS, channel_setting, channel_prices

router = APIRouter(prefix="/channels", tags=["channels"])

ALL_CHANNELS = ("dine_in", "takeaway") + DELIVERY_CHANNELS


class ChannelSettingIn(BaseModel):
    commission_pct: Optional[float] = None
    prices_include_vat: Optional[bool] = None


@router.get("")
def list_channels(u=Depends(auth), db=Depends(get_db)):
    """Every channel's settings, plus each delivery app's own item prices (paisa)."""
    apply_postgres_rls(db, u["tid"])
    out = []
    for ch in ALL_CHANNELS:
        s = channel_setting(db, u["tid"], ch)
        prices = channel_prices(db, u["tid"], ch) if ch in DELIVERY_CHANNELS else {}
        s["prices"] = {str(k): v for k, v in prices.items()}
        out.append(s)
    return out


@router.put("/{channel}")
def update_channel(channel: str, b: ChannelSettingIn, u=Depends(auth), db=Depends(get_db)):
    if u["role"] != "owner":
        raise HTTPException(403, "Only the owner can change delivery app settings")
    if channel not in DELIVERY_CHANNELS:
        raise HTTPException(400, "Commission and VAT settings are for delivery apps only")
    if b.commission_pct is not None and not (0 <= b.commission_pct <= 100):
        raise HTTPException(400, "Commission must be between 0 and 100%")
    apply_postgres_rls(db, u["tid"])
    row = db.query(ChannelSetting).filter_by(tenant_id=u["tid"], channel=channel).first()
    if not row:
        row = ChannelSetting(tenant_id=u["tid"], channel=channel, commission_pct=0.0, prices_include_vat=True)
        db.add(row)
    if b.commission_pct is not None:
        row.commission_pct = round(b.commission_pct, 2)
    if b.prices_include_vat is not None:
        row.prices_include_vat = b.prices_include_vat
    db.commit()
    return channel_setting(db, u["tid"], channel)
