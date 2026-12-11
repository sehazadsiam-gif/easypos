"""Prices, VAT, service charge and commission for an order, per sales channel.

Dine-in / takeaway: menu price, VAT added on top, service charge on dine-in.
Delivery apps (Foodpanda, Pathao, Foodi): the app's own price if one is set,
otherwise the menu price. By default the app price already includes VAT, so the
POS total matches what the customer paid on the app. Commission is the
platform's cut of that total.
"""
from app.database import VAT, SVC
from app.models import Item, Line, ChannelSetting, ItemChannelPrice

DELIVERY_CHANNELS = ("foodpanda", "pathao", "foodi")
CHANNEL_NAMES = {"dine_in": "Dine In", "takeaway": "Takeaway", "foodpanda": "Foodpanda", "pathao": "Pathao", "foodi": "Foodi"}


def channel_setting(db, tenant_id: int, channel: str) -> dict:
    row = db.query(ChannelSetting).filter_by(tenant_id=tenant_id, channel=channel).first()
    delivery = channel in DELIVERY_CHANNELS
    return {
        "channel": channel,
        "name": CHANNEL_NAMES.get(channel, channel),
        "delivery": delivery,
        "commission_pct": float(row.commission_pct or 0) if row else 0.0,
        # Only delivery apps can have VAT-inclusive prices; dine-in and takeaway always add VAT.
        "prices_include_vat": (bool(row.prices_include_vat) if row else True) if delivery else False,
    }


def channel_prices(db, tenant_id: int, channel: str) -> dict:
    rows = db.query(ItemChannelPrice).filter_by(tenant_id=tenant_id, channel=channel).all()
    return {r.item_id: r.price for r in rows if r.price}


def compute_totals(sub: int, channel: str, setting: dict) -> dict:
    """sub = sum of line prices (paisa). Returns subtotal (before VAT), vat, service, total, commission."""
    if setting["prices_include_vat"]:
        vat = round(sub * VAT / (100 + VAT))
        subtotal, svc, total = sub - vat, 0, sub
    else:
        vat = round(sub * VAT / 100)
        svc = round(sub * SVC / 100) if channel == "dine_in" else 0
        subtotal, total = sub, sub + vat + svc
    commission = round(total * setting["commission_pct"] / 100) if setting["commission_pct"] else 0
    return {"subtotal": subtotal, "vat": vat, "service": svc, "total": total, "commission": commission}


def price_order(db, tenant_id: int, channel: str, raw_lines):
    """raw_lines: [(item_id, qty)]. Returns (Line objects without order_id, totals dict).
    Raises ValueError for an unknown item or bad quantity."""
    setting = channel_setting(db, tenant_id, channel)
    overrides = channel_prices(db, tenant_id, channel) if setting["delivery"] else {}
    lines, sub = [], 0
    for item_id, qty in raw_lines:
        it = db.get(Item, item_id)
        if not it or it.tenant_id != tenant_id or not qty or qty < 1:
            raise ValueError("Bad item")
        price = overrides.get(it.id) or it.price or 0
        sub += price * qty
        lines.append(Line(tenant_id=tenant_id, item_id=it.id, name=it.name, qty=qty, unit_price=price, station=it.station))
    if not lines:
        raise ValueError("Empty order")
    return lines, compute_totals(sub, channel, setting)
