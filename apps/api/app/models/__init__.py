from sqlalchemy import Column, Integer, String, ForeignKey, DateTime, UniqueConstraint, Boolean, Text, Float, LargeBinary
from app.database import Base, now

class Tenant(Base):
    __tablename__ = "tenants"
    id = Column(Integer, primary_key=True)
    code = Column(String, unique=True, index=True)
    name = Column(String)
    active = Column(Boolean, default=True)
    plan = Column(String, default="standard")
    created_at = Column(DateTime, default=now)

class Branch(Base):
    __tablename__ = "branches"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), index=True)
    code = Column(String, index=True)
    name = Column(String)
    address = Column(String, nullable=True)
    phone = Column(String, nullable=True)
    active = Column(Boolean, default=True)
    __table_args__ = (UniqueConstraint("tenant_id", "code"),)

class Terminal(Base):
    __tablename__ = "terminals"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), index=True)
    branch_id = Column(Integer, ForeignKey("branches.id"), index=True)
    code = Column(String)
    name = Column(String)
    device_fingerprint = Column(String, nullable=True)
    active = Column(Boolean, default=True)
    __table_args__ = (UniqueConstraint("tenant_id", "code"),)

class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, ForeignKey("tenants.id"), index=True)
    branch_id = Column(Integer, ForeignKey("branches.id"), nullable=True, index=True)
    emp_id = Column(String)
    name = Column(String)
    role = Column(String)
    pw = Column(String)
    pin = Column(String, nullable=True)
    __table_args__ = (UniqueConstraint("tenant_id", "emp_id"),)

class Item(Base):
    __tablename__ = "items"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    branch_id = Column(Integer, nullable=True, index=True)
    category = Column(String, default="General")
    name = Column(String)
    barcode = Column(String, index=True, nullable=True)
    price = Column(Integer, nullable=True)  # paisa (optional)
    station = Column(String, default="kitchen")
    image_url = Column(String, nullable=True)
    __table_args__ = (UniqueConstraint("tenant_id", "barcode"),)

class Shift(Base):
    __tablename__ = "shifts"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    branch_id = Column(Integer, nullable=True, index=True)
    client_uuid = Column(String, nullable=True)
    label = Column(String)
    opened_by = Column(Integer)
    opened_at = Column(DateTime, default=now)
    closed_at = Column(DateTime, nullable=True)
    opening_cash = Column(Integer, default=0)
    closing_cash = Column(Integer, nullable=True)

class Order(Base):
    __tablename__ = "orders"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    branch_id = Column(Integer, nullable=True, index=True)
    shift_id = Column(Integer, index=True)
    client_uuid = Column(String, index=True)
    channel = Column(String)
    slot = Column(String)
    waiter = Column(String, nullable=True)
    platform_ref = Column(String, nullable=True)   # order number on Foodpanda / Pathao / Foodi
    commission = Column(Integer, default=0)        # platform commission in paisa
    status = Column(String, default="open")
    subtotal = Column(Integer)
    vat = Column(Integer)
    service = Column(Integer)
    total = Column(Integer)
    created_at = Column(DateTime, default=now)
    __table_args__ = (UniqueConstraint("tenant_id", "client_uuid"),)

class Line(Base):
    __tablename__ = "order_lines"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    item_id = Column(Integer)
    name = Column(String)
    qty = Column(Integer)
    unit_price = Column(Integer)
    station = Column(String)

class Payment(Base):
    __tablename__ = "payments"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    client_uuid = Column(String, nullable=True, index=True)
    method = Column(String)
    amount = Column(Integer)
    created_at = Column(DateTime, default=now)

# Production Ingredients with Barcode and Pack Specs
class Ingredient(Base):
    __tablename__ = "ingredients"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    barcode = Column(String, index=True, nullable=True)
    name = Column(String)
    unit = Column(String)  # Base unit: "g", "ml", "pcs"
    pack_size = Column(Float, default=1.0)
    pack_unit = Column(String, default="pcs")
    min_stock = Column(Integer, default=0)  # par level in base units
    current_stock = Column(Float, default=0.0)
    cost_per_unit = Column(Integer, default=0)
    __table_args__ = (UniqueConstraint("tenant_id", "barcode"),)

class Recipe(Base):
    __tablename__ = "recipes"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    item_id = Column(Integer, ForeignKey("items.id"), index=True)
    version = Column(Integer, default=1)
    status = Column(String, default="draft")  # "draft", "approved", "superseded"
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=now)
    approved_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    approved_at = Column(DateTime, nullable=True)

class RecipeItem(Base):
    __tablename__ = "recipe_items"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id"), nullable=True, index=True)
    item_id = Column(Integer, ForeignKey("items.id"), index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"), index=True)
    qty = Column(Integer)  # base units (g, ml, pcs)
    input_amount = Column(Float, nullable=True)
    input_unit = Column(String, nullable=True)
    version = Column(Integer, default=1)

class InventoryBatch(Base):
    __tablename__ = "inventory_batches"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    batch_type = Column(String, index=True)  # "central", "bazar", "sale"
    batch_date = Column(String, index=True)  # YYYY-MM-DD
    status = Column(String, default="draft")  # "draft", "approved"
    note = Column(String, nullable=True)
    allow_negative_stock = Column(Boolean, default=False)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=now)
    approved_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    approved_at = Column(DateTime, nullable=True)

class InventoryBatchLine(Base):
    __tablename__ = "inventory_batch_lines"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    batch_id = Column(Integer, ForeignKey("inventory_batches.id"), index=True)
    bazar_item_id = Column(Integer, ForeignKey("ingredients.id"), nullable=True)
    menu_item_id = Column(Integer, ForeignKey("items.id"), nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id"), nullable=True)
    recipe_version = Column(Integer, nullable=True)
    quantity = Column(Float)  # base units (int or float) for central/bazar, servings for sale
    pack_count = Column(Float, default=1.0)
    total_cost = Column(Integer, default=0)  # integer paisa paid for this line (Daily Bazar)

class StockLedger(Base):
    __tablename__ = "stock_ledger"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    bazar_item_id = Column(Integer, ForeignKey("ingredients.id"), index=True)
    quantity = Column(Float)  # + added, - removed (int or float in base units)
    type = Column(String, index=True)  # "central", "bazar", "sale", "wastage", "reversal"
    batch_id = Column(Integer, ForeignKey("inventory_batches.id"), nullable=True, index=True)
    ref_ledger_id = Column(Integer, nullable=True)
    date = Column(String, index=True)  # YYYY-MM-DD
    reason = Column(String, nullable=True)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=now)

class StockMovement(Base):
    __tablename__ = "stock_movements"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"), index=True)
    movement_type = Column(String)  # "sale_deduction", "daily_bazar", "wastage", "adjustment"
    qty_change = Column(Float)
    unit = Column(String)
    cost_paisa = Column(Integer, default=0)
    ref_order_id = Column(Integer, nullable=True)
    ref_trip_id = Column(Integer, nullable=True)
    reason = Column(String, nullable=True)
    created_by = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=now)

class BazarTrip(Base):
    __tablename__ = "bazar_trips"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    trip_name = Column(String)
    shopper_name = Column(String)
    total_cost = Column(Integer, default=0)
    status = Column(String, default="completed")  # "completed", "approved"
    receipt_memo = Column(String, nullable=True)
    created_by = Column(Integer, nullable=True)
    created_at = Column(DateTime, default=now)

class DailyBazar(Base):
    __tablename__ = "daily_bazar"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    trip_id = Column(Integer, ForeignKey("bazar_trips.id"), nullable=True, index=True)
    client_uuid = Column(String, nullable=True)
    ingredient_id = Column(Integer, ForeignKey("ingredients.id"))
    qty_purchased = Column(Integer)
    total_cost = Column(Integer)
    purchased_at = Column(DateTime, default=now)
    purchased_by = Column(Integer)

class VoidRefund(Base):
    __tablename__ = "voids_refunds"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    type = Column(String)
    reason = Column(String)
    amount = Column(Integer)
    approved_by = Column(Integer, ForeignKey("users.id"))
    created_at = Column(DateTime, default=now)

class ChannelSetting(Base):
    """Per sales channel (foodpanda, pathao, foodi, ...): commission and how VAT is charged."""
    __tablename__ = "channel_settings"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    channel = Column(String, index=True)
    commission_pct = Column(Float, default=0.0)
    prices_include_vat = Column(Boolean, default=True)
    __table_args__ = (UniqueConstraint("tenant_id", "channel"),)

class ItemChannelPrice(Base):
    """A menu item's price on one channel (e.g. its Foodpanda price), in paisa."""
    __tablename__ = "item_channel_prices"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    item_id = Column(Integer, ForeignKey("items.id"), index=True)
    channel = Column(String, index=True)
    price = Column(Integer)
    __table_args__ = (UniqueConstraint("tenant_id", "item_id", "channel"),)

class TableLayout(Base):
    __tablename__ = "table_layouts"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    branch_id = Column(Integer, nullable=True)
    channel = Column(String, default="dine_in")
    layout_json = Column(Text, default="[]")

class PrintJob(Base):
    __tablename__ = "print_jobs"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    branch_id = Column(Integer, nullable=True)
    order_id = Column(Integer, ForeignKey("orders.id"))
    type = Column(String)
    station = Column(String)
    payload = Column(Text)
    status = Column(String, default="pending")
    created_at = Column(DateTime, default=now)

# =========================================================================
# PRACTICE SANDBOX TABLES (Completely isolated from real production data)
# =========================================================================

class PracticeItem(Base):
    __tablename__ = "practice_items"
    id = Column(Integer, primary_key=True)
    barcode = Column(String, unique=True, index=True)
    name = Column(String)
    category = Column(String, default="General")
    base_unit = Column(String)  # "g", "ml", "pcs"
    pack_size = Column(Float, default=1.0)
    pack_unit = Column(String, default="pack")
    current_stock = Column(Float, default=0.0)
    par_level = Column(Float, default=10.0)
    default_cost = Column(Integer, default=0)  # paisa

class PracticeTrip(Base):
    __tablename__ = "practice_trips"
    id = Column(Integer, primary_key=True)
    trip_name = Column(String)
    shopper_name = Column(String)
    total_cost = Column(Integer, default=0)  # paisa
    item_count = Column(Integer, default=0)
    status = Column(String, default="approved")
    created_at = Column(DateTime, default=now)

class PracticeTripLine(Base):
    __tablename__ = "practice_trip_lines"
    id = Column(Integer, primary_key=True)
    trip_id = Column(Integer, ForeignKey("practice_trips.id"), index=True)
    item_id = Column(Integer, ForeignKey("practice_items.id"))
    pack_count = Column(Float, default=1.0)
    total_units = Column(Float)
    unit_cost = Column(Integer, default=0)
    total_cost = Column(Integer, default=0)

class PracticeStockMovement(Base):
    __tablename__ = "practice_stock_movements"
    id = Column(Integer, primary_key=True)
    item_id = Column(Integer, ForeignKey("practice_items.id"), index=True)
    movement_type = Column(String)  # "practice_bazar", "practice_usage", "reset"
    qty_change = Column(Float)
    reason = Column(String, nullable=True)
    created_at = Column(DateTime, default=now)

# =========================================================================
# BAZAAR REQUISITIONS (chef list -> AI sorting -> approval -> WhatsApp per shop)
# =========================================================================

class BazaarShop(Base):
    __tablename__ = "bazaar_shops"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    name = Column(String)
    phone = Column(String)  # as entered, e.g. 01712345678
    sells = Column(String, default="")  # free text hint for the AI, e.g. "chicken, eggs"
    active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    created_at = Column(DateTime, default=now)

class BazaarItemRoute(Base):
    """Learned item -> shop mapping, saved every time a list is approved."""
    __tablename__ = "bazaar_item_routes"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    item_key = Column(String, index=True)  # normalized lowercase name
    display_name = Column(String)
    name_bn = Column(String, nullable=True)  # Bangla name the owner approved
    unit = Column(String, nullable=True)
    shop_id = Column(Integer, ForeignKey("bazaar_shops.id"))
    updated_at = Column(DateTime, default=now)
    __table_args__ = (UniqueConstraint("tenant_id", "item_key"),)

class BazaarRequisition(Base):
    __tablename__ = "bazaar_requisitions"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    client_uuid = Column(String, nullable=True)
    raw_text = Column(Text)
    note = Column(String, nullable=True)
    needed_by = Column(String, nullable=True)
    note_bn = Column(String, nullable=True)  # Bangla versions used in shop messages
    needed_by_bn = Column(String, nullable=True)
    status = Column(String, default="pending", index=True)  # pending, approved, rejected
    parser = Column(String, default="rules")  # "ai" or "rules"
    reject_reason = Column(String, nullable=True)
    created_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    created_at = Column(DateTime, default=now)
    approved_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    approved_at = Column(DateTime, nullable=True)
    __table_args__ = (UniqueConstraint("tenant_id", "client_uuid"),)

class BazaarRequisitionLine(Base):
    __tablename__ = "bazaar_requisition_lines"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    requisition_id = Column(Integer, ForeignKey("bazaar_requisitions.id"), index=True)
    sort = Column(Integer, default=0)
    name = Column(String)
    name_bn = Column(String, nullable=True)  # what the shop sees on WhatsApp
    qty = Column(Float, nullable=True)
    unit = Column(String, default="")
    shop_id = Column(Integer, ForeignKey("bazaar_shops.id"), nullable=True)
    flagged = Column(Boolean, default=False)
    flag_reason = Column(String, nullable=True)
    original_text = Column(String, nullable=True)

class BazaarSend(Base):
    __tablename__ = "bazaar_sends"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    requisition_id = Column(Integer, ForeignKey("bazaar_requisitions.id"), index=True)
    shop_id = Column(Integer, ForeignKey("bazaar_shops.id"))
    sent_by = Column(Integer, ForeignKey("users.id"), nullable=True)
    sent_at = Column(DateTime, default=now)

class BazaarSetting(Base):
    __tablename__ = "bazaar_settings"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, unique=True, index=True)
    manager_phone = Column(String, nullable=True)  # purchase manager's WhatsApp: chef alerts + copies
    business_name_bn = Column(String, nullable=True)  # heading of shop messages, e.g. ক্রাউন কফি
    # Learning stage: for this many days every shop the AI guesses is highlighted for the owner to confirm.
    learning_started_at = Column(DateTime(timezone=True), nullable=True)  # None = from the first list
    learning_days = Column(Integer, default=30)


class BazaarPushSub(Base):
    """A phone/browser that asked for a notification when a chef sends a bazaar list."""
    __tablename__ = "bazaar_push_subs"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    user_id = Column(Integer, index=True)
    endpoint = Column(Text, unique=True)
    p256dh = Column(String)
    auth = Column(String)
    created_at = Column(DateTime(timezone=True), default=now)


class PushVapidKey(Base):
    """Server key pair for Web Push, made once on first use (or set VAPID_* env vars)."""
    __tablename__ = "push_vapid_keys"
    id = Column(Integer, primary_key=True)
    public_key = Column(Text)   # base64url, uncompressed P-256 point, for the browser
    private_key = Column(Text)  # PEM


# ---------- CCTV: table tracking from the café cameras ----------
# A small agent on a café computer reads the cameras, counts people inside each table's outline,
# and reports the counts here. The server turns counts into table states and visits.

class CctvCamera(Base):
    __tablename__ = "cctv_cameras"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    key = Column(String)  # e.g. "cam1": the agent's cameras.json maps it to the camera's stream address
    name = Column(String)
    active = Column(Boolean, default=True)
    sort_order = Column(Integer, default=0)
    last_seen_at = Column(DateTime(timezone=True), nullable=True)
    last_error = Column(String, nullable=True)
    people_now = Column(Integer, default=0)
    snapshot = Column(LargeBinary, nullable=True)  # latest small JPEG only, overwritten each time
    snapshot_at = Column(DateTime(timezone=True), nullable=True)
    __table_args__ = (UniqueConstraint("tenant_id", "key"),)


class CctvTable(Base):
    __tablename__ = "cctv_tables"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    camera_id = Column(Integer, ForeignKey("cctv_cameras.id"), index=True)
    label = Column(String)
    seats = Column(Integer, default=2)
    polygon_json = Column(Text, default="[]")  # [[x, y], ...] in 0..1 of the camera picture
    sort_order = Column(Integer, default=0)
    state = Column(String, default="free")  # free, occupied, dirty
    state_since = Column(DateTime(timezone=True), default=now)
    guests = Column(Integer, default=0)
    empty_since = Column(DateTime(timezone=True), nullable=True)  # occupied table that looks empty, not yet long enough
    last_alert_at = Column(DateTime(timezone=True), nullable=True)
    visit_id = Column(Integer, nullable=True)  # the open visit while occupied, then the visit waiting to be cleaned


class CctvVisit(Base):
    __tablename__ = "cctv_visits"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, index=True)
    table_id = Column(Integer, ForeignKey("cctv_tables.id"), index=True)
    started_at = Column(DateTime(timezone=True), index=True)
    ended_at = Column(DateTime(timezone=True), nullable=True)
    max_guests = Column(Integer, default=0)
    seated_at_dirty = Column(Boolean, default=False)  # guests sat down before the table was cleaned
    cleaned_at = Column(DateTime(timezone=True), nullable=True)
    cleaned_by = Column(Integer, nullable=True)


class CctvSetting(Base):
    __tablename__ = "cctv_settings"
    id = Column(Integer, primary_key=True)
    tenant_id = Column(Integer, unique=True, index=True)
    agent_token_hash = Column(String, nullable=True)  # sha256 of the agent's secret
    agent_token_hint = Column(String, nullable=True)  # last 4 characters, to recognise it
    agent_last_seen_at = Column(DateTime(timezone=True), nullable=True)
    leave_grace_sec = Column(Integer, default=90)   # empty this long = guests have left
    dirty_alert_min = Column(Integer, default=5)    # alert when a table waits this long to be cleaned
    long_stay_min = Column(Integer, default=90)     # highlight guests sitting this long
