import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from app.database import now
from app.dependencies import get_db, auth, apply_postgres_rls
from app.models import Order, Line, Shift, RecipeItem, Ingredient, VoidRefund, Payment

router = APIRouter(prefix="/reports", tags=["reports"])

DHAKA = timezone(timedelta(hours=6))
# A business day runs from this hour (Dhaka) to the same hour next day, so a sale at
# 12:30 am still counts for the evening before. 4 = 4:00 am.
DAY_START_HOUR = int(os.getenv("REPORT_DAY_START_HOUR", "4"))

from app.services.pricing import CHANNEL_NAMES


def business_day(at: datetime):
    """The business date a moment belongs to (Dhaka time, day starts at DAY_START_HOUR)."""
    if at.tzinfo is None:
        at = at.replace(tzinfo=timezone.utc)
    return (at.astimezone(DHAKA) - timedelta(hours=DAY_START_HOUR)).date()


def day_window(d):
    start = datetime(d.year, d.month, d.day, DAY_START_HOUR, tzinfo=DHAKA).astimezone(timezone.utc)
    return start, start + timedelta(days=1)


def _parse_day(s: Optional[str], field: str):
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        raise HTTPException(400, f"{field} must look like 2026-12-11")


@router.get("/daily")
def daily(
    date: Optional[str] = Query(None, description="Business day YYYY-MM-DD (Dhaka). Default: today."),
    date_to: Optional[str] = Query(None, description="Optional last day for a range, YYYY-MM-DD."),
    u=Depends(auth),
    db=Depends(get_db),
):
    """Sales for one business day (or a range of days): totals, by channel, payment, shift, top items."""
    if u["role"] == "manager":
        raise HTTPException(403, "Manager account is restricted to Inventory and Stock operations only")
    tid = u["tid"]
    apply_postgres_rls(db, tid)

    d_from = _parse_day(date, "date") if date else business_day(now())
    d_to = _parse_day(date_to, "date_to") if date_to else d_from
    if d_to < d_from:
        raise HTTPException(400, "date_to is before date")
    if (d_to - d_from).days > 92:
        raise HTTPException(400, "Pick at most 3 months at a time")
    start, _ = day_window(d_from)
    _, end = day_window(d_to)

    orders = (db.query(Order)
              .filter(Order.tenant_id == tid, Order.created_at >= start, Order.created_at < end)
              .all())
    paid = [o for o in orders if o.status == "paid"]
    paid_ids = [o.id for o in paid]

    out = {
        "date": d_from.isoformat(),
        "date_to": d_to.isoformat(),
        "day_starts_at": f"{DAY_START_HOUR:02d}:00",
        "orders": len(paid),
        "avg_order": 0,
        "total": 0,
        "subtotal": 0,
        "total_vat": 0,
        "total_service": 0,
        "total_commission": 0,  # delivery apps' cut
        "net_after_commission": 0,
        "by_channel": {},       # channel -> amount (kept for older screens)
        "channels": [],         # [{channel, name, orders, total, commission, net}]
        "by_payment": {},       # method -> amount
        "by_shift": {},         # shift label -> amount
        "by_hour": [0] * 24,    # Dhaka hour -> amount
        "top_items": [],        # [{name, qty, amount}]
        "open_orders": sum(1 for o in orders if o.status == "open"),
        "open_orders_total": sum(o.total or 0 for o in orders if o.status == "open"),
        "total_cost": 0,
        "food_cost_pct": 0,
        "voids_refunds_total": 0,
        "voids_refunds_count": 0,
        "voids_refunds": [],
        "mushak_summary": {"sales_excluding_tax": 0, "vat_collected": 0, "total_with_vat": 0},
    }

    ch = defaultdict(lambda: {"orders": 0, "total": 0, "commission": 0})
    shift_labels = {}
    for o in paid:
        out["total"] += o.total or 0
        out["subtotal"] += o.subtotal or 0
        out["total_vat"] += o.vat or 0
        out["total_service"] += o.service or 0
        key = o.channel or "dine_in"
        ch[key]["orders"] += 1
        ch[key]["total"] += o.total or 0
        ch[key]["commission"] += o.commission or 0
        out["total_commission"] += o.commission or 0
        if o.shift_id not in shift_labels:
            sh = db.get(Shift, o.shift_id) if o.shift_id else None
            shift_labels[o.shift_id] = sh.label if sh else "Unassigned"
        label = shift_labels[o.shift_id]
        out["by_shift"][label] = out["by_shift"].get(label, 0) + (o.total or 0)
        if o.created_at:
            ca = o.created_at if o.created_at.tzinfo else o.created_at.replace(tzinfo=timezone.utc)
            out["by_hour"][ca.astimezone(DHAKA).hour] += o.total or 0

    out["channels"] = sorted(
        [{"channel": k, "name": CHANNEL_NAMES.get(k, k.replace("_", " ").title()), **v, "net": v["total"] - v["commission"]}
         for k, v in ch.items()],
        key=lambda c: -c["total"])
    out["by_channel"] = {c["channel"]: c["total"] for c in out["channels"]}
    out["net_after_commission"] = out["total"] - out["total_commission"]
    if paid:
        out["avg_order"] = round(out["total"] / len(paid))

    if paid_ids:
        for p in db.query(Payment).filter(Payment.tenant_id == tid, Payment.order_id.in_(paid_ids)).all():
            m = (p.method or "other").lower()
            out["by_payment"][m] = out["by_payment"].get(m, 0) + (p.amount or 0)

        # Items sold and recipe cost (one query for lines, recipes looked up once per item)
        items = defaultdict(lambda: {"qty": 0, "amount": 0})
        recipe_cost_cache = {}
        for l in db.query(Line).filter(Line.tenant_id == tid, Line.order_id.in_(paid_ids)).all():
            items[l.name]["qty"] += l.qty or 0
            items[l.name]["amount"] += (l.qty or 0) * (l.unit_price or 0)
            if l.item_id not in recipe_cost_cache:
                cost = 0
                for r in db.query(RecipeItem).filter_by(tenant_id=tid, item_id=l.item_id).all():
                    ing = db.get(Ingredient, r.ingredient_id)
                    if ing:
                        cost += (ing.cost_per_unit or 0) * (r.qty or 0)
                recipe_cost_cache[l.item_id] = cost
            out["total_cost"] += recipe_cost_cache[l.item_id] * (l.qty or 0)
        out["top_items"] = sorted(
            [{"name": k, **v} for k, v in items.items()], key=lambda x: (-x["qty"], -x["amount"]))[:10]
        out["total_cost"] = round(out["total_cost"])

    if out["subtotal"] > 0:
        out["food_cost_pct"] = round(out["total_cost"] * 100 / out["subtotal"], 2)
    out["mushak_summary"] = {
        "sales_excluding_tax": out["total"] - out["total_vat"],
        "vat_collected": out["total_vat"],
        "total_with_vat": out["total"],
    }

    vrs = (db.query(VoidRefund)
           .filter(VoidRefund.tenant_id == tid, VoidRefund.created_at >= start, VoidRefund.created_at < end)
           .all())
    out["voids_refunds_total"] = sum(v.amount or 0 for v in vrs)
    out["voids_refunds_count"] = len(vrs)
    out["voids_refunds"] = [{"order_id": v.order_id, "type": v.type, "reason": v.reason, "amount": v.amount} for v in vrs]
    return out
