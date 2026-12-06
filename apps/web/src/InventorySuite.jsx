import { useState, useEffect, useRef } from "react";
import { PrintableBarcodeSheet, BarcodeSvg, classifyIngredient } from "./BarcodeSheet";
import { CameraScannerModal } from "./CameraScanner";
import { IconAlert, IconClose, IconCheck, IconEdit, IconPlus, IconPrinter, IconSearch, IconArrowLeft, IconLock, IconCamera, IconDownload } from "./Icons";

const todayISO = () => new Date().toISOString().slice(0, 10);

const cleanNum = (v) => {
  const n = Number(v || 0);
  return Number.isFinite(n) ? Number(n.toFixed(3)) : 0;
};

const formatQty = (qty, baseUnit) => {
  const n = cleanNum(qty);
  if (baseUnit === "g" || baseUnit === "gm") {
    return `${n}gm`;
  }
  if (baseUnit === "ml") {
    if (Math.abs(n) >= 1000) {
      const liters = Number((n / 1000).toFixed(3));
      return `${liters}L (${n}ml)`;
    }
    return `${n}ml`;
  }
  return `${n} ${baseUnit || ""}`.trim();
};

export const formatBazarName = (name, unit = "g") => {
  if (!name) return "";
  const u = (unit || "g").toLowerCase();
  if ((u === "g" || u === "gm") && !name.toLowerCase().includes("gm")) {
    return `${name} 100gm`;
  }
  if (u === "ml" && !name.toLowerCase().includes("ml")) {
    return `${name} 100ml`;
  }
  return name;
};

const tk = (p) => (p != null && p > 0 ? "৳" + (p / 100).toFixed(2) : "Needs Price");

function OwnerPasswordModal({ title, description, requireReason = false, onClose, onConfirm }) {
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [err, setErr] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const submit = async () => {
    if (requireReason && !reason.trim()) {
      setErr("Please enter a reason.");
      return;
    }
    if (!password.trim()) {
      setErr("Owner password is required.");
      return;
    }
    setSubmitting(true);
    setErr("");
    try {
      await onConfirm(password.trim(), reason.trim());
    } catch (e) {
      setErr(e.message || "Authorization failed");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="confirm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="confirm-modal-icon" style={{ background: "var(--brand-light)", color: "var(--brand-primary)" }}>
          <IconLock size={22} />
        </div>
        <h3 style={{ margin: "0 0 0.35rem", fontSize: "1.15rem", fontWeight: 800, color: "var(--ink)", letterSpacing: "-0.02em" }}>
          {title || "Owner Authorization Required"}
        </h3>
        <p style={{ margin: "0 0 1.1rem", color: "var(--ink-muted)", fontSize: "0.88rem", lineHeight: 1.5 }}>
          {description || "Editing an approved record requires the Owner password."}
        </p>

        {requireReason && (
          <div style={{ marginBottom: "0.85rem" }}>
            <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "0.3rem", textTransform: "uppercase" }}>
              Reason *
            </label>
            <input
              type="text"
              placeholder="e.g. Wrong scan count or quantity correction"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              style={{ width: "100%" }}
              autoFocus
            />
          </div>
        )}

        <div style={{ marginBottom: "0.85rem" }}>
          <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "0.3rem", textTransform: "uppercase" }}>
            Owner Password *
          </label>
          <input
            type="password"
            placeholder="Enter Owner Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            style={{ width: "100%" }}
            autoFocus={!requireReason}
          />
        </div>

        {err && (
          <div style={{ background: "var(--rose-light)", border: "1px solid var(--rose-border)", color: "var(--rose)", padding: "0.55rem 0.75rem", borderRadius: "8px", fontSize: "0.84rem", fontWeight: 700, marginBottom: "0.85rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <IconAlert size={15} color="var(--rose)" />
            <span>{err}</span>
          </div>
        )}

        <div style={{ display: "flex", gap: "0.65rem", justifyContent: "flex-end" }}>
          <button onClick={onClose} disabled={submitting} style={{ minHeight: "40px", padding: "0.5rem 1.1rem" }}>
            Cancel
          </button>
          <button className="primary" onClick={submit} disabled={submitting} style={{ minHeight: "40px", padding: "0.5rem 1.25rem", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
            <IconLock size={14} />
            <span>{submitting ? "Verifying..." : "Authorize & Save"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

function BatchScannerView({ batchType, token, api, userRole, onChanged }) {
  const isManager = userRole === "owner" || userRole === "manager";
  const isSale = batchType === "sale";
  const hasDate = batchType === "bazar" || batchType === "sale";

  const [bazarItems, setBazarItems] = useState([]);
  const [menuItems, setMenuItems] = useState([]);
  const [batches, setBatches] = useState([]);
  const [activeBatch, setActiveBatch] = useState(null);
  const [batchDate, setBatchDate] = useState(todayISO());
  const [lines, setLines] = useState([]);
  const [allowNegative, setAllowNegative] = useState(false);
  const [scanInput, setScanInput] = useState("");
  const [msg, setMsg] = useState({ text: "", type: "info" });
  const [editApprovedMode, setEditApprovedMode] = useState(false);
  const [showOwnerAuth, setShowOwnerAuth] = useState(false);
  const [showClearAuth, setShowClearAuth] = useState(false);
  const [showDeleteBatchAuth, setShowDeleteBatchAuth] = useState(false);
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [showManualPicker, setShowManualPicker] = useState(true);
  const [manualSearch, setManualSearch] = useState("");
  const [manualCat, setManualCat] = useState("All");
  const [qtyDrafts, setQtyDrafts] = useState({}); // { [rowKey]: string }
  const [qtyUnits, setQtyUnits] = useState({});   // { [rowKey]: "g" | "kg" | "ml" | "L" | "pcs" }
  const scanRef = useRef(null);
  const linesRef = useRef([]);
  const activeBatchRef = useRef(null);
  const qtyDraftsRef = useRef({});
  const qtyUnitsRef = useRef({});
  const syncChainRef = useRef(Promise.resolve());
  const pendingSyncsRef = useRef(0);

  linesRef.current = lines;
  activeBatchRef.current = activeBatch;
  qtyDraftsRef.current = qtyDrafts;
  qtyUnitsRef.current = qtyUnits;

  const refocusScan = () => {
    setTimeout(() => scanRef.current?.focus(), 20);
  };

  const loadData = async () => {
    try {
      const [inv, allMenu, batchList] = await Promise.all([
        api("/inventory", token),
        api("/items", token),
        api(`/batches?batch_type=${batchType}`, token),
      ]);
      setBazarItems(inv);
      setMenuItems(allMenu);
      setBatches(batchList);
    } catch (e) {
      setMsg({ text: e.message, type: "error" });
    }
  };

  useEffect(() => {
    setActiveBatch(null);
    setLines([]);
    setAllowNegative(false);
    setManualSearch("");
    setManualCat("All");
    setMsg({ text: "", type: "info" });
    loadData();
    refocusScan();
  }, [batchType, token]);

  // Global hardware laser scanner capture (works spontaneously even if input isn't focused)
  const handleScanRef = useRef(null);
  useEffect(() => {
    let buffer = "";
    let lastKeyTime = 0;

    const onGlobalKeyDown = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const now = Date.now();
      if (now - lastKeyTime > 120) {
        buffer = "";
      }
      lastKeyTime = now;

      if (e.key === "Enter") {
        if (buffer.length >= 3) {
          e.preventDefault();
          const code = buffer;
          buffer = "";
          handleScanRef.current?.(code);
        } else {
          buffer = "";
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, []);

  const ensureDraftBatch = async () => {
    if (activeBatchRef.current && activeBatchRef.current.status === "draft") {
      return activeBatchRef.current;
    }
    const created = await api("/batches", token, {
      batch_type: batchType,
      batch_date: hasDate ? batchDate : todayISO(),
    });
    activeBatchRef.current = created;
    setActiveBatch(created);
    return created;
  };

  const syncLinesToServer = async (batchObj, nextLines, negFlag = allowNegative, ownerPassword = null) => {
    const payload = {
      batch_date: hasDate ? batchDate : batchObj.batch_date,
      allow_negative_stock: negFlag,
      lines: nextLines.map((l) =>
        isSale
          ? { menu_item_id: l.menu_item_id, quantity: l.quantity }
          : {
              bazar_item_id: l.bazar_item_id,
              quantity: l.quantity,
              pack_count: l.pack_count || 1,
              total_cost: Math.max(0, Math.round(l.total_cost || 0)),
            }
      ),
      ...(ownerPassword ? { owner_password: ownerPassword } : {}),
    };
    const updated = await api(`/batches/${batchObj.id}/lines`, token, payload, "PUT");
    activeBatchRef.current = updated;
    setActiveBatch(updated);
    // Only replace local lines when no newer optimistic scan is still queued
    if (pendingSyncsRef.current <= 1) {
      linesRef.current = updated.lines || [];
      setLines(updated.lines || []);
    }
    loadData();
    onChanged?.();
    return updated;
  };

  const enqueueOptimisticSync = (nextLines) => {
    linesRef.current = nextLines;
    setLines(nextLines);
    pendingSyncsRef.current += 1;
    syncChainRef.current = syncChainRef.current
      .then(async () => {
        const batchObj = await ensureDraftBatch();
        await syncLinesToServer(batchObj, linesRef.current);
      })
      .catch((e) => {
        setMsg({ text: e.message, type: "error" });
      })
      .finally(() => {
        pendingSyncsRef.current = Math.max(0, pendingSyncsRef.current - 1);
      });
  };

  const openBatch = async (id) => {
    try {
      const b = await api(`/batches/${id}`, token);
      setActiveBatch(b);
      setBatchDate(b.batch_date || todayISO());
      setLines(b.lines || []);
      setAllowNegative(Boolean(b.allow_negative_stock));
      setEditApprovedMode(false);
      setShowOwnerAuth(false);
      setMsg({ text: `Loaded ${b.status.toUpperCase()} batch #${b.id}`, type: "info" });
      refocusScan();
    } catch (e) {
      setMsg({ text: e.message, type: "error" });
    }
  };

  const startNewDraft = () => {
    setActiveBatch(null);
    setLines([]);
    setAllowNegative(false);
    setEditApprovedMode(false);
    setShowOwnerAuth(false);
    setBatchDate(todayISO());
    setMsg({ text: "Started new draft batch. Ready to scan.", type: "info" });
    refocusScan();
  };

  const handleScan = async (raw) => {
    const code = raw.trim().toUpperCase();
    setScanInput("");
    if (!code) {
      refocusScan();
      return;
    }
    if (activeBatch && activeBatch.status === "approved" && !editApprovedMode) {
      setMsg({ text: "Approved batch is locked. Click 'Edit Approved Batch' (Owner Password required) or start a new draft.", type: "error" });
      refocusScan();
      return;
    }

    // Quantity modifier barcodes
    if (code.startsWith("QTY-")) {
      if (linesRef.current.length === 0) {
        setMsg({ text: "Scan an item first before scanning a quantity code.", type: "error" });
        refocusScan();
        return;
      }
      const next = [...linesRef.current];
      const last = { ...next[next.length - 1] };

      if (isSale) {
        if (code === "QTY-X1") last.quantity = 1;
        else if (code === "QTY-X5") last.quantity = 5;
        else if (code === "QTY-X10") last.quantity = 10;
        else if (code === "QTY-X50") last.quantity = 50;
        else {
          setMsg({ text: `Modifier ${code} is only for weight/volume items.`, type: "error" });
          refocusScan();
          return;
        }
      } else {
        const pSize = last.pack_size || 1;
        if (code === "QTY-X1") { last.pack_count = 1; last.quantity = Math.round(pSize); }
        else if (code === "QTY-X5") { last.pack_count = 5; last.quantity = Math.round(5 * pSize); }
        else if (code === "QTY-X10") { last.pack_count = 10; last.quantity = Math.round(10 * pSize); }
        else if (code === "QTY-X50") { last.pack_count = 50; last.quantity = Math.round(50 * pSize); }
        else if (code === "QTY-PLUS1KG") {
          if (last.base_unit !== "g") { setMsg({ text: "QTY-PLUS1KG only applies to gram (g) items.", type: "error" }); refocusScan(); return; }
          last.quantity += 1000;
        } else if (code === "QTY-PLUS5KG") {
          if (last.base_unit !== "g") { setMsg({ text: "QTY-PLUS5KG only applies to gram (g) items.", type: "error" }); refocusScan(); return; }
          last.quantity += 5000;
        } else if (code === "QTY-PLUS1L") {
          if (last.base_unit !== "ml") { setMsg({ text: "QTY-PLUS1L only applies to ml items.", type: "error" }); refocusScan(); return; }
          last.quantity += 1000;
        } else if (code === "QTY-PLUS5L") {
          if (last.base_unit !== "ml") { setMsg({ text: "QTY-PLUS5L only applies to ml items.", type: "error" }); refocusScan(); return; }
          last.quantity += 5000;
        } else {
          setMsg({ text: `Unknown quantity code: ${code}`, type: "error" });
          refocusScan();
          return;
        }
      }

      next[next.length - 1] = last;
      if (editApprovedMode) {
        linesRef.current = next;
        setLines(next);
        setMsg({ text: `Applied ${code} to ${last.name} (unsaved — click Save Approved Changes)`, type: "info" });
      } else {
        setMsg({ text: `Applied ${code} to ${last.name}`, type: "info" });
        enqueueOptimisticSync(next);
      }
      refocusScan();
      return;
    }

    // Item scan
    if (isSale) {
      const matched = menuItems.find((m) => m.barcode && m.barcode.toUpperCase() === code);
      if (!matched) {
        setMsg({ text: `Unknown menu barcode: ${code}`, type: "error" });
        refocusScan();
        return;
      }
      if (matched.recipe_status !== "approved") {
        setMsg({ text: `Recipe not approved for ${matched.name}`, type: "error" });
        refocusScan();
        return;
      }

      const next = [...linesRef.current];
      const idx = next.findIndex((l) => l.menu_item_id === matched.id);
      if (idx >= 0) {
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
      } else {
        next.push({ menu_item_id: matched.id, name: matched.name, barcode: matched.barcode, quantity: 1 });
      }
      if (editApprovedMode) {
        linesRef.current = next;
        setLines(next);
        setMsg({ text: `Scanned: ${matched.name} (+1 serving — unsaved)`, type: "info" });
      } else {
        setMsg({ text: `Scanned: ${matched.name} (+1 serving)`, type: "info" });
        enqueueOptimisticSync(next);
      }
    } else {
      const matched = bazarItems.find((i) => i.barcode && i.barcode.toUpperCase() === code);
      if (!matched) {
        setMsg({ text: `Unknown bazar item barcode: ${code}`, type: "error" });
        refocusScan();
        return;
      }

      const packSize = matched.pack_size || 1;
      const next = [...linesRef.current];
      const idx = next.findIndex((l) => l.bazar_item_id === matched.id);
      if (idx >= 0) {
        next[idx] = {
          ...next[idx],
          quantity: cleanNum(Number(next[idx].quantity || 0) + packSize),
          pack_count: (next[idx].pack_count || 1) + 1,
        };
      } else {
        next.push({
          bazar_item_id: matched.id,
          name: matched.name,
          barcode: matched.barcode,
          base_unit: matched.base_unit,
          pack_size: packSize,
          quantity: packSize,
          pack_count: 1,
          total_cost: 0,
        });
      }
      if (editApprovedMode) {
        linesRef.current = next;
        setLines(next);
        setMsg({ text: `Scanned: ${matched.name} (+${formatQty(packSize, matched.base_unit)} — unsaved)`, type: "info" });
      } else {
        setMsg({ text: `Scanned: ${matched.name} (+${formatQty(packSize, matched.base_unit)})`, type: "info" });
        enqueueOptimisticSync(next);
      }
    }
    refocusScan();
  };
  handleScanRef.current = handleScan;

  const rowKeyFor = (l, idx) => `${isSale ? l.menu_item_id : l.bazar_item_id}-${idx}`;

  const getDisplayUnit = (l, idx) => {
    const key = rowKeyFor(l, idx);
    if (qtyUnits[key]) return qtyUnits[key];
    return l.base_unit === "g" || l.base_unit === "gm" ? "g" : l.base_unit === "ml" ? "ml" : "pcs";
  };

  const toDisplayVal = (baseQty, displayUnit) => {
    const n = cleanNum(baseQty);
    if (displayUnit === "kg" || displayUnit === "L") {
      return cleanNum(n / 1000);
    }
    return n;
  };

  const toBaseVal = (valNum, displayUnit) => {
    if (displayUnit === "kg" || displayUnit === "L") {
      return cleanNum(valNum * 1000);
    }
    return cleanNum(valNum);
  };

  const flushDraftsIntoLines = (sourceLines = linesRef.current) => {
    const drafts = qtyDraftsRef.current;
    const units = qtyUnitsRef.current;
    let changed = false;
    const next = sourceLines.map((line, idx) => {
      const key = rowKeyFor(line, idx);
      if (drafts[key] === undefined) return line;
      const unit = units[key] || (line.base_unit === "g" || line.base_unit === "gm" ? "g" : line.base_unit === "ml" ? "ml" : "pcs");
      const parsed = isSale ? parseInt(drafts[key], 10) : parseFloat(drafts[key]);
      if (isNaN(parsed) || parsed <= 0) return line;
      const baseQty = isSale ? parsed : toBaseVal(parsed, unit);
      if (baseQty <= 0 || baseQty === line.quantity) return line;
      changed = true;
      return { ...line, quantity: baseQty };
    });
    if (Object.keys(drafts).length > 0) {
      qtyDraftsRef.current = {};
      setQtyDrafts({});
    }
    return { next, changed };
  };

  const adjustLine = (idx, delta) => {
    if (activeBatchRef.current?.status === "approved" && !editApprovedMode) return;
    const next = [...linesRef.current];
    const line = next[idx];
    if (!line) return;
    const unit = getDisplayUnit(line, idx);
    const step = isSale ? 1 : (unit === "kg" || unit === "L" ? 500 : (line.pack_size || 1));
    const newQty = cleanNum(Number(line.quantity || 0) + delta * step);
    if (newQty <= 0) return;
    next[idx] = { ...line, quantity: newQty };
    const key = rowKeyFor(line, idx);
    setQtyDrafts((prev) => { const c = { ...prev }; delete c[key]; return c; });
    if (editApprovedMode) {
      linesRef.current = next;
      setLines(next);
    } else {
      enqueueOptimisticSync(next);
    }
    refocusScan();
  };

  const commitManualQty = (idx, rawStr, overrideUnit = null) => {
    if (activeBatchRef.current?.status === "approved" && !editApprovedMode) return;
    const line = linesRef.current[idx];
    if (!line) return;
    const key = rowKeyFor(line, idx);
    const unit = overrideUnit || getDisplayUnit(line, idx);
    const parsed = isSale ? parseInt(rawStr, 10) : parseFloat(rawStr);
    setQtyDrafts((prev) => { const c = { ...prev }; delete c[key]; return c; });
    if (isNaN(parsed) || parsed <= 0) return;
    const baseQty = isSale ? parsed : toBaseVal(parsed, unit);
    if (baseQty <= 0) return;
    const next = [...linesRef.current];
    next[idx] = { ...line, quantity: baseQty };
    if (editApprovedMode) {
      linesRef.current = next;
      setLines(next);
    } else {
      enqueueOptimisticSync(next);
    }
  };

  const setLineCost = (idx, takaStr) => {
    if (activeBatchRef.current?.status === "approved" && !editApprovedMode) return;
    const parsed = takaStr === "" ? 0 : parseFloat(takaStr);
    if (isNaN(parsed) || parsed < 0) return;
    const costPaisa = Math.round(parsed * 100);
    const next = [...linesRef.current];
    if (!next[idx]) return;
    next[idx] = { ...next[idx], total_cost: costPaisa };
    if (editApprovedMode) {
      linesRef.current = next;
      setLines(next);
    } else {
      enqueueOptimisticSync(next);
    }
  };

  const removeLine = (idx) => {
    if (activeBatchRef.current?.status === "approved" && !editApprovedMode) return;
    const next = linesRef.current.filter((_, i) => i !== idx);
    if (editApprovedMode) {
      linesRef.current = next;
      setLines(next);
    } else {
      enqueueOptimisticSync(next);
    }
    refocusScan();
  };

  const saveApprovedChanges = async (ownerPassword) => {
    const { next: flushedLines } = flushDraftsIntoLines(linesRef.current);
    linesRef.current = flushedLines;
    setLines(flushedLines);
    const batchObj = activeBatchRef.current;
    if (!batchObj || flushedLines.length === 0) {
      throw new Error("Approved batch must have at least one line.");
    }
    await syncLinesToServer(batchObj, flushedLines, allowNegative, ownerPassword);
    setEditApprovedMode(false);
    setShowOwnerAuth(false);
    setMsg({ text: `Approved Batch #${batchObj.id} updated with Owner authorization (ledger reconciled).`, type: "info" });
    refocusScan();
  };

  const approveBatch = async () => {
    const { next: flushedLines, changed } = flushDraftsIntoLines(linesRef.current);
    if (changed) {
      enqueueOptimisticSync(flushedLines);
    }
    // Wait for all queued scan/manual-edit syncs to reach the server before approving
    await syncChainRef.current;

    const batchObj = activeBatchRef.current;
    if (!batchObj || linesRef.current.length === 0) {
      setMsg({ text: "Scan at least one item before approving.", type: "error" });
      return;
    }
    const label = batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale";
    if (!window.confirm(`Confirm APPROVE ${label} Batch #${batchObj.id}? Approved batches cannot be edited or deleted.`)) {
      refocusScan();
      return;
    }
    try {
      const approved = await api(`/batches/${batchObj.id}/approve`, token, {
        allow_negative_stock: allowNegative,
      });
      activeBatchRef.current = approved;
      setActiveBatch(approved);
      linesRef.current = approved.lines || [];
      setLines(approved.lines || []);
      setMsg({ text: `${label} Batch #${approved.id} APPROVED and synced to inventory!`, type: "info" });
      loadData();
      onChanged?.();
    } catch (e) {
      if (isSale && !allowNegative && e.message && e.message.toLowerCase().includes("not enough stock")) {
        if (window.confirm(`${e.message}\n\nSome ingredients have 0 or low stock. Approve Daily Sale anyway and deduct into negative stock?`)) {
          try {
            setAllowNegative(true);
            const approved = await api(`/batches/${batchObj.id}/approve`, token, {
              allow_negative_stock: true,
            });
            activeBatchRef.current = approved;
            setActiveBatch(approved);
            linesRef.current = approved.lines || [];
            setLines(approved.lines || []);
            setMsg({ text: `${label} Batch #${approved.id} APPROVED (with negative stock override) and deducted from inventory!`, type: "info" });
            loadData();
            onChanged?.();
            refocusScan();
            return;
          } catch (e2) {
            setMsg({ text: e2.message, type: "error" });
            refocusScan();
            return;
          }
        }
      }
      setMsg({ text: e.message, type: "error" });
    }
    refocusScan();
  };

  const handleManualAdd = (item) => {
    if (activeBatchRef.current && activeBatchRef.current.status === "approved" && !editApprovedMode) {
      setMsg({ text: "Approved batch is locked. Click 'Edit Approved Batch' (Owner Password required) or start a new draft.", type: "error" });
      return;
    }
    if (isSale) {
      const next = [...linesRef.current];
      const idx = next.findIndex((l) => l.menu_item_id === item.id);
      if (idx >= 0) {
        next[idx] = { ...next[idx], quantity: next[idx].quantity + 1 };
      } else {
        next.push({ menu_item_id: item.id, name: item.name, barcode: item.barcode || "", quantity: 1 });
      }
      if (editApprovedMode) {
        linesRef.current = next;
        setLines(next);
        setMsg({ text: `Added: ${item.name} (+1 serving — unsaved)`, type: "info" });
      } else {
        setMsg({ text: `Added: ${item.name} (+1 serving)`, type: "info" });
        enqueueOptimisticSync(next);
      }
    } else {
      const packSize = item.pack_size || 1;
      const next = [...linesRef.current];
      const idx = next.findIndex((l) => l.bazar_item_id === item.id);
      if (idx >= 0) {
        next[idx] = {
          ...next[idx],
          quantity: cleanNum(Number(next[idx].quantity || 0) + packSize),
          pack_count: (next[idx].pack_count || 1) + 1,
        };
      } else {
        next.push({
          bazar_item_id: item.id,
          name: item.name,
          barcode: item.barcode || "",
          base_unit: item.base_unit || item.unit || "g",
          pack_size: packSize,
          quantity: packSize,
          pack_count: 1,
          total_cost: 0,
        });
      }
      if (editApprovedMode) {
        linesRef.current = next;
        setLines(next);
        setMsg({ text: `Added: ${item.name} (+${formatQty(packSize, item.base_unit || item.unit)} — unsaved)`, type: "info" });
      } else {
        setMsg({ text: `Added: ${item.name} (+${formatQty(packSize, item.base_unit || item.unit)})`, type: "info" });
        enqueueOptimisticSync(next);
      }
    }
  };

  // Build Category A-Z sorted catalog for Manual Selection (works for Opening Stock, Daily Bazar, and Daily Sale)
  const rawManualCatalog = isSale
    ? menuItems.filter((m) => m.recipe_status === "approved")
    : bazarItems;

  const manualCategoryMap = {};
  rawManualCatalog.forEach((item) => {
    const cat = isSale ? item.category || "General" : classifyIngredient(item.name);
    if (!manualCategoryMap[cat]) manualCategoryMap[cat] = [];
    manualCategoryMap[cat].push(item);
  });

  const sortedManualCategories = Object.keys(manualCategoryMap).sort((a, b) => a.localeCompare(b));
  const searchLower = manualSearch.trim().toLowerCase();
  const filteredManualGroups = sortedManualCategories
    .filter((cat) => manualCat === "All" || cat === manualCat)
    .map((cat) => {
      const list = [...manualCategoryMap[cat]]
        .filter(
          (item) =>
            !searchLower ||
            (item.name || "").toLowerCase().includes(searchLower) ||
            (item.barcode || "").toLowerCase().includes(searchLower)
        )
        .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
      return [cat, list];
    })
    .filter(([, list]) => list.length > 0);

  const lineQtyByItemId = {};
  lines.forEach((l) => {
    const id = isSale ? l.menu_item_id : l.bazar_item_id;
    if (id != null) lineQtyByItemId[id] = l.quantity;
  });

  const isApproved = activeBatch?.status === "approved";
  const isLocked = isApproved && !editApprovedMode;
  const warnings = activeBatch?.stock_warnings || [];
  const approvedCentralBatches = batchType === "central" ? batches.filter((b) => b.status === "approved") : [];
  const approvedOpeningBatch = approvedCentralBatches[0] || null;
  const totalBatchSpend = lines.reduce((acc, l) => acc + (l.total_cost || 0), 0);

  useEffect(() => {
    if (batchType === "central" && approvedOpeningBatch && !activeBatch) {
      openBatch(approvedOpeningBatch.id);
    }
  }, [batchType, approvedOpeningBatch?.id]);

  return (
    <div className="split-right">
      <div>
        <div className="card" style={{ border: "2px solid var(--blue-primary)", marginBottom: "1rem" }}>
          <div className="row" style={{ marginBottom: "0.75rem", flexWrap: "wrap" }}>
            <div>
              <h3 style={{ margin: 0, color: "var(--blue-primary)" }}>
                {batchType === "central" && "Opening Stock (Starting Count)"}
                {batchType === "bazar" && "Daily Bazar (Purchases)"}
                {batchType === "sale" && "Daily Sale (Menu Deductions)"}
              </h3>
              <small style={{ color: "var(--gray)" }}>
                {activeBatch ? `Batch #${activeBatch.id} · ${activeBatch.status.toUpperCase()}` : "New Draft Batch"}
              </small>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              {hasDate && (
                <input
                  type="date"
                  value={batchDate}
                  disabled={isLocked}
                  onChange={async (e) => {
                    setBatchDate(e.target.value);
                    if (activeBatch && activeBatch.status === "draft") {
                      await syncLinesToServer(activeBatch, lines, allowNegative);
                    }
                  }}
                />
              )}
              {!(batchType === "central" && approvedOpeningBatch) && (
                <button className="secondary" onClick={startNewDraft}>+ New Draft</button>
              )}
              {activeBatch && (
                <button
                  className="warn"
                  style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}
                  onClick={async () => {
                    if (activeBatch.status === "draft") {
                      if (!window.confirm(`Delete Draft Batch #${activeBatch.id}?`)) return;
                      try {
                        await api(`/batches/${activeBatch.id}/delete`, token, {});
                        setActiveBatch(null);
                        setLines([]);
                        setMsg({ text: `Draft Batch #${activeBatch.id} deleted.`, type: "info" });
                        loadData();
                        onChanged?.();
                      } catch (e) {
                        setMsg({ text: e.message, type: "error" });
                      }
                    } else {
                      setShowDeleteBatchAuth(true);
                    }
                  }}
                  title="Delete this batch"
                >
                  <IconClose size={13} />
                  <span>Delete Batch #{activeBatch.id}</span>
                </button>
              )}
              <button
                className="warn"
                style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}
                onClick={() => setShowClearAuth(true)}
                title="Clear all records in this section (Owner Password required)"
              >
                <IconLock size={13} />
                <span>
                  {batchType === "central" ? "Clear Opening Stock" : batchType === "bazar" ? "Clear Daily Bazar" : "Clear Daily Sale"}
                </span>
              </button>
            </div>
          </div>

          {batchType === "central" && approvedCentralBatches.length > 1 && (
            <div style={{ marginBottom: "0.75rem", padding: "0.7rem 0.9rem", borderRadius: "8px", background: "#fef3c7", border: "1px solid #f59e0b", color: "#92400e", fontSize: "0.84rem", fontWeight: 600 }}>
              <b>Multiple Approved Opening Stock Batches Detected ({approvedCentralBatches.length}):</b>{" "}
              {approvedCentralBatches.map((b) => `#${b.id}`).join(", ")}. Inventory combines all approved batches — select and delete any duplicate older batch from Batches History (Owner Password) so Opening Stock and Inventory match 1-to-1.
            </div>
          )}

          {batchType === "central" && approvedOpeningBatch && (
            <div style={{ marginBottom: "0.75rem", padding: "0.65rem 0.9rem", borderRadius: "8px", background: "var(--emerald-light)", border: "1px solid var(--emerald-border)", color: "#065f46", fontSize: "0.84rem", fontWeight: 600 }}>
              Opening Stock is a one-time initial count and is already approved (Batch #{approvedOpeningBatch.id}). Use <b>Daily Bazar</b> for new market purchases and <b>Daily Sale</b> for sales — or edit this batch below with Owner Password.
            </div>
          )}

          <div className="scanner-container" style={{ margin: "0.8rem 0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.5rem" }}>
              <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.05em", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
                <span className="live-dot" style={{ background: "var(--emerald)", display: "inline-block", width: "8px", height: "8px", borderRadius: "50%" }}></span>
                Hardware Laser Scanner Active (Auto-Focused)
              </span>
              <span style={{ fontSize: "0.75rem", background: "#334155", color: "#f8fafc", padding: "2px 8px", borderRadius: "4px" }}>
                CODE-128
              </span>
            </div>
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <input
                ref={scanRef}
                autoFocus
                disabled={isLocked}
                placeholder={
                  isSale
                    ? "Scan or type MENU barcode (e.g. MENU-JAPANESE-TOR) or QTY-X5..."
                    : "Scan or type BAZAR barcode (e.g. ING-CHICKEN-THI-G) or QTY-X5..."
                }
                style={{
                  flex: "1 1 220px",
                  fontSize: "1.05rem",
                  padding: "0.85rem 1rem",
                  borderRadius: "8px",
                }}
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && handleScan(scanInput)}
              />
              <button
                className="secondary"
                style={{ minHeight: "48px", padding: "0 1.15rem", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
                disabled={isLocked}
                onClick={() => setShowCameraScanner(true)}
                title="Scan barcode using device camera"
              >
                <IconCamera size={18} />
                <span>Camera Scan</span>
              </button>
              <button
                className="primary"
                style={{ minHeight: "48px", padding: "0 1.4rem", fontWeight: 700 }}
                disabled={isLocked}
                onClick={() => handleScan(scanInput)}
              >
                Scan Barcode
              </button>
            </div>
          </div>

          {showCameraScanner && (
            <CameraScannerModal
              title={
                isSale
                  ? "Scan Menu Barcode (Daily Sale)"
                  : batchType === "central"
                  ? "Scan Ingredient (Opening Stock)"
                  : "Scan Ingredient (Daily Bazar)"
              }
              subtitle="Align the barcode inside the frame — supports continuous scanning"
              continuous={true}
              onScan={(code) => handleScan(code)}
              onClose={() => {
                setShowCameraScanner(false);
                refocusScan();
              }}
            />
          )}

          <div style={{ marginTop: "0.6rem", display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
            <span style={{ fontSize: "0.8rem", color: "var(--gray)" }}>Qty Codes:</span>
            {(isSale
              ? ["QTY-X1", "QTY-X5", "QTY-X10", "QTY-X50"]
              : ["QTY-X1", "QTY-X5", "QTY-X10", "QTY-X50", "QTY-PLUS1KG", "QTY-PLUS5KG", "QTY-PLUS1L"]
            ).map((q) => (
              <button
                key={q}
                type="button"
                className="secondary"
                disabled={isLocked}
                style={{ minHeight: "34px", padding: "0.25rem 0.65rem", fontSize: "0.8rem" }}
                onClick={() => handleScan(q)}
              >
                {q}
              </button>
            ))}
          </div>

          {/* Categorized A-Z Manual Picker (works alongside Barcode Scanner in Opening Stock, Daily Bazar & Daily Sale) */}
          <div style={{ marginTop: "0.85rem", paddingTop: "0.75rem", borderTop: "1px dashed var(--line)" }}>
            <div className="row" style={{ marginBottom: showManualPicker ? "0.6rem" : 0, flexWrap: "wrap", gap: "0.5rem" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                <IconPlus size={15} color="var(--brand-primary)" />
                <span style={{ fontSize: "0.86rem", fontWeight: 800, color: "var(--ink)" }}>
                  Manual Selection (By Category · A–Z)
                </span>
                <span style={{ fontSize: "0.75rem", color: "var(--ink-muted)" }}>
                  ({rawManualCatalog.length} {isSale ? "dishes" : "items"})
                </span>
              </div>
              <button
                type="button"
                className="secondary"
                style={{ minHeight: "32px", padding: "0.2rem 0.7rem", fontSize: "0.78rem" }}
                onClick={() => setShowManualPicker((v) => !v)}
              >
                {showManualPicker ? "Hide Manual List" : "Show Manual List"}
              </button>
            </div>

            {showManualPicker && (
              <div>
                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.55rem", alignItems: "center" }}>
                  <div style={{ position: "relative", flex: "1 1 200px" }}>
                    <input
                      type="text"
                      placeholder={isSale ? "Search dish name or barcode..." : "Search ingredient name or barcode..."}
                      value={manualSearch}
                      onChange={(e) => setManualSearch(e.target.value)}
                      style={{ width: "100%", padding: "0.45rem 0.75rem", fontSize: "0.86rem" }}
                    />
                  </div>
                  {manualSearch && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ minHeight: "36px", padding: "0.2rem 0.65rem", fontSize: "0.78rem" }}
                      onClick={() => setManualSearch("")}
                    >
                      Clear
                    </button>
                  )}
                </div>

                {/* Category Filter Pills (A-Z) */}
                <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap", marginBottom: "0.65rem" }}>
                  <button
                    type="button"
                    className={manualCat === "All" ? "primary" : "secondary"}
                    style={{ minHeight: "30px", padding: "0.18rem 0.65rem", fontSize: "0.76rem", borderRadius: "999px" }}
                    onClick={() => setManualCat("All")}
                  >
                    All ({rawManualCatalog.length})
                  </button>
                  {sortedManualCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className={manualCat === cat ? "primary" : "secondary"}
                      style={{ minHeight: "30px", padding: "0.18rem 0.65rem", fontSize: "0.76rem", borderRadius: "999px" }}
                      onClick={() => setManualCat(cat)}
                    >
                      {cat} ({manualCategoryMap[cat].length})
                    </button>
                  ))}
                </div>

                {/* Categorized A-Z Items */}
                <div className="inner-scroll" style={{ maxHeight: "290px", overflowY: "auto", paddingRight: "2px", display: "grid", gap: "0.75rem" }}>
                  {filteredManualGroups.length === 0 ? (
                    <div style={{ fontSize: "0.84rem", color: "var(--ink-muted)", padding: "0.5rem 0" }}>
                      No matching {isSale ? "dishes" : "ingredients"} found.
                    </div>
                  ) : (
                    filteredManualGroups.map(([cat, list]) => (
                      <div key={cat}>
                        <div
                          style={{
                            fontSize: "0.74rem",
                            fontWeight: 800,
                            color: "#1C274C",
                            textTransform: "uppercase",
                            letterSpacing: "0.04em",
                            marginBottom: "0.35rem",
                            borderBottom: "1px solid #e2e8f0",
                            paddingBottom: "2px",
                          }}
                        >
                          {cat} ({list.length})
                        </div>
                        <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                          {list.map((item) => {
                            const inBatchQty = lineQtyByItemId[item.id];
                            const isSelected = inBatchQty !== undefined;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                disabled={isLocked}
                                onClick={() => handleManualAdd(item)}
                                style={{
                                  minHeight: "34px",
                                  padding: "0.28rem 0.65rem",
                                  fontSize: "0.8rem",
                                  textAlign: "left",
                                  background: isSelected ? "var(--brand-light)" : "#f8fafc",
                                  borderColor: isSelected ? "var(--brand-primary)" : "#cbd5e1",
                                  color: "var(--ink)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "0.4rem",
                                }}
                                title={`Click to add ${item.name}${item.barcode ? ` (${item.barcode})` : ""}`}
                              >
                                <span style={{ fontWeight: 700 }}>{item.name}</span>
                                {!isSale && (
                                  <span style={{ fontSize: "0.72rem", color: "#64748b" }}>
                                    ({formatQty(item.current_stock || 0, item.base_unit || item.unit)})
                                  </span>
                                )}
                                {isSale && item.price > 0 && (
                                  <span style={{ fontSize: "0.72rem", color: "#64748b" }}>
                                    ৳{(item.price / 100).toFixed(0)}
                                  </span>
                                )}
                                {isSelected && (
                                  <span
                                    style={{
                                      fontSize: "0.7rem",
                                      fontWeight: 800,
                                      padding: "1px 6px",
                                      borderRadius: "999px",
                                      background: "var(--brand-primary)",
                                      color: "#fff",
                                    }}
                                  >
                                    {isSale ? `×${inBatchQty}` : formatQty(inBatchQty, item.base_unit || item.unit)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          {msg.text && (
            <div
              style={{
                marginTop: "0.75rem",
                padding: "0.65rem 0.9rem",
                borderRadius: "8px",
                fontWeight: 600,
                background: msg.type === "error" ? "var(--red-light)" : "var(--blue-light)",
                color: msg.type === "error" ? "var(--red)" : "var(--blue-primary)",
              }}
            >
              {msg.text}
            </div>
          )}
        </div>

        <div className="card">
          <div className="row" style={{ marginBottom: "0.6rem", flexWrap: "wrap" }}>
            <h4 style={{ margin: 0 }}>Scanned Lines ({lines.length})</h4>
            {!isSale && totalBatchSpend > 0 && (
              <span style={{ background: "var(--emerald-light)", color: "#065f46", border: "1px solid var(--emerald-border)", padding: "3px 10px", borderRadius: "999px", fontWeight: 800, fontSize: "0.85rem" }}>
                Total Spend: ৳{(totalBatchSpend / 100).toFixed(2)}
              </span>
            )}
          </div>
          {lines.length === 0 ? (
            <p style={{ color: "var(--gray)" }}>Scan a barcode above or type a code and press Enter.</p>
          ) : (
            <div className="table-scroll">
            <table className="data-table" style={{ width: "100%" }}>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>{isSale ? "Servings" : "Quantity (Integer or Decimal)"}</th>
                  {!isSale && <th>Price Paid (৳)</th>}
                  {isSale && <th>Ingredients Used</th>}
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l, idx) => {
                  const rKey = rowKeyFor(l, idx);
                  const dispUnit = getDisplayUnit(l, idx);
                  const dispVal = qtyDrafts[rKey] !== undefined ? qtyDrafts[rKey] : String(toDisplayVal(l.quantity, dispUnit));
                  const unitChoices =
                    l.base_unit === "g" || l.base_unit === "gm"
                      ? ["g", "kg"]
                      : l.base_unit === "ml"
                      ? ["ml", "L"]
                      : ["pcs"];
                  return (
                  <tr key={idx}>
                    <td>
                      <b>{isSale ? l.name : formatBazarName(l.name, l.base_unit)}</b>
                      <div style={{ fontSize: "0.78rem", color: "var(--gray)" }}>
                        <code>{l.barcode}</code>
                        {isSale && l.recipe_version && ` · Recipe v${l.recipe_version}`}
                      </div>
                    </td>
                    <td>
                      <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
                        <button
                          disabled={isLocked}
                          style={{ minHeight: "40px", minWidth: "40px", fontSize: "1.1rem" }}
                          onClick={() => adjustLine(idx, -1)}
                        >
                          −
                        </button>
                        <input
                          type="number"
                          step="any"
                          inputMode="decimal"
                          min="0"
                          disabled={isLocked}
                          style={{ width: "96px", padding: "0.45rem", textAlign: "center", fontWeight: 700 }}
                          value={dispVal}
                          onChange={(e) => setQtyDrafts((prev) => ({ ...prev, [rKey]: e.target.value }))}
                          onBlur={(e) => commitManualQty(idx, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            }
                          }}
                        />
                        {!isSale && unitChoices.length > 1 && (
                          <select
                            disabled={isLocked}
                            value={dispUnit}
                            style={{ minHeight: "40px", padding: "0.35rem 0.5rem", fontWeight: 700, fontSize: "0.85rem" }}
                            onChange={(e) => {
                              const newU = e.target.value;
                              const pendingVal = qtyDraftsRef.current[rKey];
                              qtyUnitsRef.current = { ...qtyUnitsRef.current, [rKey]: newU };
                              setQtyUnits((prev) => ({ ...prev, [rKey]: newU }));
                              if (pendingVal !== undefined && pendingVal !== "") {
                                commitManualQty(idx, pendingVal, newU);
                              } else {
                                setQtyDrafts((prev) => { const c = { ...prev }; delete c[rKey]; return c; });
                              }
                            }}
                          >
                            {unitChoices.map((u) => <option key={u} value={u}>{u}</option>)}
                          </select>
                        )}
                        <button
                          disabled={isLocked}
                          style={{ minHeight: "40px", minWidth: "40px", fontSize: "1.1rem" }}
                          onClick={() => adjustLine(idx, 1)}
                        >
                          +
                        </button>
                        {!isSale && (
                          <small style={{ color: "var(--gray)" }}>= {formatQty(l.quantity, l.base_unit)}</small>
                        )}
                      </div>
                    </td>
                    {!isSale && (
                      <td>
                        <div style={{ display: "flex", flexDirection: "column", gap: "2px" }}>
                          <input
                            type="number"
                            step="1"
                            min="0"
                            disabled={isLocked}
                            placeholder="0"
                            style={{ width: "105px", padding: "0.45rem 0.55rem", fontWeight: 700 }}
                            value={l.total_cost ? (l.total_cost / 100).toString() : ""}
                            onChange={(e) => setLineCost(idx, e.target.value)}
                          />
                          {l.total_cost > 0 && l.quantity > 0 && (
                            <small style={{ color: "#0369a1", fontWeight: 600, fontSize: "0.72rem" }}>
                              ৳{((l.total_cost / 100) / l.quantity * (l.base_unit === "pcs" ? 1 : 100)).toFixed(2)} / {l.base_unit === "pcs" ? "pc" : `100${l.base_unit}`}
                            </small>
                          )}
                        </div>
                      </td>
                    )}
                    {isSale && (
                      <td>
                        {(l.ingredients_used || []).map((iu) => (
                          <div key={iu.bazar_item_id} style={{ fontSize: "0.82rem" }}>
                            {iu.name}: <b>{formatQty(iu.total_used, iu.base_unit)}</b>{" "}
                            <span style={{ color: iu.current_stock - iu.total_used < 0 ? "var(--red)" : "var(--gray)" }}>
                              (stock: {formatQty(iu.current_stock, iu.base_unit)})
                            </span>
                          </div>
                        ))}
                      </td>
                    )}
                    <td>
                      <button
                        className="warn"
                        disabled={isLocked}
                        style={{ minHeight: "40px" }}
                        onClick={() => removeLine(idx)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          )}

          {isSale && warnings.length > 0 && (
            <div style={{ marginTop: "1rem", padding: "0.85rem", borderRadius: "8px", background: "var(--red-light)", color: "#991b1b" }}>
              <b style={{ display: "inline-flex", alignItems: "center", gap: "0.35rem" }}>
                <IconAlert size={15} color="#991b1b" /> Insufficient Stock:
              </b>
              <ul style={{ margin: "0.4rem 0" }}>
                {warnings.map((w) => (
                  <li key={w.bazar_item_id}>
                    {w.name}: needed {formatQty(w.needed, w.base_unit)}, available {formatQty(w.available, w.base_unit)}
                  </li>
                ))}
              </ul>
              {isManager && !isLocked && (
                <label style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 700, marginTop: "0.5rem" }}>
                  <input
                    type="checkbox"
                    checked={allowNegative}
                    onChange={(e) => setAllowNegative(e.target.checked)}
                  />
                  Approve with negative stock
                </label>
              )}
            </div>
          )}

          <div style={{ marginTop: "1.2rem", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
            <span style={{ color: "var(--gray)", fontSize: "0.85rem", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
              {isApproved && !editApprovedMode ? (
                <>
                  <IconLock size={14} color="var(--brand-primary)" />
                  <span>Approved by {activeBatch.approved_by || "Manager"} · Owner password required to edit</span>
                </>
              ) : editApprovedMode ? (
                <span style={{ color: "#b45309", fontWeight: 700 }}>
                  Editing Approved Batch #{activeBatch.id} — Owner password required to save
                </span>
              ) : isManager ? (
                "Ready for Manager/Owner approval"
              ) : (
                "Draft saved · Only Manager/Owner can approve"
              )}
            </span>
            <div style={{ display: "flex", gap: "0.6rem", alignItems: "center" }}>
              {isApproved && !editApprovedMode && (
                <button
                  className="secondary"
                  style={{ minHeight: "42px", padding: "0 1.25rem", display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
                  onClick={() => {
                    setEditApprovedMode(true);
                    setMsg({ text: "Edit mode unlocked locally. Make changes and click Save Approved Changes with Owner Password.", type: "info" });
                    refocusScan();
                  }}
                >
                  <IconLock size={14} />
                  <span>Edit Approved Batch</span>
                </button>
              )}
              {editApprovedMode && (
                <>
                  <button
                    style={{ minHeight: "42px", padding: "0 1.1rem" }}
                    onClick={() => openBatch(activeBatch.id)}
                  >
                    Cancel Edit
                  </button>
                  <button
                    className="primary"
                    disabled={lines.length === 0}
                    style={{ minHeight: "42px", padding: "0 1.4rem", display: "inline-flex", alignItems: "center", gap: "0.45rem" }}
                    onClick={() => setShowOwnerAuth(true)}
                  >
                    <IconLock size={14} />
                    <span>Save Approved Changes</span>
                  </button>
                </>
              )}
              {!isApproved && (
                <button
                  className="primary"
                  disabled={!isManager || lines.length === 0}
                  style={{ minHeight: "48px", padding: "0 2rem", fontSize: "1.05rem", opacity: !isManager || lines.length === 0 ? 0.5 : 1 }}
                  onClick={approveBatch}
                >
                  APPROVE
                </button>
              )}
            </div>
          </div>

          {showOwnerAuth && (
            <OwnerPasswordModal
              title="Authorize Approved Batch Edit"
              description={`Enter the Owner password to save edits to approved ${batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale"} Batch #${activeBatch?.id}. Stock ledger entries will be reconciled automatically.`}
              onClose={() => setShowOwnerAuth(false)}
              onConfirm={saveApprovedChanges}
            />
          )}

          {showDeleteBatchAuth && activeBatch && (
            <OwnerPasswordModal
              title={`Delete Approved Batch #${activeBatch.id}`}
              description={`This will permanently delete approved ${batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale"} Batch #${activeBatch.id} and recalculate stock balances. Owner password required.`}
              onClose={() => setShowDeleteBatchAuth(false)}
              onConfirm={async (ownerPassword) => {
                await api(`/batches/${activeBatch.id}/delete`, token, { owner_password: ownerPassword });
                const deletedId = activeBatch.id;
                setShowDeleteBatchAuth(false);
                setActiveBatch(null);
                setLines([]);
                setEditApprovedMode(false);
                setMsg({ text: `Approved Batch #${deletedId} deleted with Owner authorization.`, type: "info" });
                loadData();
                onChanged?.();
              }}
            />
          )}

          {showClearAuth && (
            <OwnerPasswordModal
              title={`Clear All ${batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale"}`}
              description={`This will permanently delete all ${batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale"} batches and recalculate current stock balances. Only possible with the Owner password.`}
              onClose={() => setShowClearAuth(false)}
              onConfirm={async (ownerPassword) => {
                await api("/inventory/clear", token, { scope: batchType, owner_password: ownerPassword });
                setShowClearAuth(false);
                setActiveBatch(null);
                setLines([]);
                setEditApprovedMode(false);
                setMsg({
                  text: `All ${batchType === "central" ? "Opening Stock" : batchType === "bazar" ? "Daily Bazar" : "Daily Sale"} records cleared with Owner authorization.`,
                  type: "info",
                });
                loadData();
                onChanged?.();
              }}
            />
          )}
        </div>
      </div>

      <div className="card">
        <h4 style={{ marginTop: 0 }}>Batches History</h4>
        {batches.length === 0 ? (
          <p style={{ color: "var(--gray)", fontSize: "0.85rem" }}>No batches yet.</p>
        ) : (
          <div className="inner-scroll" style={{ display: "grid", gap: "0.5rem", maxHeight: "520px", overflowY: "auto" }}>
            {batches.map((b) => (
              <button
                key={b.id}
                onClick={() => openBatch(b.id)}
                style={{
                  textAlign: "left",
                  padding: "0.65rem",
                  background: activeBatch?.id === b.id ? "var(--blue-light)" : "#fff",
                  borderColor: activeBatch?.id === b.id ? "var(--blue-primary)" : "var(--line)",
                }}
              >
                <div className="row">
                  <b>#{b.id} · {b.batch_date}</b>
                  <span
                    style={{
                      fontSize: "0.72rem",
                      fontWeight: 700,
                      padding: "2px 6px",
                      borderRadius: "4px",
                      background: b.status === "approved" ? "var(--green-light)" : "var(--amber-light)",
                      color: b.status === "approved" ? "#065f46" : "#92400e",
                    }}
                  >
                    {b.status.toUpperCase()}
                  </span>
                </div>
                <div style={{ fontSize: "0.78rem", color: "var(--gray)", marginTop: "3px" }}>
                  {b.line_count} items · by {b.created_by}
                  {b.approved_by ? ` · Verified: ${b.approved_by}` : ""}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RecipesView({ token, api, userRole }) {
  const isManager = userRole === "owner" || userRole === "manager";
  const [recipes, setRecipes] = useState([]);
  const [bazarItems, setBazarItems] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [draftLines, setDraftLines] = useState([]);
  const [newMenu, setNewMenu] = useState({ name: "", barcode: "", price: "" });
  const [showAddMenuModal, setShowAddMenuModal] = useState(false);
  const [wizardStep, setWizardStep] = useState(1); // 1 = Menu Info, 2 = Recipe Ingredients
  const [createdMenuItem, setCreatedMenuItem] = useState(null);
  const [showQuickBazarModal, setShowQuickBazarModal] = useState(false);
  const [quickBazar, setQuickBazar] = useState({ name: "", unit: "g", pack_size: "100", min_stock: "100" });
  const [recipeAuthAction, setRecipeAuthAction] = useState(null); // "draft" | "approve" | null
  const [msg, setMsg] = useState("");

  const load = async () => {
    try {
      const [recs, inv] = await Promise.all([api("/recipes", token), api("/inventory", token)]);
      setRecipes(recs);
      setBazarItems(inv);
      if (!selectedId && recs.length > 0) selectItem(recs[0].item_id);
    } catch (e) {
      setMsg(e.message);
    }
  };

  useEffect(() => { load(); }, [token]);

  const selectItem = async (itemId) => {
    setSelectedId(itemId);
    try {
      const d = await api(`/recipes/${itemId}`, token);
      setDetail(d);
      const source = d.draft_recipe || d.approved_recipe;
      setDraftLines(
        source
          ? source.ingredients.map((i) => ({
              bazar_item_id: i.bazar_item_id,
              amount: i.input_amount ?? i.qty_base,
              unit: i.input_unit || i.base_unit,
            }))
          : []
      );
    } catch (e) {
      setMsg(e.message);
    }
  };

  const startAddMenuWizard = () => {
    setNewMenu({ name: "", barcode: "", price: "" });
    setCreatedMenuItem(null);
    setDraftLines([]);
    setWizardStep(1);
    setShowAddMenuModal(true);
  };

  const submitMenuInfoStep = async () => {
    if (!newMenu.name.trim()) return alert("Menu item name is required");
    try {
      const pricePaisa = newMenu.price ? Math.round(parseFloat(newMenu.price) * 100) : null;
      const created = await api("/items", token, {
        name: newMenu.name.trim(),
        barcode: newMenu.barcode.trim() || null,
        price: pricePaisa,
      });
      setCreatedMenuItem(created);
      setWizardStep(2); // Immediately advance to ingredients step
      if (bazarItems.length > 0) {
        setDraftLines([{ bazar_item_id: bazarItems[0].id, amount: 1, unit: bazarItems[0].base_unit }]);
      } else {
        setDraftLines([]);
      }
    } catch (e) {
      alert("Error adding menu item: " + e.message);
    }
  };

  const handleCreateQuickBazar = async () => {
    if (!quickBazar.name.trim()) return alert("Ingredient name is required");
    try {
      const created = await api("/inventory", token, {
        name: quickBazar.name.trim(),
        unit: quickBazar.unit,
        pack_size: parseFloat(quickBazar.pack_size || "100"),
        pack_unit: quickBazar.unit === "g" ? `${quickBazar.pack_size || 100}gm` : quickBazar.unit === "ml" ? `${quickBazar.pack_size || 100}ml` : `${quickBazar.pack_size} ${quickBazar.unit}`,
        min_stock: parseInt(quickBazar.min_stock || "100", 10),
      });
      // Refresh bazar items
      const updatedInv = await api("/inventory", token);
      setBazarItems(updatedInv);
      // Auto-add this newly created ingredient to draftLines
      setDraftLines((prev) => [
        ...prev,
        {
          bazar_item_id: created.id,
          amount: quickBazar.unit === "pcs" ? 1 : 100,
          unit: quickBazar.unit,
        },
      ]);
      setQuickBazar({ name: "", unit: "g", pack_size: "1000", min_stock: "0" });
      setShowQuickBazarModal(false);
      alert(`Ingredient "${created.name}" created (Barcode: ${created.barcode}) and added to recipe!`);
    } catch (e) {
      alert("Error creating ingredient: " + e.message);
    }
  };

  const finishMenuWizard = async (autoApprove = true) => {
    if (!createdMenuItem) return;
    if (draftLines.length === 0) {
      if (!confirm("No ingredients added yet. Save empty recipe draft?")) return;
    }
    try {
      if (draftLines.length > 0) {
        await api(`/recipes/${createdMenuItem.id}/draft`, token, {
          ingredients: draftLines.map((l) => ({
            bazar_item_id: parseInt(l.bazar_item_id, 10),
            amount: parseFloat(l.amount),
            unit: l.unit,
          })),
        });
        if (autoApprove && isManager) {
          await api(`/recipes/${createdMenuItem.id}/approve`, token, {});
        }
      }
      setShowAddMenuModal(false);
      setMsg(`Menu item "${createdMenuItem.name}" and recipe ${autoApprove ? "approved" : "saved as draft"}!`);
      await load();
      selectItem(createdMenuItem.id);
    } catch (e) {
      alert("Error saving recipe: " + e.message);
    }
  };

  const addLine = () => {
    if (bazarItems.length === 0) {
      setShowQuickBazarModal(true);
      return;
    }
    const first = bazarItems[0];
    setDraftLines([...draftLines, { bazar_item_id: first.id, amount: 1, unit: first.base_unit }]);
  };

  const executeSaveDraft = async (ownerPassword = null) => {
    if (!selectedId) return;
    await api(`/recipes/${selectedId}/draft`, token, {
      ingredients: draftLines.map((l) => ({
        bazar_item_id: parseInt(l.bazar_item_id, 10),
        amount: parseFloat(l.amount),
        unit: l.unit,
      })),
      ...(ownerPassword ? { owner_password: ownerPassword } : {}),
    });
    setRecipeAuthAction(null);
    setMsg("Draft recipe saved! (Old approved version stays active until approved)");
    await load();
    selectItem(selectedId);
  };

  const saveDraft = async () => {
    if (!selectedId) return;
    if (detail?.approved_recipe) {
      setRecipeAuthAction("draft");
      return;
    }
    try {
      await executeSaveDraft();
    } catch (e) {
      setMsg(e.message);
    }
  };

  const executeApproveRecipe = async (ownerPassword = null) => {
    if (!selectedId) return;
    await api(`/recipes/${selectedId}/approve`, token, ownerPassword ? { owner_password: ownerPassword } : {});
    setRecipeAuthAction(null);
    setMsg("Recipe approved and active on Menu & Daily Sale!");
    await load();
    selectItem(selectedId);
  };

  const approveRecipe = async () => {
    if (!selectedId) return;
    if (detail?.approved_recipe) {
      setRecipeAuthAction("approve");
      return;
    }
    try {
      await executeApproveRecipe();
    } catch (e) {
      setMsg(e.message);
    }
  };

  const allowedUnitsFor = (bazarId) => {
    const b = bazarItems.find((x) => x.id === parseInt(bazarId, 10));
    if (!b) return ["g", "kg", "ml", "L", "pcs"];
    if (b.base_unit === "g") return ["g", "kg"];
    if (b.base_unit === "ml") return ["ml", "L"];
    return ["pcs"];
  };

  const downloadRecipeBook = () => {
    const esc = (s) =>
      String(s ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    const grouped = {};
    for (const r of recipes) {
      const cat = r.category || "General";
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(r);
    }

    const today = todayISO();
    const sectionsHtml = Object.entries(grouped)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cat, list]) => {
        const cards = list
          .map((r) => {
            const activeRec = r.approved_recipe || r.draft_recipe;
            const ings = activeRec?.ingredients || [];
            const priceLabel = r.price && r.price > 0 ? `Tk ${(r.price / 100).toFixed(2)}` : "Price Not Set";
            const costLabel = r.recipe_cost > 0 ? `COGS: Tk ${(r.recipe_cost / 100).toFixed(2)}` : "";
            const marginLabel = r.margin_pct != null ? ` · Margin: ${r.margin_pct}%` : "";
            const statusLabel = r.approved_recipe
              ? `Approved (v${r.approved_recipe.version})`
              : r.draft_recipe
              ? `Draft (v${r.draft_recipe.version})`
              : "No Recipe";

            const rows = ings.length
              ? ings
                  .map(
                    (i) =>
                      `<tr><td>${esc(i.bazar_item_name)}</td><td class="qty">${esc(
                        formatQty(i.qty_base, i.base_unit)
                      )}</td></tr>`
                  )
                  .join("")
              : `<tr><td colspan="2" class="empty">No ingredients assigned yet</td></tr>`;

            return `
              <div class="recipe-card">
                <div class="recipe-head">
                  <div>
                    <h3>${esc(r.name)}</h3>
                    <div class="meta">Code: <code>${esc(r.barcode || "-")}</code> · ${esc(statusLabel)}${costLabel ? ` · ${esc(costLabel)}${esc(marginLabel)}` : ""}</div>
                  </div>
                  <div class="price">${esc(priceLabel)}</div>
                </div>
                <table>
                  <thead><tr><th>Ingredient</th><th class="qty">Quantity</th></tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>`;
          })
          .join("");

        return `
          <section class="category-section">
            <h2>${esc(cat)} <span>(${list.length} items)</span></h2>
            <div class="recipe-grid">${cards}</div>
          </section>`;
      })
      .join("");

    const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Crown Coffee Official Recipe Book (${today})</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; background: #f8fafc; margin: 0; padding: 24px; }
  .book { max-width: 1080px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 32px; box-shadow: 0 10px 30px rgba(15,23,42,0.08); }
  .cover { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #1C274C; padding-bottom: 16px; margin-bottom: 24px; flex-wrap: wrap; gap: 12px; }
  .cover h1 { margin: 0; font-size: 26px; color: #1C274C; letter-spacing: -0.02em; }
  .cover p { margin: 4px 0 0; color: #64748b; font-size: 13px; }
  .print-btn { background: #1C274C; color: #fff; border: none; border-radius: 8px; padding: 10px 18px; font-weight: 700; cursor: pointer; font-size: 14px; }
  .category-section { margin-bottom: 28px; }
  .category-section h2 { margin: 0 0 12px; font-size: 17px; color: #fff; background: #1C274C; padding: 8px 14px; border-radius: 8px; break-after: avoid; page-break-after: avoid; }
  .category-section h2 span { font-weight: 500; opacity: 0.8; font-size: 13px; }
  .recipe-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; }
  .recipe-card { border: 1.5px solid #e2e8f0; border-radius: 10px; padding: 14px; background: #fff; break-inside: avoid; page-break-inside: avoid; }
  .recipe-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; margin-bottom: 10px; }
  .recipe-head h3 { margin: 0; font-size: 15px; color: #0f172a; }
  .meta { font-size: 11px; color: #64748b; margin-top: 2px; }
  .price { font-size: 13px; font-weight: 800; color: #4338ca; background: #eef2ff; padding: 3px 8px; border-radius: 6px; white-space: nowrap; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
  th, td { padding: 5px 6px; border-bottom: 1px solid #f1f5f9; text-align: left; }
  th { font-size: 11px; text-transform: uppercase; color: #64748b; background: #f8fafc; }
  .qty { text-align: right; font-weight: 700; color: #0369a1; white-space: nowrap; }
  .empty { color: #94a3b8; font-style: italic; text-align: center; }
  @media (max-width: 720px) { .recipe-grid { grid-template-columns: 1fr; } body { padding: 10px; } .book { padding: 16px; } }
  @media print {
    body { background: #fff; padding: 0; }
    .book { box-shadow: none; padding: 0; max-width: 100%; }
    .no-print { display: none !important; }
    .recipe-grid { display: flex; flex-wrap: wrap; gap: 10px; }
    .recipe-card { width: calc(50% - 5px); }
    .category-section h2 { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  }
</style>
</head>
<body>
  <div class="book">
    <div class="cover">
      <div>
        <h1>Crown Coffee — Official Recipe Book</h1>
        <p>Total Recipes: ${recipes.length} · Generated: ${today}</p>
      </div>
      <button class="print-btn no-print" onclick="window.print()">Print / Save as PDF</button>
    </div>
    ${sectionsHtml}
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Crown_Coffee_Recipe_Book_${today}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setMsg(`Downloaded Crown Coffee Recipe Book (${recipes.length} items)! Open the file to view or Save as PDF.`);
  };

  return (
    <div>
      <div className="row" style={{ marginBottom: "0.85rem", flexWrap: "wrap", gap: "0.6rem" }}>
        <span style={{ fontSize: "0.86rem", color: "var(--ink-muted)" }}>
          All standardized kitchen & bar recipes ({recipes.length} items)
        </span>
        <button
          className="secondary"
          onClick={downloadRecipeBook}
          style={{ display: "inline-flex", alignItems: "center", gap: "0.45rem", minHeight: "38px" }}
        >
          <IconDownload size={15} />
          <span>Download Recipe Book</span>
        </button>
      </div>
    <div className="split-left">
      <div className="card">
        <div className="row" style={{ marginBottom: "0.75rem" }}>
          <h4 style={{ margin: 0 }}>Menu Items ({recipes.length})</h4>
          {isManager && (
            <button className="primary" style={{ minHeight: "36px", padding: "0.2rem 0.8rem", fontSize: "0.85rem" }} onClick={startAddMenuWizard}>
              + Add Menu Item
            </button>
          )}
        </div>
        <div className="inner-scroll" style={{ display: "grid", gap: "0.4rem", maxHeight: "560px", overflowY: "auto" }}>
          {recipes.map((r) => (
            <button
              key={r.item_id}
              onClick={() => selectItem(r.item_id)}
              style={{
                textAlign: "left",
                background: selectedId === r.item_id ? "var(--blue-light)" : "#fff",
                borderColor: selectedId === r.item_id ? "var(--blue-primary)" : "var(--line)",
              }}
            >
              <div className="row">
                <b>{r.name}</b>
                <span
                  style={{
                    fontSize: "0.7rem",
                    fontWeight: 700,
                    padding: "2px 6px",
                    borderRadius: "4px",
                    background: r.recipe_status === "approved" ? "var(--green-light)" : r.recipe_status === "draft" ? "var(--amber-light)" : "#e2e8f0",
                    color: r.recipe_status === "approved" ? "#065f46" : r.recipe_status === "draft" ? "#92400e" : "#475569",
                  }}
                >
                  {r.recipe_status.toUpperCase()}
                </span>
              </div>
              <small style={{ color: "var(--gray)" }}>{r.barcode} · {tk(r.price)}</small>
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        {msg && <p style={{ background: "var(--blue-light)", color: "var(--blue-primary)", padding: "0.6rem", borderRadius: "6px", fontWeight: 600 }}>{msg}</p>}
        {detail ? (
          <>
            <div className="row" style={{ marginBottom: "0.75rem", flexWrap: "wrap" }}>
              <div>
                <h3 style={{ margin: 0 }}>{detail.name}</h3>
                <small style={{ color: "var(--gray)" }}>
                  Barcode: <code>{detail.barcode}</code> · Price: {tk(detail.price)}
                </small>
              </div>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <button className="secondary" onClick={() => setShowQuickBazarModal(true)}>+ New Bazar Item</button>
                <button className="secondary" onClick={addLine}>+ Add Ingredient Line</button>
              </div>
            </div>

            {detail.approved_recipe && (
              <div style={{ background: "var(--green-light)", padding: "0.6rem 0.85rem", borderRadius: "8px", marginBottom: "0.75rem", fontSize: "0.85rem" }}>
                <b>Active Approved Recipe (v{detail.approved_recipe.version}):</b>{" "}
                {detail.approved_recipe.ingredients.map((i) => `${i.bazar_item_name}: ${formatQty(i.qty_base, i.base_unit)}`).join(", ")}
              </div>
            )}

            {detail.draft_recipe && (
              <div style={{ background: "var(--amber-light)", padding: "0.6rem 0.85rem", borderRadius: "8px", marginBottom: "0.75rem", fontSize: "0.85rem" }}>
                <b>Pending Draft (v{detail.draft_recipe.version})</b> — not yet approved.
              </div>
            )}

            <div className="table-scroll">
            <table className="data-table" style={{ width: "100%" }}>
              <thead>
                <tr><th>Bazar Item</th><th>Amount</th><th>Unit</th><th>Remove</th></tr>
              </thead>
              <tbody>
                {draftLines.map((ln, idx) => {
                  const units = allowedUnitsFor(ln.bazar_item_id);
                  return (
                    <tr key={idx}>
                      <td>
                        <select
                          style={{ width: "100%" }}
                          value={ln.bazar_item_id}
                          onChange={(e) => {
                            const newId = parseInt(e.target.value, 10);
                            const newB = bazarItems.find((x) => x.id === newId);
                            const next = [...draftLines];
                            next[idx] = { ...ln, bazar_item_id: newId, unit: newB?.base_unit || "g" };
                            setDraftLines(next);
                          }}
                        >
                          {bazarItems.map((b) => (
                            <option key={b.id} value={b.id}>{formatBazarName(b.name, b.base_unit)} ({b.base_unit})</option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="number"
                          step="any"
                          style={{ width: "110px" }}
                          value={ln.amount}
                          onChange={(e) => {
                            const next = [...draftLines];
                            next[idx] = { ...ln, amount: e.target.value };
                            setDraftLines(next);
                          }}
                        />
                      </td>
                      <td>
                        <select
                          value={units.includes(ln.unit) ? ln.unit : units[0]}
                          onChange={(e) => {
                            const next = [...draftLines];
                            next[idx] = { ...ln, unit: e.target.value };
                            setDraftLines(next);
                          }}
                        >
                          {units.map((u) => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </td>
                      <td>
                        <button className="warn" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: "28px", padding: "0 8px" }} onClick={() => setDraftLines(draftLines.filter((_, i) => i !== idx))}><IconClose size={13} /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>

            <div className="row" style={{ marginTop: "1rem" }}>
              <button className="secondary" onClick={saveDraft}>Save Draft</button>
              {isManager && detail.draft_recipe && (
                <button className="primary" onClick={approveRecipe}>Approve Recipe (v{detail.draft_recipe.version})</button>
              )}
            </div>
          </>
        ) : (
          <p style={{ color: "var(--gray)" }}>Select a menu item or click "+ Add Menu Item" to start.</p>
        )}
      </div>

      {/* MODAL: Wizard to Add Menu Item + Immediately Add Recipe Ingredients */}
      {showAddMenuModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 100, padding: "1rem" }}>
          <div className="card modal-scroll" style={{ maxWidth: 560, width: "100%", maxHeight: "90vh", overflowY: "auto", background: "#fff" }}>
            <div className="row" style={{ borderBottom: "1px solid var(--line)", paddingBottom: "0.5rem", marginBottom: "1rem" }}>
              <h3 style={{ margin: 0, color: "var(--blue-primary)" }}>
                {wizardStep === 1 ? "Step 1: Add Menu Item" : `Step 2: Recipe for ${createdMenuItem?.name}`}
              </h3>
              <button onClick={() => setShowAddMenuModal(false)} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: "28px", padding: "0 8px" }}><IconClose size={14} /></button>
            </div>

            {wizardStep === 1 ? (
              <div style={{ display: "grid", gap: "0.8rem" }}>
                <div>
                  <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>Item Name *</label>
                  <input
                    placeholder="e.g. Hazelnut Latte, Beef Burger"
                    style={{ width: "100%" }}
                    value={newMenu.name}
                    onChange={(e) => setNewMenu({ ...newMenu, name: e.target.value })}
                    autoFocus
                  />
                </div>
                <div>
                  <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>Barcode (Optional - auto-generated if blank)</label>
                  <input
                    placeholder="e.g. MENU-HAZELNUT-LATTE (leave blank to auto-create)"
                    style={{ width: "100%" }}
                    value={newMenu.barcode}
                    onChange={(e) => setNewMenu({ ...newMenu, barcode: e.target.value })}
                  />
                </div>
                <div>
                  <label style={{ fontSize: "0.85rem", fontWeight: 600 }}>Selling Price ৳ (Optional)</label>
                  <input
                    type="number"
                    placeholder="e.g. 250"
                    style={{ width: "100%" }}
                    value={newMenu.price}
                    onChange={(e) => setNewMenu({ ...newMenu, price: e.target.value })}
                  />
                </div>
                <div className="row" style={{ marginTop: "1rem" }}>
                  <button onClick={() => setShowAddMenuModal(false)}>Cancel</button>
                  <button className="primary" onClick={submitMenuInfoStep}>Next: Add Recipe Ingredients →</button>
                </div>
              </div>
            ) : (
              <div style={{ display: "grid", gap: "0.8rem" }}>
                <p style={{ margin: 0, fontSize: "0.88rem", color: "var(--gray)" }}>
                  Specify the ingredients required for 1 serving of <b>{createdMenuItem?.name}</b>. Missing ingredients can be created right now!
                </p>

                <div className="row">
                  <b>Recipe Ingredients ({draftLines.length})</b>
                  <div style={{ display: "flex", gap: "0.4rem" }}>
                    <button className="secondary" style={{ padding: "0.2rem 0.6rem", fontSize: "0.8rem" }} onClick={() => setShowQuickBazarModal(true)}>
                      + New Bazar Item
                    </button>
                    <button className="secondary" style={{ padding: "0.2rem 0.6rem", fontSize: "0.8rem" }} onClick={addLine}>
                      + Line
                    </button>
                  </div>
                </div>

                <div className="inner-scroll" style={{ maxHeight: "250px", overflowY: "auto", border: "1px solid var(--line)", borderRadius: "8px", padding: "0.5rem" }}>
                  {draftLines.length === 0 ? (
                    <div style={{ textAlign: "center", padding: "1rem", color: "var(--gray)" }}>
                      No ingredients yet. Click <b>"+ New Bazar Item"</b> or <b>"+ Line"</b> to add ingredients.
                    </div>
                  ) : (
                    draftLines.map((ln, idx) => {
                      const units = allowedUnitsFor(ln.bazar_item_id);
                      return (
                        <div key={idx} className="row" style={{ marginBottom: "0.5rem", gap: "0.4rem" }}>
                          <select
                            style={{ flex: 2 }}
                            value={ln.bazar_item_id}
                            onChange={(e) => {
                              const newId = parseInt(e.target.value, 10);
                              const newB = bazarItems.find((x) => x.id === newId);
                              const next = [...draftLines];
                              next[idx] = { ...ln, bazar_item_id: newId, unit: newB?.base_unit || "g" };
                              setDraftLines(next);
                            }}
                          >
                            {bazarItems.map((b) => (
                              <option key={b.id} value={b.id}>{formatBazarName(b.name, b.base_unit)} ({b.base_unit})</option>
                            ))}
                          </select>
                          <input
                            type="number"
                            step="any"
                            style={{ width: "80px" }}
                            value={ln.amount}
                            onChange={(e) => {
                              const next = [...draftLines];
                              next[idx] = { ...ln, amount: e.target.value };
                              setDraftLines(next);
                            }}
                          />
                          <select
                            style={{ width: "70px" }}
                            value={units.includes(ln.unit) ? ln.unit : units[0]}
                            onChange={(e) => {
                              const next = [...draftLines];
                              next[idx] = { ...ln, unit: e.target.value };
                              setDraftLines(next);
                            }}
                          >
                            {units.map((u) => <option key={u} value={u}>{u}</option>)}
                          </select>
                          <button className="warn" style={{ minHeight: "34px", padding: "0.2rem 0.5rem", display: "inline-flex", alignItems: "center", justifyContent: "center" }} onClick={() => setDraftLines(draftLines.filter((_, i) => i !== idx))}>
                            <IconClose size={13} />
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="row" style={{ marginTop: "1rem" }}>
                  <button className="secondary" onClick={() => finishMenuWizard(false)}>Save as Draft</button>
                  <button className="primary" onClick={() => finishMenuWizard(true)}>Save & Approve Recipe</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* QUICK BAZAR MODAL: Add ingredient right inside recipe workflow */}
      {showQuickBazarModal && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 110, padding: "1rem" }}>
          <div className="card" style={{ maxWidth: 460, width: "100%", background: "#fff" }}>
            <div className="row" style={{ borderBottom: "1px solid var(--line)", paddingBottom: "0.5rem", marginBottom: "0.8rem" }}>
              <h3 style={{ margin: 0, color: "var(--blue-primary)" }}>+ Add New Bazar Item (Ingredient)</h3>
              <button onClick={() => setShowQuickBazarModal(false)} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: "28px", padding: "0 8px" }}><IconClose size={14} /></button>
            </div>
            <p style={{ margin: "0 0 0.8rem", fontSize: "0.82rem", color: "var(--gray)" }}>
              Create a new raw ingredient and auto-generate its Code128 barcode.
            </p>
            <div style={{ display: "grid", gap: "0.6rem" }}>
              <div>
                <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Ingredient Name *</label>
                <input
                  placeholder="e.g. Vanilla Syrup, Beef Patty, Fresh Butter 100gm"
                  style={{ width: "100%" }}
                  value={quickBazar.name}
                  onChange={(e) => setQuickBazar({ ...quickBazar, name: e.target.value })}
                  autoFocus
                />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
                <div>
                  <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Base Unit</label>
                  <select style={{ width: "100%" }} value={quickBazar.unit} onChange={(e) => setQuickBazar({ ...quickBazar, unit: e.target.value })}>
                    <option value="g">g (grams)</option>
                    <option value="ml">ml (milliliters)</option>
                    <option value="pcs">pcs (pieces)</option>
                  </select>
                </div>
                <div>
                  <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Pack Size</label>
                  <input
                    type="number"
                    placeholder="100"
                    style={{ width: "100%" }}
                    value={quickBazar.pack_size}
                    onChange={(e) => setQuickBazar({ ...quickBazar, pack_size: e.target.value })}
                  />
                </div>
              </div>
              <div>
                <label style={{ fontSize: "0.82rem", fontWeight: 600 }}>Par Level / Min Stock ({quickBazar.unit})</label>
                <input
                  type="number"
                  placeholder="100"
                  style={{ width: "100%" }}
                  value={quickBazar.min_stock}
                  onChange={(e) => setQuickBazar({ ...quickBazar, min_stock: e.target.value })}
                />
              </div>
              <div className="row" style={{ marginTop: "0.8rem" }}>
                <button onClick={() => setShowQuickBazarModal(false)}>Cancel</button>
                <button className="primary" onClick={handleCreateQuickBazar}>Add Ingredient & Generate Barcode</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {recipeAuthAction && (
        <OwnerPasswordModal
          title={recipeAuthAction === "approve" ? "Authorize Approved Recipe Update" : "Authorize Edit to Approved Recipe"}
          description={`"${detail?.name}" already has an approved recipe. Enter the Owner password to ${recipeAuthAction === "approve" ? "approve the new recipe version" : "save changes to this approved recipe"}.`}
          onClose={() => setRecipeAuthAction(null)}
          onConfirm={(pwd) => (recipeAuthAction === "approve" ? executeApproveRecipe(pwd) : executeSaveDraft(pwd))}
        />
      )}
    </div>
    </div>
  );
}

function MenuApprovedView({ token, api, userRole }) {
  const [items, setItems] = useState([]);
  const [selectedBarcode, setSelectedBarcode] = useState(null);
  const [editingItemId, setEditingItemId] = useState(null);
  const [editName, setEditName] = useState("");
  const [editPrice, setEditPrice] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editStation, setEditStation] = useState("kitchen");
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [pendingMenuSave, setPendingMenuSave] = useState(null);
  const [pendingMenuDelete, setPendingMenuDelete] = useState(null);

  const loadItems = () => {
    api("/items", token).then(setItems).catch(() => {});
  };

  useEffect(() => {
    loadItems();
  }, [token]);

  const handleStartEdit = (m, e) => {
    e.stopPropagation();
    setEditingItemId(m.id);
    setEditName(m.name || "");
    setEditPrice(m.price ? (m.price / 100).toString() : "");
    setEditCategory(m.category || "General");
    setEditStation(m.station || "kitchen");
  };

  const commitMenuUpdate = async (payload, ownerPassword = null) => {
    setSaving(true);
    try {
      await api(
        `/items/${payload.item_id}`,
        token,
        {
          name: payload.name,
          price: payload.pricePaisa,
          category: payload.category,
          station: payload.station,
          ...(ownerPassword ? { owner_password: ownerPassword } : {}),
        },
        "PATCH"
      );
      setEditingItemId(null);
      setPendingMenuSave(null);
      loadItems();
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMenu = async (item_id, e) => {
    e.stopPropagation();
    if (!editName.trim()) {
      alert("Item name cannot be empty");
      return;
    }
    const parsed = editPrice === "" ? 0 : parseFloat(editPrice);
    if (isNaN(parsed) || parsed < 0) {
      alert("Please enter a valid selling price in Taka (e.g. 399)");
      return;
    }
    const pricePaisa = parsed > 0 ? Math.round(parsed * 100) : 0;
    const payload = {
      item_id,
      name: editName.trim(),
      pricePaisa,
      category: editCategory.trim() || "General",
      station: editStation,
    };
    const targetItem = items.find((i) => i.id === item_id);
    if (targetItem && targetItem.recipe_status === "approved") {
      setPendingMenuSave(payload);
      return;
    }
    try {
      await commitMenuUpdate(payload);
    } catch (err) {
      alert("Failed to update menu item: " + (err.message || err));
    }
  };

  const categories = ["All", ...new Set(items.map(i => i.category || "General"))];
  const filtered = items.filter(m => {
    const matchesCat = category === "All" || (m.category || "General") === category;
    const matchesSearch = !search.trim() || 
      m.name.toLowerCase().includes(search.toLowerCase()) || 
      (m.barcode && m.barcode.toLowerCase().includes(search.toLowerCase()));
    return matchesCat && matchesSearch;
  });

  const unpricedCount = items.filter(i => !i.price || i.price <= 0).length;

  return (
    <div className="card">
      <div className="row" style={{ marginBottom: "1rem", flexWrap: "wrap", gap: "1rem", justifyContent: "space-between" }}>
        <div>
          <h3 style={{ margin: 0, color: "var(--blue-primary)" }}>Menu & Manual Selling Prices ({items.length})</h3>
          <p style={{ color: "var(--gray)", fontSize: "0.85rem", margin: "4px 0 0" }}>
            Click <b>Set Price</b> on any dish to manually enter its selling price in Taka.
            {unpricedCount > 0 && (
              <span style={{ marginLeft: "8px", background: "#fef3c7", color: "#92400e", padding: "3px 8px", borderRadius: "999px", fontWeight: 700, fontSize: "0.78rem", display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
                <IconAlert size={13} color="#92400e" /> {unpricedCount} dishes need selling price
              </span>
            )}
          </p>
        </div>
        <div style={{ flex: "1 1 200px", maxWidth: "280px" }}>
          <input
            type="text"
            placeholder="Search dish or barcode..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: "100%", padding: "6px 10px" }}
          />
        </div>
      </div>

      {/* Category Filter Pills */}
      <div className="nav-tabs" style={{ marginBottom: "1.2rem" }}>
        {categories.map(c => {
          const count = c === "All" ? items.length : items.filter(i => (i.category || "General") === c).length;
          return (
            <button key={c} className={category === c ? "active" : ""} onClick={() => setCategory(c)}>
              {c} <span style={{ opacity: 0.65, fontSize: "0.78rem" }}>({count})</span>
            </button>
          );
        })}
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))", gap: "1rem" }}>
        {filtered.map((m) => {
          const isEditing = editingItemId === m.id;
          const hasPrice = m.price != null && m.price > 0;
          return (
            <div
              key={m.id}
              className="card"
              style={{
                padding: "1rem",
                border: selectedBarcode === m.barcode ? "2px solid var(--blue-primary)" : hasPrice ? "1.5px solid var(--line)" : "2px dashed #f59e0b",
                background: selectedBarcode === m.barcode ? "var(--blue-light)" : "#fff",
                borderRadius: "12px",
                boxShadow: "0 2px 6px rgba(0,0,0,0.03)",
                display: "flex",
                flexDirection: "column",
                justifyContent: "space-between",
                cursor: "pointer"
              }}
              onClick={() => setSelectedBarcode(selectedBarcode === m.barcode ? null : m.barcode)}
            >
              <div>
                <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start", marginBottom: "0.4rem" }}>
                  <b style={{ fontSize: "1rem", color: "var(--ink)", lineHeight: 1.3 }}>{m.name}</b>
                  <span style={{ 
                    background: hasPrice ? "var(--green-light)" : "#fef3c7", 
                    color: hasPrice ? "#065f46" : "#b45309", 
                    fontSize: "0.72rem", 
                    fontWeight: 700, 
                    padding: "2px 6px", 
                    borderRadius: "4px" 
                  }}>
                    {hasPrice ? "Priced" : "Needs Price"}
                  </span>
                </div>

                <div style={{ fontSize: "0.78rem", color: "var(--gray)", marginBottom: "0.4rem" }}>
                  Category: <b>{m.category || "General"}</b> · Station: <b>{m.station || "kitchen"}</b>
                </div>

                {(m.recipe_cost > 0 || m.margin_pct != null) && (
                  <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.45rem", fontSize: "0.74rem", fontWeight: 700 }}>
                    <span style={{ background: "#f1f5f9", color: "#334155", padding: "2px 7px", borderRadius: "6px" }}>
                      COGS: ৳{((m.recipe_cost || 0) / 100).toFixed(2)}
                    </span>
                    {m.margin_pct != null && (
                      <span
                        style={{
                          padding: "2px 7px",
                          borderRadius: "6px",
                          background: m.margin_pct >= 65 ? "var(--emerald-light)" : m.margin_pct >= 45 ? "#fef3c7" : "var(--rose-light)",
                          color: m.margin_pct >= 65 ? "#065f46" : m.margin_pct >= 45 ? "#92400e" : "var(--rose)",
                        }}
                      >
                        Margin: {m.margin_pct}%
                      </span>
                    )}
                  </div>
                )}

                {m.barcode && (
                  <div style={{ margin: "0.4rem 0", background: "#fff", padding: "6px", borderRadius: "6px", border: "1px solid #f1f5f9", textAlign: "center" }}>
                    <BarcodeSvg value={m.barcode} width={1.6} height={42} />
                    <div style={{ fontSize: "0.75rem", fontFamily: "monospace", color: "#64748b", marginTop: "2px" }}>{m.barcode}</div>
                  </div>
                )}
              </div>

              <div style={{ marginTop: "0.8rem", borderTop: "1px solid #f1f5f9", paddingTop: "0.6rem" }}>
                {isEditing ? (
                  <div onClick={(e) => e.stopPropagation()} style={{ background: "#f8fafc", padding: "10px", borderRadius: "8px", border: "1px solid #e2e8f0", display: "grid", gap: "0.45rem" }}>
                    <div>
                      <label style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-muted)", display: "block", marginBottom: "2px" }}>Name</label>
                      <input
                        type="text"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        style={{ width: "100%", padding: "6px 8px", fontSize: "0.88rem", fontWeight: 600 }}
                      />
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.4rem" }}>
                      <div>
                        <label style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-muted)", display: "block", marginBottom: "2px" }}>Price (৳)</label>
                        <input
                          type="number"
                          step="1"
                          placeholder="e.g. 399"
                          value={editPrice}
                          onChange={(e) => setEditPrice(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") handleSaveMenu(m.id, e);
                            if (e.key === "Escape") setEditingItemId(null);
                          }}
                          style={{ width: "100%", padding: "6px 8px", fontSize: "0.9rem", fontWeight: 700 }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-muted)", display: "block", marginBottom: "2px" }}>Station</label>
                        <select
                          value={editStation}
                          onChange={(e) => setEditStation(e.target.value)}
                          style={{ width: "100%", padding: "6px 8px", fontSize: "0.85rem" }}
                        >
                          <option value="kitchen">Kitchen</option>
                          <option value="bar">Bar</option>
                        </select>
                      </div>
                    </div>
                    <div>
                      <label style={{ fontSize: "0.72rem", fontWeight: 700, color: "var(--ink-muted)", display: "block", marginBottom: "2px" }}>Category</label>
                      <input
                        type="text"
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value)}
                        style={{ width: "100%", padding: "6px 8px", fontSize: "0.85rem" }}
                      />
                    </div>
                    <div className="row" style={{ gap: "0.4rem", marginTop: "0.2rem" }}>
                      <button className="primary" style={{ flex: 1, padding: "6px 10px", fontSize: "0.82rem", minHeight: "34px" }} disabled={saving} onClick={(e) => handleSaveMenu(m.id, e)}>
                        {saving ? "..." : "Save Changes"}
                      </button>
                      <button style={{ padding: "6px 10px", fontSize: "0.82rem", minHeight: "34px" }} onClick={(e) => { e.stopPropagation(); setEditingItemId(null); }}>
                        <IconClose size={13} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: "0.4rem" }}>
                    <div>
                      <span style={{ fontSize: "0.75rem", color: "var(--gray)", display: "block" }}>Selling Price:</span>
                      <b style={{ color: hasPrice ? "var(--blue-primary)" : "#d97706", fontSize: "1.05rem" }}>
                        {hasPrice ? tk(m.price) : "Not Set (—)"}
                      </b>
                    </div>
                    <div style={{ display: "flex", gap: "0.35rem" }}>
                      <button
                        className={hasPrice ? "" : "primary"}
                        style={{ fontSize: "0.78rem", padding: "5px 10px", minHeight: "34px", borderRadius: "6px" }}
                        onClick={(e) => handleStartEdit(m, e)}
                      >
                        {hasPrice ? "Edit" : "Set Price"}
                      </button>
                      <button
                        className="warn"
                        style={{ fontSize: "0.78rem", padding: "5px 8px", minHeight: "34px", borderRadius: "6px" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          setPendingMenuDelete(m);
                        }}
                        title="Delete menu item (Owner Password required)"
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {pendingMenuSave && (
        <OwnerPasswordModal
          title="Authorize Menu Item Edit"
          description={`Enter the Owner password to update "${pendingMenuSave.name}".`}
          onClose={() => setPendingMenuSave(null)}
          onConfirm={(pwd) => commitMenuUpdate(pendingMenuSave, pwd)}
        />
      )}

      {pendingMenuDelete && (
        <OwnerPasswordModal
          title="Delete Menu Item"
          description={`Permanently delete "${pendingMenuDelete.name}" and its recipes? Historical paid orders remain intact. Owner password required.`}
          onClose={() => setPendingMenuDelete(null)}
          onConfirm={async (pwd) => {
            await api(`/items/${pendingMenuDelete.id}/delete`, token, { owner_password: pwd });
            setPendingMenuDelete(null);
            loadItems();
          }}
        />
      )}
    </div>
  );
}

function InventoryOverviewView({ token, api, userRole }) {
  const isManager = userRole === "owner" || userRole === "manager";
  const [summary, setSummary] = useState([]);
  const [ledger, setLedger] = useState([]);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [filterItem, setFilterItem] = useState("");
  const [filterType, setFilterType] = useState("");
  const [newBazar, setNewBazar] = useState({ name: "", barcode: "", unit: "g", pack_size: "100", min_stock: "100" });
  const [lastCreatedBazar, setLastCreatedBazar] = useState(null);
  const [msg, setMsg] = useState("");
  const [reverseTargetId, setReverseTargetId] = useState(null);
  const [clearScope, setClearScope] = useState(null); // "central" | "bazar" | "sale" | "all" | null
  const [editIng, setEditIng] = useState(null); // { id, name, unit, pack_size, min_stock, cost_tk }
  const [pendingIngSave, setPendingIngSave] = useState(null);
  const [pendingIngDelete, setPendingIngDelete] = useState(null);

  const load = async () => {
    try {
      const qs = new URLSearchParams();
      if (startDate) qs.set("start_date", startDate);
      if (endDate) qs.set("end_date", endDate);
      const lqs = new URLSearchParams(qs);
      if (filterItem) lqs.set("bazar_item_id", filterItem);
      if (filterType) lqs.set("type", filterType);

      const [inv, led] = await Promise.all([
        api(`/inventory?${qs.toString()}`, token),
        api(`/inventory/ledger?${lqs.toString()}`, token),
      ]);
      setSummary(inv);
      setLedger(led);
      setMsg("");
    } catch (e) {
      setMsg(e.message);
    }
  };

  useEffect(() => { load(); }, [token, startDate, endDate, filterItem, filterType]);

  const addBazarItem = async () => {
    if (!newBazar.name.trim()) return setMsg("Item name is required");
    try {
      const created = await api("/inventory", token, {
        name: newBazar.name.trim(),
        barcode: newBazar.barcode.trim() ? newBazar.barcode.trim().toUpperCase() : null,
        unit: newBazar.unit,
        pack_size: parseFloat(newBazar.pack_size || "100"),
        pack_unit: newBazar.unit === "g" ? `${newBazar.pack_size || 100}gm` : newBazar.unit === "ml" ? `${newBazar.pack_size || 100}ml` : `${newBazar.pack_size} ${newBazar.unit}`,
        min_stock: parseInt(newBazar.min_stock || "100", 10),
      });
      setNewBazar({ name: "", barcode: "", unit: "g", pack_size: "100", min_stock: "100" });
      setLastCreatedBazar(created);
      setMsg(`Bazar item "${created.name}" created! Barcode generated: ${created.barcode}`);
      load();
    } catch (e) {
      setMsg(e.message);
    }
  };

  const reverseEntry = (entryId) => {
    setReverseTargetId(entryId);
  };

  const confirmReverseEntry = async (ownerPassword, reason) => {
    if (!reverseTargetId) return;
    await api(`/inventory/ledger/${reverseTargetId}/reverse`, token, {
      reason,
      owner_password: ownerPassword,
    });
    setReverseTargetId(null);
    setMsg("Reversal entry recorded in ledger with Owner authorization.");
    load();
  };

  const lowItems = summary.filter((i) => i.status === "LOW");
  const [copiedWa, setCopiedWa] = useState(false);

  const groupedLowItems = lowItems.reduce((acc, item) => {
    const dept = classifyIngredient(item.name);
    if (!acc[dept]) acc[dept] = [];
    acc[dept].push(item);
    return acc;
  }, {});

  const copyWhatsAppShoppingList = async () => {
    const linesOut = [
      `*CROWN COFFEE — DAILY BAZAR LIST (${todayISO()})*`,
      `Low Stock Items: ${lowItems.length}`,
      "",
    ];
    Object.entries(groupedLowItems)
      .sort(([a], [b]) => a.localeCompare(b))
      .forEach(([dept, list]) => {
        linesOut.push(`*${dept.toUpperCase()}*`);
        list.forEach((item) => {
          linesOut.push(`- ${formatBazarName(item.name, item.base_unit || item.unit)}: Buy ${formatQty(item.suggested_buy, item.base_unit)} (Stock: ${formatQty(item.current_stock, item.base_unit)})`);
        });
        linesOut.push("");
      });
    const text = linesOut.join("\n").trim();
    try {
      await navigator.clipboard.writeText(text);
      setCopiedWa(true);
      setTimeout(() => setCopiedWa(false), 2500);
    } catch {
      window.prompt("Copy WhatsApp Shopping List:", text);
    }
  };

  const printShoppingList = () => {
    const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const sections = Object.entries(groupedLowItems)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([dept, list]) => `
        <h3>${esc(dept)} (${list.length})</h3>
        <table>
          <thead><tr><th>Ingredient</th><th>Current</th><th>Min</th><th>Suggested Buy</th><th>Done</th></tr></thead>
          <tbody>
            ${list
              .map(
                (i) => `<tr>
                  <td><b>${esc(formatBazarName(i.name, i.base_unit || i.unit))}</b></td>
                  <td>${esc(formatQty(i.current_stock, i.base_unit))}</td>
                  <td>${esc(formatQty(i.min_stock, i.base_unit))}</td>
                  <td><b>${esc(formatQty(i.suggested_buy, i.base_unit))}</b></td>
                  <td style="text-align:center;">[ &nbsp; ]</td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`
      )
      .join("");
    const win = window.open("", "_blank");
    if (!win) return;
    win.document.write(`<!doctype html><html><head><title>Crown Coffee Bazar Shopping List</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; padding: 20px; color: #0f172a; }
        h1 { margin: 0 0 4px; color: #1C274C; font-size: 20px; }
        h3 { margin: 16px 0 6px; background: #1C274C; color: #fff; padding: 5px 10px; border-radius: 5px; font-size: 13px; }
        table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
        th, td { border: 1px solid #cbd5e1; padding: 5px 8px; text-align: left; }
        th { background: #f8fafc; }
      </style></head><body>
      <h1>Crown Coffee — Daily Bazar Shopping List</h1>
      <div style="font-size:12px;color:#64748b;margin-bottom:12px;">Date: ${todayISO()} · Total Low Items: ${lowItems.length}</div>
      ${sections}
      <script>window.onload = () => window.print();</script>
      </body></html>`);
    win.document.close();
  };

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {msg && <p className="card" style={{ background: "var(--blue-light)", color: "var(--blue-primary)", fontWeight: 600, margin: 0 }}>{msg}</p>}

      {reverseTargetId && (
        <OwnerPasswordModal
          title="Authorize Ledger Reversal"
          description="Reversing an approved stock ledger entry requires a reason and the Owner password."
          requireReason={true}
          onClose={() => setReverseTargetId(null)}
          onConfirm={confirmReverseEntry}
        />
      )}

      {clearScope && (
        <OwnerPasswordModal
          title={
            clearScope === "all"
              ? "Reset All Inventory & Stocks to Zero"
              : clearScope === "central"
              ? "Clear Opening Stock"
              : clearScope === "bazar"
              ? "Clear All Daily Bazar"
              : "Clear All Daily Sale"
          }
          description={
            clearScope === "all"
              ? "This will permanently clear all Opening Stock, Daily Bazar, Daily Sale batches, and stock ledger entries, setting all stocks to 0 (menu & ingredient catalog remain intact). Owner password required."
              : `This will permanently delete all ${clearScope === "central" ? "Opening Stock" : clearScope === "bazar" ? "Daily Bazar" : "Daily Sale"} records and recalculate stock balances. Owner password required.`
          }
          onClose={() => setClearScope(null)}
          onConfirm={async (ownerPassword) => {
            await api("/inventory/clear", token, { scope: clearScope, owner_password: ownerPassword });
            const label =
              clearScope === "all"
                ? "All inventory & stocks reset to zero"
                : clearScope === "central"
                ? "Opening Stock cleared"
                : clearScope === "bazar"
                ? "Daily Bazar cleared"
                : "Daily Sale cleared";
            setClearScope(null);
            setMsg(`${label} with Owner authorization.`);
            load();
          }}
        />
      )}

      {editIng && (
        <div className="modal-backdrop" onClick={() => setEditIng(null)}>
          <div className="confirm-modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: "460px" }}>
            <div className="row" style={{ marginBottom: "0.85rem" }}>
              <h3 style={{ margin: 0, fontSize: "1.1rem", fontWeight: 800, color: "var(--ink)" }}>
                Edit Ingredient / Bazar Item
              </h3>
              <button onClick={() => setEditIng(null)} style={{ minHeight: "32px", padding: "0 8px" }}>
                <IconClose size={14} />
              </button>
            </div>
            <div style={{ display: "grid", gap: "0.7rem" }}>
              <div>
                <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "3px" }}>Ingredient Name *</label>
                <input
                  type="text"
                  value={editIng.name}
                  onChange={(e) => setEditIng({ ...editIng, name: e.target.value })}
                  style={{ width: "100%" }}
                />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
                <div>
                  <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "3px" }}>Unit Cost (৳ per base unit)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={editIng.cost_tk}
                    onChange={(e) => setEditIng({ ...editIng, cost_tk: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "3px" }}>Base Unit</label>
                  <select
                    value={editIng.unit}
                    onChange={(e) => setEditIng({ ...editIng, unit: e.target.value })}
                    style={{ width: "100%" }}
                  >
                    <option value="g">g (grams)</option>
                    <option value="ml">ml (milliliters)</option>
                    <option value="pcs">pcs (pieces)</option>
                  </select>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.6rem" }}>
                <div>
                  <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "3px" }}>Pack Size</label>
                  <input
                    type="number"
                    value={editIng.pack_size}
                    onChange={(e) => setEditIng({ ...editIng, pack_size: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </div>
                <div>
                  <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "3px" }}>Min Stock</label>
                  <input
                    type="number"
                    value={editIng.min_stock}
                    onChange={(e) => setEditIng({ ...editIng, min_stock: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </div>
              </div>
              <div style={{ display: "flex", gap: "0.6rem", justifyContent: "flex-end", marginTop: "0.5rem" }}>
                <button onClick={() => setEditIng(null)}>Cancel</button>
                <button
                  className="primary"
                  onClick={() => {
                    if (!editIng.name.trim()) return alert("Ingredient name is required");
                    setPendingIngSave(editIng);
                  }}
                >
                  Save (Owner Password)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {pendingIngSave && (
        <OwnerPasswordModal
          title="Authorize Ingredient Edit"
          description={`Enter the Owner password to save changes to "${pendingIngSave.name}".`}
          onClose={() => setPendingIngSave(null)}
          onConfirm={async (pwd) => {
            const pSize = parseFloat(pendingIngSave.pack_size || "100");
            const pUnit = pendingIngSave.unit === "g" ? `${pSize}gm` : pendingIngSave.unit === "ml" ? `${pSize}ml` : `${pSize} pcs`;
            await api(
              `/inventory/${pendingIngSave.id}`,
              token,
              {
                name: pendingIngSave.name.trim(),
                unit: pendingIngSave.unit,
                pack_size: pSize,
                pack_unit: pUnit,
                min_stock: parseInt(pendingIngSave.min_stock || "0", 10),
                cost_per_unit: Math.round(parseFloat(pendingIngSave.cost_tk || "0") * 100),
                owner_password: pwd,
              },
              "PATCH"
            );
            setPendingIngSave(null);
            setEditIng(null);
            setMsg(`Updated ingredient "${pendingIngSave.name.trim()}" with Owner authorization.`);
            load();
          }}
        />
      )}

      {pendingIngDelete && (
        <OwnerPasswordModal
          title="Delete Ingredient / Bazar Item"
          description={`Permanently delete "${pendingIngDelete.name}" from inventory, recipes, and stock history? Owner password required.`}
          onClose={() => setPendingIngDelete(null)}
          onConfirm={async (pwd) => {
            await api(`/inventory/${pendingIngDelete.id}/delete`, token, { owner_password: pwd });
            setPendingIngDelete(null);
            setMsg(`Deleted ingredient "${pendingIngDelete.name}" with Owner authorization.`);
            load();
          }}
        />
      )}

      <div className="card" style={{ borderColor: "var(--rose-border)", background: "#fffafb" }}>
        <div className="row" style={{ flexWrap: "wrap", gap: "0.75rem" }}>
          <div>
            <h4 style={{ margin: 0, color: "var(--rose)", display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
              <IconLock size={15} color="var(--rose)" />
              <span>Owner-Protected Data Reset & Clear</span>
            </h4>
            <p style={{ margin: "2px 0 0", fontSize: "0.82rem", color: "var(--ink-muted)" }}>
              Clear Daily Bazar, Daily Sale, Opening Stock, or reset all inventory stocks to zero. Only possible with Owner Password.
            </p>
          </div>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <button className="warn" style={{ minHeight: "36px", fontSize: "0.82rem" }} onClick={() => setClearScope("central")}>
              Clear Opening Stock
            </button>
            <button className="warn" style={{ minHeight: "36px", fontSize: "0.82rem" }} onClick={() => setClearScope("bazar")}>
              Clear Daily Bazar
            </button>
            <button className="warn" style={{ minHeight: "36px", fontSize: "0.82rem" }} onClick={() => setClearScope("sale")}>
              Clear Daily Sale
            </button>
            <button className="danger-solid" style={{ minHeight: "36px", fontSize: "0.82rem", display: "inline-flex", alignItems: "center", gap: "0.35rem" }} onClick={() => setClearScope("all")}>
              <IconLock size={13} />
              <span>Reset All Stocks</span>
            </button>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: "wrap", marginBottom: "0.75rem" }}>
          <h3 style={{ margin: 0, color: "var(--blue-primary)" }}>Inventory Stock Summary</h3>
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
            <label style={{ fontSize: "0.82rem" }}>From:</label>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            <label style={{ fontSize: "0.82rem" }}>To:</label>
            <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            {(startDate || endDate) && (
              <button className="secondary" onClick={() => { setStartDate(""); setEndDate(""); }}>Clear</button>
            )}
          </div>
        </div>

        <div className="table-scroll">
        <table className="data-table" style={{ width: "100%" }}>
          <thead>
            <tr>
              <th>Bazar Item</th>
              <th>Opening Stock</th>
              <th>Bazar</th>
              <th>Sale</th>
              <th>Wastage</th>
              <th style={{ background: "#e0f2fe", color: "#0369a1" }}>Current Stock</th>
              <th>Min Stock</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {summary.map((i) => (
              <tr key={i.id} style={{ background: i.status === "LOW" ? "var(--red-light)" : "transparent" }}>
                <td><b>{formatBazarName(i.name, i.base_unit || i.unit)}</b> <br /><small><code>{i.barcode}</code></small></td>
                <td>{formatQty(i.central_total, i.base_unit)}</td>
                <td>{formatQty(i.bazar_total, i.base_unit)}</td>
                <td>{formatQty(i.sale_total, i.base_unit)}</td>
                <td style={{ color: (i.wastage_total || 0) > 0 ? "var(--rose)" : "var(--ink-muted)", fontWeight: (i.wastage_total || 0) > 0 ? 700 : 400 }}>
                  {formatQty(i.wastage_total || 0, i.base_unit)}
                </td>
                <td style={{ background: i.status === "LOW" ? "#ffe4e6" : "#f0f9ff" }}>
                  <span
                    style={{
                      display: "inline-block",
                      padding: "3px 10px",
                      borderRadius: "999px",
                      fontWeight: 800,
                      fontSize: "0.88rem",
                      background: i.status === "LOW" ? "#fecdd3" : "#bae6fd",
                      color: i.status === "LOW" ? "#9f1239" : "#0369a1",
                      border: i.status === "LOW" ? "1px solid #fda4af" : "1px solid #7dd3fc",
                    }}
                  >
                    {formatQty(i.current_stock, i.base_unit)}
                  </span>
                </td>
                <td>{formatQty(i.min_stock, i.base_unit)}</td>
                <td>
                  <span style={{ fontWeight: 700, color: i.status === "LOW" ? "var(--red)" : "var(--green)" }}>
                    {i.status}
                  </span>
                </td>
                <td>
                  <div style={{ display: "flex", gap: "0.35rem" }}>
                    <button
                      style={{ minHeight: "30px", padding: "0.2rem 0.6rem", fontSize: "0.78rem" }}
                      onClick={() =>
                        setEditIng({
                          id: i.id,
                          name: i.name,
                          unit: i.base_unit || i.unit || "g",
                          pack_size: String(i.pack_size || 100),
                          min_stock: String(i.min_stock || 0),
                          cost_tk: ((i.cost_per_unit || 0) / 100).toFixed(2),
                        })
                      }
                    >
                      Edit
                    </button>
                    <button
                      className="warn"
                      style={{ minHeight: "30px", padding: "0.2rem 0.6rem", fontSize: "0.78rem" }}
                      onClick={() => setPendingIngDelete(i)}
                    >
                      Delete
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>

      <div className="split-equal">
        <div className="card">
          <div className="row" style={{ marginBottom: "0.75rem", flexWrap: "wrap", gap: "0.5rem" }}>
            <h4 style={{ margin: 0, color: "var(--red)" }}>Bazar Shopping List ({lowItems.length} Low)</h4>
            {lowItems.length > 0 && (
              <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                <button
                  className="primary"
                  style={{ minHeight: "34px", padding: "0.25rem 0.8rem", fontSize: "0.8rem", background: copiedWa ? "#059669" : undefined }}
                  onClick={copyWhatsAppShoppingList}
                >
                  {copiedWa ? "Copied for WhatsApp" : "Copy for WhatsApp"}
                </button>
                <button
                  className="secondary"
                  style={{ minHeight: "34px", padding: "0.25rem 0.75rem", fontSize: "0.8rem", display: "inline-flex", alignItems: "center", gap: "0.35rem" }}
                  onClick={printShoppingList}
                >
                  <IconPrinter size={14} />
                  <span>Print List</span>
                </button>
              </div>
            )}
          </div>
          {lowItems.length === 0 ? (
            <p style={{ color: "var(--gray)" }}>All items are above minimum stock.</p>
          ) : (
            <div className="inner-scroll" style={{ display: "grid", gap: "0.85rem", maxHeight: "460px", overflowY: "auto" }}>
              {Object.entries(groupedLowItems)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([dept, list]) => (
                  <div key={dept}>
                    <div style={{ fontSize: "0.78rem", fontWeight: 800, color: "#1C274C", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "0.3rem", borderBottom: "1.5px solid #e2e8f0", paddingBottom: "3px" }}>
                      {dept} ({list.length})
                    </div>
                    <div className="table-scroll">
                      <table className="data-table" style={{ width: "100%", marginTop: 0 }}>
                        <thead><tr><th>Item</th><th>Current</th><th>Min</th><th>Suggested Buy</th></tr></thead>
                        <tbody>
                          {list.map((i) => (
                            <tr key={i.id}>
                              <td><b>{formatBazarName(i.name, i.base_unit || i.unit)}</b></td>
                              <td>{formatQty(i.current_stock, i.base_unit)}</td>
                              <td>{formatQty(i.min_stock, i.base_unit)}</td>
                              <td style={{ color: "var(--blue-primary)", fontWeight: 700 }}>{formatQty(i.suggested_buy, i.base_unit)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </div>

        {isManager && (
          <div className="card">
            <h4 style={{ marginTop: 0 }}>Add Bazar Item (Manual Entry)</h4>
            <p style={{ margin: "0 0 0.6rem", fontSize: "0.82rem", color: "var(--gray)" }}>
              Add ingredient name and details. A scannable Code128 barcode will be generated automatically if barcode is left blank.
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.5rem" }}>
              <input placeholder="Name (e.g. Fresh Butter 100gm)" value={newBazar.name} onChange={(e) => setNewBazar({ ...newBazar, name: e.target.value })} />
              <input placeholder="Barcode (optional - auto-generated)" value={newBazar.barcode} onChange={(e) => setNewBazar({ ...newBazar, barcode: e.target.value })} />
              <select value={newBazar.unit} onChange={(e) => setNewBazar({ ...newBazar, unit: e.target.value })}>
                <option value="g">g (grams)</option>
                <option value="ml">ml (milliliters)</option>
                <option value="pcs">pcs (pieces)</option>
              </select>
              <input type="number" placeholder="Default Pack Size" value={newBazar.pack_size} onChange={(e) => setNewBazar({ ...newBazar, pack_size: e.target.value })} />
              <input type="number" placeholder="Min Stock (base unit)" value={newBazar.min_stock} onChange={(e) => setNewBazar({ ...newBazar, min_stock: e.target.value })} />
              <button className="primary" onClick={addBazarItem}>+ Add & Generate Barcode</button>
            </div>

            {lastCreatedBazar && (
              <div style={{ marginTop: "1rem", padding: "0.75rem", border: "2px solid var(--green)", borderRadius: "8px", background: "var(--green-light)", textAlign: "center" }}>
                <div style={{ fontWeight: 700, color: "#065f46", marginBottom: "0.4rem", display: "inline-flex", alignItems: "center", gap: "0.4rem", justifyContent: "center" }}>
                  <IconCheck size={16} color="#065f46" /> Successfully Created: {lastCreatedBazar.name}
                </div>
                <BarcodeSvg value={lastCreatedBazar.barcode} width={2.2} height={50} />
                <div style={{ fontSize: "0.8rem", color: "#065f46", marginTop: "4px" }}>
                  Barcode: <b>{lastCreatedBazar.barcode}</b> (Ready to scan or print on sheets)
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: "wrap", marginBottom: "0.75rem" }}>
          <h4 style={{ margin: 0 }}>Movement History (Append-Only Ledger)</h4>
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <select value={filterItem} onChange={(e) => setFilterItem(e.target.value)}>
              <option value="">All Items</option>
              {summary.map((i) => <option key={i.id} value={i.id}>{formatBazarName(i.name, i.base_unit || i.unit)}</option>)}
            </select>
            <select value={filterType} onChange={(e) => setFilterType(e.target.value)}>
              <option value="">All Types</option>
              <option value="central">Opening Stock</option>
              <option value="bazar">Bazar</option>
              <option value="sale">Sale</option>
              <option value="wastage">Wastage / Staff</option>
              <option value="reversal">Reversal</option>
            </select>
          </div>
        </div>
        <div className="table-scroll">
        <table className="data-table" style={{ width: "100%" }}>
          <thead>
            <tr><th>Date</th><th>Item</th><th>Type</th><th>Qty</th><th>Who</th><th>Reason</th><th>Action</th></tr>
          </thead>
          <tbody>
            {ledger.map((e) => (
              <tr key={e.id}>
                <td>{e.date}</td>
                <td><b>{formatBazarName(e.bazar_item_name, e.unit)}</b></td>
                <td><span style={{ textTransform: "uppercase", fontSize: "0.78rem", fontWeight: 700 }}>{e.type}</span></td>
                <td style={{ color: e.quantity < 0 ? "var(--red)" : "var(--green)", fontWeight: 700 }}>
                  {e.quantity > 0 ? `+${formatQty(e.quantity, e.unit)}` : formatQty(e.quantity, e.unit)}
                </td>
                <td>{e.created_by}</td>
                <td>{e.reason}</td>
                <td>
                  {isManager && e.type !== "reversal" && (
                    <button className="warn" style={{ minHeight: "32px", padding: "0.2rem 0.6rem" }} onClick={() => reverseEntry(e.id)}>
                      Reverse
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}

function WastageLogView({ token, api, userRole }) {
  const isManager = userRole === "owner" || userRole === "manager";
  const [items, setItems] = useState([]);
  const [entries, setEntries] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [qtyLost, setQtyLost] = useState("");
  const [reason, setReason] = useState("Expired milk");
  const [customReason, setCustomReason] = useState("");
  const [entryDate, setEntryDate] = useState(todayISO());
  const [scanInput, setScanInput] = useState("");
  const [showCam, setShowCam] = useState(false);
  const [msg, setMsg] = useState({ text: "", type: "info" });
  const [reverseId, setReverseId] = useState(null);

  const QUICK_REASONS = [
    "Expired milk",
    "Espresso dial-in",
    "Burnt / dropped",
    "Staff meal",
    "Bar staff drink",
    "Spillage / damaged pack",
  ];

  const load = async () => {
    try {
      const [inv, led] = await Promise.all([
        api("/inventory", token),
        api("/inventory/ledger?type=wastage", token),
      ]);
      setItems(inv);
      setEntries(led);
      if (!selectedId && inv.length > 0) setSelectedId(String(inv[0].id));
    } catch (e) {
      setMsg({ text: e.message, type: "error" });
    }
  };

  useEffect(() => {
    load();
  }, [token]);

  const handleScanCode = (raw) => {
    const code = String(raw || "").trim().toUpperCase();
    setScanInput("");
    if (!code) return;
    const matched = items.find((i) => i.barcode && i.barcode.toUpperCase() === code);
    if (!matched) {
      setMsg({ text: `No ingredient found for barcode: ${code}`, type: "error" });
      return;
    }
    setSelectedId(String(matched.id));
    setMsg({ text: `Selected: ${matched.name} (Stock: ${formatQty(matched.current_stock, matched.base_unit)})`, type: "info" });
  };

  const selectedItem = items.find((i) => String(i.id) === String(selectedId));
  const estLossPaisa = selectedItem && qtyLost ? Math.round(parseFloat(qtyLost || "0") * (selectedItem.cost_per_unit || 0)) : 0;

  const submit = async () => {
    const qty = parseFloat(qtyLost);
    if (!selectedId || isNaN(qty) || qty <= 0) {
      setMsg({ text: "Select an ingredient and enter a quantity greater than 0.", type: "error" });
      return;
    }
    const finalReason = customReason.trim() ? `${reason}: ${customReason.trim()}` : reason;
    try {
      const res = await api("/inventory/wastage", token, {
        ingredient_id: parseInt(selectedId, 10),
        qty_lost: qty,
        reason: finalReason,
        date: entryDate,
      });
      setQtyLost("");
      setCustomReason("");
      setMsg({
        text: `Logged wastage of ${formatQty(qty, selectedItem?.base_unit)} (${selectedItem?.name}) — Reason: ${finalReason}` + (res.cost_lost > 0 ? ` · Est. Loss: ৳${(res.cost_lost / 100).toFixed(2)}` : ""),
        type: "info",
      });
      load();
    } catch (e) {
      setMsg({ text: e.message, type: "error" });
    }
  };

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <div className="card" style={{ border: "2px solid var(--rose-border)" }}>
        <div className="row" style={{ marginBottom: "0.75rem", flexWrap: "wrap" }}>
          <div>
            <h3 style={{ margin: 0, color: "var(--rose)" }}>Wastage, Spoilage & Bar Dial-In Log</h3>
            <p style={{ margin: "2px 0 0", fontSize: "0.84rem", color: "var(--ink-muted)" }}>
              Deducts directly from Stock Ledger with reason so legitimate waste never looks like missing stock.
            </p>
          </div>
          <input type="date" value={entryDate} onChange={(e) => setEntryDate(e.target.value)} />
        </div>

        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginBottom: "0.85rem" }}>
          <input
            placeholder="Scan ingredient barcode to select quickly..."
            value={scanInput}
            onChange={(e) => setScanInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleScanCode(scanInput)}
            style={{ flex: "1 1 220px" }}
          />
          <button
            className="secondary"
            onClick={() => setShowCam(true)}
            style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}
          >
            <IconCamera size={16} />
            <span>Camera Scan</span>
          </button>
        </div>

        {showCam && (
          <CameraScannerModal
            title="Scan Wasted Ingredient Barcode"
            subtitle="Align ingredient barcode to auto-select for wastage entry"
            continuous={false}
            onScan={handleScanCode}
            onClose={() => setShowCam(false)}
          />
        )}

        <div className="split-equal" style={{ marginBottom: "0.85rem" }}>
          <div>
            <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "4px" }}>
              Ingredient / Bazar Item
            </label>
            <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} style={{ width: "100%" }}>
              {items.map((i) => (
                <option key={i.id} value={i.id}>
                  {formatBazarName(i.name, i.base_unit || i.unit)} — Stock: {formatQty(i.current_stock, i.base_unit)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "4px" }}>
              Quantity Lost ({selectedItem?.base_unit || "g / ml / pcs"})
            </label>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
              <input
                type="number"
                step="any"
                inputMode="decimal"
                min="0"
                placeholder={`e.g. ${selectedItem?.base_unit === "pcs" ? "1.5" : "100"}`}
                value={qtyLost}
                onChange={(e) => setQtyLost(e.target.value)}
                style={{ flex: 1 }}
              />
              {estLossPaisa > 0 && (
                <span style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--rose)", whiteSpace: "nowrap" }}>
                  Loss: ৳{(estLossPaisa / 100).toFixed(2)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div style={{ marginBottom: "0.85rem" }}>
          <label style={{ display: "block", fontSize: "0.78rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "6px" }}>
            Reason Category
          </label>
          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.5rem" }}>
            {QUICK_REASONS.map((r) => (
              <button
                key={r}
                type="button"
                className={reason === r ? "primary" : "secondary"}
                style={{ minHeight: "34px", padding: "0.25rem 0.8rem", fontSize: "0.82rem" }}
                onClick={() => setReason(r)}
              >
                {r}
              </button>
            ))}
          </div>
          <input
            type="text"
            placeholder="Optional note (e.g. Morning grinder calibration, dropped tray on T3)..."
            value={customReason}
            onChange={(e) => setCustomReason(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>

        {msg.text && (
          <div
            style={{
              marginBottom: "0.85rem",
              padding: "0.6rem 0.85rem",
              borderRadius: "8px",
              fontWeight: 600,
              fontSize: "0.86rem",
              background: msg.type === "error" ? "var(--rose-light)" : "var(--blue-light)",
              color: msg.type === "error" ? "var(--rose)" : "var(--blue-primary)",
            }}
          >
            {msg.text}
          </div>
        )}

        <button className="danger-solid" style={{ minHeight: "44px", padding: "0 1.5rem", fontWeight: 700 }} onClick={submit}>
          Record Wastage / Consumption
        </button>
      </div>

      <div className="card">
        <h4 style={{ marginTop: 0 }}>Recent Wastage & Staff Consumption ({entries.length})</h4>
        {entries.length === 0 ? (
          <p style={{ color: "var(--gray)" }}>No wastage entries recorded yet.</p>
        ) : (
          <div className="table-scroll">
            <table className="data-table" style={{ width: "100%" }}>
              <thead>
                <tr><th>Date</th><th>Ingredient</th><th>Qty Deducted</th><th>Reason</th><th>Logged By</th><th>Action</th></tr>
              </thead>
              <tbody>
                {entries.map((e) => (
                  <tr key={e.id}>
                    <td>{e.date}</td>
                    <td><b>{formatBazarName(e.bazar_item_name, e.unit)}</b></td>
                    <td style={{ color: "var(--rose)", fontWeight: 700 }}>{formatQty(e.quantity, e.unit)}</td>
                    <td>{e.reason}</td>
                    <td>{e.created_by}</td>
                    <td>
                      {isManager && (
                        <button className="warn" style={{ minHeight: "30px", padding: "0.2rem 0.6rem", fontSize: "0.78rem" }} onClick={() => setReverseId(e.id)}>
                          Reverse
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {reverseId && (
        <OwnerPasswordModal
          title="Reverse Wastage Entry"
          description="Reversing a wastage ledger entry requires a reason and the Owner password."
          requireReason={true}
          onClose={() => setReverseId(null)}
          onConfirm={async (pwd, revReason) => {
            await api(`/inventory/ledger/${reverseId}/reverse`, token, { reason: revReason, owner_password: pwd });
            setReverseId(null);
            setMsg({ text: "Wastage entry reversed with Owner authorization.", type: "info" });
            load();
          }}
        />
      )}
    </div>
  );
}

export function InventorySuite({ token, api, userRole, onBack }) {
  const [tab, setTab] = useState("overview");
  const [openingDone, setOpeningDone] = useState(false);
  const [bazarItems, setBazarItems] = useState([]);
  const [approvedMenu, setApprovedMenu] = useState([]);

  const checkOpeningStatus = async (autoRoute = false) => {
    try {
      const centralBatches = await api("/batches?batch_type=central", token);
      const hasApproved = centralBatches.some((b) => b.status === "approved");
      setOpeningDone(hasApproved);
      if (autoRoute && !hasApproved) {
        setTab("central");
      }
    } catch {}
  };

  useEffect(() => {
    checkOpeningStatus(true);
  }, [token]);

  const loadSheetsData = async () => {
    try {
      const [inv, menu] = await Promise.all([
        api("/inventory", token),
        api("/items?approved_only=true", token),
      ]);
      setBazarItems(inv);
      setApprovedMenu(menu);
    } catch {}
  };

  useEffect(() => {
    if (tab === "barcodes") loadSheetsData();
  }, [tab, token]);

  if (tab === "barcodes") {
    return <PrintableBarcodeSheet items={bazarItems} menuItems={approvedMenu} onBack={() => setTab("overview")} />;
  }

  return (
    <div>
      <div className="row" style={{ marginBottom: "1rem", justifyContent: "flex-start", gap: "0.85rem" }}>
        {userRole !== "manager" && (
          <button className="btn-back" onClick={onBack}>
            <IconArrowLeft size={15} />
            <span>Dashboard</span>
          </button>
        )}
        <h2 style={{ margin: 0, color: "var(--blue-primary)" }}>Barcode Inventory & Recipes</h2>
      </div>

      <div className="nav-tabs">
        <button className={tab === "overview" ? "active" : ""} onClick={() => setTab("overview")}>Inventory</button>
        <button className={tab === "bazar" ? "active" : ""} onClick={() => setTab("bazar")}>Daily Bazar</button>
        <button className={tab === "sale" ? "active" : ""} onClick={() => setTab("sale")}>Daily Sale</button>
        <button className={tab === "wastage" ? "active" : ""} onClick={() => setTab("wastage")}>Wastage & Staff</button>
        <button className={tab === "recipes" ? "active" : ""} onClick={() => setTab("recipes")}>Recipes</button>
        <button className={tab === "menu" ? "active" : ""} onClick={() => setTab("menu")}>Menu</button>
        <button className={tab === "central" ? "active" : ""} onClick={() => setTab("central")}>
          {openingDone ? "Opening Stock (Set)" : "Opening Stock (1-Time)"}
        </button>
        <button className={tab === "barcodes" ? "active" : ""} onClick={() => setTab("barcodes")} style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
          <IconPrinter size={15} />
          <span>Barcode Sheets</span>
        </button>
      </div>

      {(tab === "central" || tab === "bazar" || tab === "sale") && (
        <BatchScannerView batchType={tab} token={token} api={api} userRole={userRole} onChanged={() => checkOpeningStatus(false)} />
      )}
      {tab === "wastage" && <WastageLogView token={token} api={api} userRole={userRole} />}
      {tab === "recipes" && <RecipesView token={token} api={api} userRole={userRole} />}
      {tab === "menu" && <MenuApprovedView token={token} api={api} userRole={userRole} />}
      {tab === "overview" && <InventoryOverviewView token={token} api={api} userRole={userRole} />}
    </div>
  );
}
