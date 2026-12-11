import uuid
from fastapi import APIRouter, Depends, HTTPException, Query
from app.dependencies import get_db, auth, apply_postgres_rls, verify_owner_password
from app.models import Item, Recipe, RecipeItem, InventoryBatchLine, ItemChannelPrice
from app.services.pricing import DELIVERY_CHANNELS
from app.schemas import ItemIn, ItemUpdateIn, OwnerActionIn, BulkPriceIn
from app.security import check_rate_limit, record_failed_attempt, clear_rate_limit
from app.services.inventory_service import validate_barcode, get_approved_recipe, compute_recipe_cost

router = APIRouter(prefix="/items", tags=["items"])


@router.get("")
def list_items(
    approved_only: bool = Query(False),
    u=Depends(auth),
    db=Depends(get_db),
):
    apply_postgres_rls(db, u["tid"])
    items_list = db.query(Item).filter_by(tenant_id=u["tid"]).order_by(Item.name.asc()).all()
    res = []
    for i in items_list:
        approved_rec = get_approved_recipe(db, u["tid"], i.id)
        draft_rec = (
            db.query(Recipe)
            .filter_by(tenant_id=u["tid"], item_id=i.id, status="draft")
            .order_by(Recipe.version.desc())
            .first()
        )
        if approved_only and not approved_rec:
            continue

        if approved_rec:
            recipe_status = "approved"
            recipe_count = db.query(RecipeItem).filter_by(tenant_id=u["tid"], recipe_id=approved_rec.id).count()
            recipe_cost = compute_recipe_cost(db, u["tid"], approved_rec.id)
        elif draft_rec:
            recipe_status = "draft"
            recipe_count = db.query(RecipeItem).filter_by(tenant_id=u["tid"], recipe_id=draft_rec.id).count()
            recipe_cost = compute_recipe_cost(db, u["tid"], draft_rec.id)
        else:
            recipe_status = "none"
            recipe_count = db.query(RecipeItem).filter_by(tenant_id=u["tid"], item_id=i.id).count()
            recipe_cost = 0

        gross_profit = (i.price - recipe_cost) if (i.price is not None and i.price > 0) else None
        margin_pct = round(((i.price - recipe_cost) * 100.0) / i.price, 1) if (i.price is not None and i.price > 0) else None

        res.append({
            "id": i.id,
            "name": i.name,
            "barcode": i.barcode,
            "category": i.category or "General",
            "price": i.price,
            "station": i.station,
            "image_url": i.image_url,
            "recipe_count": recipe_count,
            "recipe_status": recipe_status,
            "approved_recipe_version": approved_rec.version if approved_rec else None,
            "has_draft_recipe": draft_rec is not None,
            "draft_recipe_version": draft_rec.version if draft_rec else None,
            "recipe_cost": recipe_cost,
            "gross_profit": gross_profit,
            "margin_pct": margin_pct,
        })
    return res


@router.post("")
def add_item(b: ItemIn, u=Depends(auth), db=Depends(get_db)):
    if u["role"] not in ("owner", "manager"):
        raise HTTPException(403, "Managers only")
    apply_postgres_rls(db, u["tid"])

    import re

    barcode = validate_barcode(b.barcode)
    if not barcode:
        clean_name = re.sub(r"[^A-Z0-9]+", "-", b.name.upper()).strip("-")[:12]
        if not clean_name:
            clean_name = "ITEM"
        candidate = f"MENU-{clean_name}"
        if db.query(Item).filter_by(tenant_id=u["tid"], barcode=candidate).first():
            candidate = f"MENU-{clean_name}-{uuid.uuid4().hex[:4].upper()}"
        barcode = candidate
    else:
        existing = db.query(Item).filter_by(tenant_id=u["tid"], barcode=barcode).first()
        if existing:
            raise HTTPException(400, f"Barcode '{barcode}' already exists on another menu item")

    i = Item(
        tenant_id=u["tid"],
        branch_id=u.get("branch_id"),
        name=b.name,
        barcode=barcode,
        category=b.category,
        price=b.price,
        station=b.station,
        image_url=b.image_url,
    )
    db.add(i)
    db.commit()
    return {"id": i.id, "name": i.name, "barcode": i.barcode, "price": i.price}


@router.post("/bulk-price")
def bulk_price(b: BulkPriceIn, u=Depends(auth), db=Depends(get_db)):
    """Set many menu prices at once. The owner password is checked once for the whole list,
    and either every price is saved or none is."""
    if u["role"] != "owner":
        raise HTTPException(403, "Only the owner can change prices in bulk")
    if not b.prices:
        raise HTTPException(400, "No prices given")
    if len(b.prices) > 500:
        raise HTTPException(400, "Too many prices in one go (max 500)")
    channel = (b.channel or "").strip().lower() or None
    if channel and channel not in DELIVERY_CHANNELS:
        raise HTTPException(400, f"Unknown delivery app '{b.channel}'")
    apply_postgres_rls(db, u["tid"])

    rate_key = f"bulkprice:{u['tid']}:{u['uid']}"
    if not check_rate_limit(rate_key, max_attempts=5, window_seconds=60):
        raise HTTPException(429, "Too many wrong passwords. Please wait 1 minute.")
    try:
        verify_owner_password(db, u["tid"], b.owner_password)
    except HTTPException:
        record_failed_attempt(rate_key)
        raise
    clear_rate_limit(rate_key)

    seen = set()
    updates = []
    for line in b.prices:
        if line.item_id in seen:
            raise HTTPException(400, f"Item {line.item_id} is listed twice")
        seen.add(line.item_id)
        if line.price < 0 or (line.price == 0 and not channel):
            raise HTTPException(400, f"Price for item {line.item_id} must be more than 0")
        it = db.query(Item).filter_by(tenant_id=u["tid"], id=line.item_id).first()
        if not it:
            raise HTTPException(404, f"Item {line.item_id} not found")
        updates.append((it, line.price))

    changed = []
    if channel:
        existing = {r.item_id: r for r in db.query(ItemChannelPrice).filter_by(tenant_id=u["tid"], channel=channel).all()}
        for it, price in updates:
            row = existing.get(it.id)
            old = row.price if row else None
            if price == 0:
                if row:
                    db.delete(row)
                    changed.append({"id": it.id, "name": it.name, "old_price": old, "new_price": None})
                continue
            if old != price:
                if row:
                    row.price = price
                else:
                    db.add(ItemChannelPrice(tenant_id=u["tid"], item_id=it.id, channel=channel, price=price))
                changed.append({"id": it.id, "name": it.name, "old_price": old, "new_price": price})
    else:
        for it, price in updates:
            if it.price != price:
                changed.append({"id": it.id, "name": it.name, "old_price": it.price, "new_price": price})
                it.price = price
    db.commit()
    return {"updated": len(changed), "unchanged": len(updates) - len(changed), "changes": changed}


@router.patch("/{item_id}")
def update_item(item_id: int, b: ItemUpdateIn, u=Depends(auth), db=Depends(get_db)):
    if u["role"] not in ("owner", "manager"):
        raise HTTPException(403, "Managers only")
    apply_postgres_rls(db, u["tid"])

    it = db.query(Item).filter_by(tenant_id=u["tid"], id=item_id).first()
    if not it:
        raise HTTPException(404, "Item not found")

    if get_approved_recipe(db, u["tid"], it.id):
        verify_owner_password(db, u["tid"], b.owner_password)

    # If price is explicitly passed (including 0 or None to reset)
    if b.price is not None:
        it.price = b.price if b.price > 0 else None
    if b.name is not None:
        it.name = b.name.strip()
    if b.barcode is not None:
        clean_barcode = validate_barcode(b.barcode)
        if clean_barcode != it.barcode:
            exists = db.query(Item).filter_by(tenant_id=u["tid"], barcode=clean_barcode).first()
            if exists:
                raise HTTPException(400, f"Barcode '{clean_barcode}' already in use")
            it.barcode = clean_barcode
    if b.category is not None:
        it.category = b.category
    if b.station is not None:
        it.station = b.station
    if b.image_url is not None:
        it.image_url = b.image_url

    db.commit()
    db.refresh(it)
    return {
        "id": it.id,
        "name": it.name,
        "barcode": it.barcode,
        "category": it.category,
        "price": it.price,
        "station": it.station,
    }


@router.post("/{item_id}/delete")
def delete_item(item_id: int, b: OwnerActionIn, u=Depends(auth), db=Depends(get_db)):
    """Delete a menu item and its recipes (historical paid order lines stay snapshotted). Requires Owner Password."""
    apply_postgres_rls(db, u["tid"])
    verify_owner_password(db, u["tid"], b.owner_password)

    it = db.query(Item).filter_by(tenant_id=u["tid"], id=item_id).first()
    if not it:
        raise HTTPException(404, "Item not found")

    db.query(RecipeItem).filter_by(tenant_id=u["tid"], item_id=it.id).delete(synchronize_session=False)
    db.query(Recipe).filter_by(tenant_id=u["tid"], item_id=it.id).delete(synchronize_session=False)
    db.query(InventoryBatchLine).filter_by(tenant_id=u["tid"], menu_item_id=it.id).delete(synchronize_session=False)
    db.delete(it)
    db.commit()
    return {"status": "deleted", "id": item_id}
