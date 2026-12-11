import React, { useEffect, useMemo, useState } from "react";

// Bulk menu price update for the owner.
// Paste lines like "Americano, 210" or a CSV with a header (id / name / price columns).
// Prices are typed in taka; the API stores paisa.

const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();
const toPaisa = (v, allowZero = false) => {
  const n = parseFloat(String(v ?? "").replace(/[৳\s]/g, "").replace(/tk/i, ""));
  return Number.isFinite(n) && (n > 0 || (allowZero && n === 0)) ? Math.round(n * 100) : null;
};
const taka = (p) => (p != null ? "৳" + (p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 }) : "—");

function splitLine(line) {
  // CSV with simple quotes, or tab-separated (pasted from a spreadsheet)
  if (line.includes("\t")) return line.split("\t").map((c) => c.trim());
  const out = [];
  let cur = "", q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === "," && !q) { out.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

export function parsePriceText(text, items, allowZero = false) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const byName = new Map();
  items.forEach((i) => {
    const k = norm(i.name);
    byName.set(k, byName.has(k) ? "ambiguous" : i);
  });

  let cols = null;
  const first = splitLine(lines[0]).map(norm);
  if (first.some((c) => c.includes("price")) && !first.some((c) => toPaisa(c))) {
    const find = (pred) => first.findIndex(pred);
    cols = {
      id: find((c) => c === "id" || c === "pos_id" || c === "item_id"),
      name: find((c) => c === "name" || c === "pos_name" || c === "item"),
      price: find((c) => c.includes("price") && !c.includes("old")),
    };
    lines.shift();
  }

  return lines.map((raw) => {
    const cells = splitLine(raw);
    let id = null, name = "", priceCell = "";
    if (cols) {
      if (cols.id >= 0) id = parseInt(cells[cols.id], 10);
      if (cols.name >= 0) name = cells[cols.name] || "";
      priceCell = cols.price >= 0 ? cells[cols.price] : "";
    } else {
      priceCell = cells[cells.length - 1];
      const rest = cells.slice(0, -1);
      if (rest.length > 1 && /^\d+$/.test(rest[0])) { id = parseInt(rest[0], 10); name = rest[1]; }
      else name = rest.join(", ");
    }
    const price = toPaisa(priceCell, allowZero);
    const byNameHit = byName.get(norm(name));
    const ambiguous = !(Number.isInteger(id) && byId.get(id)) && byNameHit === "ambiguous";
    const item = (Number.isInteger(id) && byId.get(id)) || (byNameHit && byNameHit !== "ambiguous" ? byNameHit : null);
    let status = "change";
    if (ambiguous) status = "ambiguous";
    else if (!item) status = "missing";
    else if (price == null) status = "bad";
    else if (price === 0) status = item.price == null ? "same" : "remove";
    else if (item.price === price) status = "same";
    return { raw, name: item ? item.name : name, item, price, status };
  });
}

const STATUS = {
  change: ["Will update", "#065f46", "#d1fae5"],
  same: ["Already this price", "#475569", "#f1f5f9"],
  remove: ["Remove app price (use menu price)", "#92400e", "#fef3c7"],
  missing: ["No matching item", "#991b1b", "#fee2e2"],
  ambiguous: ["Two items have this name, use the id", "#991b1b", "#fee2e2"],
  bad: ["Price not readable", "#991b1b", "#fee2e2"],
};

const LISTS = [["", "Menu (dine-in & takeaway)"], ["foodpanda", "Foodpanda"], ["pathao", "Pathao"], ["foodi", "Foodi"]];

export default function BulkPriceImport({ token, api, items: menuItems, onSaved, onClose }) {
  const [list, setList] = useState("");
  const [appPrices, setAppPrices] = useState({});
  const [text, setText] = useState("");
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const loadAppPrices = () =>
    api("/channels", token)
      .then((cs) => setAppPrices(Object.fromEntries(cs.map((c) => [c.channel, c.prices || {}]))))
      .catch(() => {});
  useEffect(() => { loadAppPrices(); }, [token]);

  // "price" is the current price on the chosen list (null = not set: the menu price is used)
  const items = useMemo(
    () => (list ? menuItems.map((i) => ({ ...i, price: (appPrices[list] || {})[String(i.id)] ?? null })) : menuItems),
    [list, menuItems, appPrices]
  );
  const listName = LISTS.find(([k]) => k === list)[1];
  const rows = useMemo(() => parsePriceText(text, items, !!list), [text, items, list]);
  const toSave = rows.filter((r) => r.status === "change" || r.status === "remove");
  const dupIds = new Set(toSave.map((r) => r.item.id)).size !== toSave.length;

  const downloadCurrent = () => {
    const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const csv = ["id,name,category,price"]
      .concat(items.map((i) => [i.id, esc(i.name), esc(i.category), i.price != null ? i.price / 100 : ""].join(",")))
      .join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${list || "menu"}-prices.csv`;
    a.click();
  };

  const loadFile = (e) => {
    const f = e.target.files?.[0];
    if (f) f.text().then(setText);
    e.target.value = "";
  };

  const save = async () => {
    setErr(""); setMsg("");
    if (!toSave.length) return setErr("Nothing to update.");
    if (dupIds) return setErr("The same item appears twice with a new price. Remove one line.");
    if (!pw.trim()) return setErr("Enter the owner password.");
    setBusy(true);
    try {
      const r = await api("/items/bulk-price", token, {
        owner_password: pw,
        channel: list || undefined,
        prices: toSave.map((x) => ({ item_id: x.item.id, price: x.price })),
      });
      setMsg(`Saved ${r.updated} ${listName} price${r.updated === 1 ? "" : "s"}.`);
      setPw(""); setText("");
      if (list) loadAppPrices();
      onSaved && onSaved();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const counts = rows.reduce((c, r) => ({ ...c, [r.status]: (c[r.status] || 0) + 1 }), {});

  return (
    <div className="card no-print" style={{ marginBottom: "1.2rem", border: "1.5px solid var(--brand-primary)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, color: "var(--brand-primary)" }}>Bulk Price Update</h3>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          <button className="secondary" onClick={downloadCurrent}>Download current prices</button>
          <label className="secondary" style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", padding: "0.45rem 0.9rem", border: "1.5px solid var(--line)", borderRadius: "8px", fontWeight: 600 }}>
            Open CSV file
            <input type="file" accept=".csv,.txt,text/csv" onChange={loadFile} style={{ display: "none" }} />
          </label>
          <button className="secondary" onClick={onClose}>Close</button>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", margin: "0.7rem 0 0.2rem", flexWrap: "wrap" }}>
        <b style={{ fontSize: "0.9rem" }}>Price list:</b>
        {LISTS.map(([k, n]) => (
          <button key={k || "menu"} className={list === k ? "primary" : "secondary"} onClick={() => { setList(k); setMsg(""); setErr(""); }}
            style={{ padding: "0.3rem 0.8rem", minHeight: 30 }}>{n}</button>
        ))}
      </div>
      {list && (
        <p style={{ margin: "0.3rem 0", fontSize: "0.85rem", color: "#92400e" }}>
          These prices are used only for {listName} orders. Items with no {listName} price use the menu price.
          A price of 0 removes an item's {listName} price.
        </p>
      )}
      <p style={{ margin: "0.5rem 0", color: "var(--ink-muted)", fontSize: "0.88rem" }}>
        One item per line, price in taka: <code>Americano, 210</code>. You can also paste from a spreadsheet,
        or open the downloaded CSV after editing its <b>price</b> column. Items are matched by id or exact name.
      </p>
      <textarea
        value={text}
        onChange={(e) => { setText(e.target.value); setMsg(""); setErr(""); }}
        placeholder={"Americano, 210\nIced Latte, 350\nMango Shake, 340"}
        rows={6}
        style={{ width: "100%", fontFamily: "monospace", fontSize: "0.9rem", padding: "0.6rem", boxSizing: "border-box" }}
      />

      {rows.length > 0 && (
        <>
          <div style={{ margin: "0.6rem 0", fontSize: "0.88rem", display: "flex", gap: "1rem", flexWrap: "wrap" }}>
            <span><b>{counts.change || 0}</b> will update</span>
            <span><b>{counts.same || 0}</b> already correct</span>
            {counts.remove > 0 && <span><b>{counts.remove}</b> app price{counts.remove === 1 ? "" : "s"} removed</span>}
            {rows.length - (counts.change || 0) - (counts.same || 0) - (counts.remove || 0) > 0 && (
              <span style={{ color: "#991b1b" }}><b>{rows.length - (counts.change || 0) - (counts.same || 0) - (counts.remove || 0)}</b> skipped (see red rows)</span>
            )}
          </div>
          <div style={{ maxHeight: 320, overflow: "auto", border: "1px solid var(--line)", borderRadius: 8 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.88rem" }}>
              <thead style={{ position: "sticky", top: 0, background: "var(--surface, #fff)" }}>
                <tr>
                  <th style={{ textAlign: "left", padding: "6px 8px" }}>Item</th>
                  <th style={{ textAlign: "right", padding: "6px 8px" }}>Now</th>
                  <th style={{ textAlign: "right", padding: "6px 8px" }}>New</th>
                  <th style={{ textAlign: "left", padding: "6px 8px" }}>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const [label, fg, bg] = STATUS[r.status];
                  return (
                    <tr key={i} style={{ borderTop: "1px solid var(--line)" }}>
                      <td style={{ padding: "5px 8px" }}>{r.item ? r.item.name : <i>{r.raw}</i>}</td>
                      <td style={{ padding: "5px 8px", textAlign: "right" }}>{r.item ? taka(r.item.price) : ""}</td>
                      <td style={{ padding: "5px 8px", textAlign: "right", fontWeight: 700 }}>{taka(r.price)}</td>
                      <td style={{ padding: "5px 8px" }}>
                        <span style={{ color: fg, background: bg, padding: "1px 8px", borderRadius: 999, fontSize: "0.78rem", fontWeight: 700 }}>{label}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", marginTop: "0.8rem", flexWrap: "wrap" }}>
        <input
          type="password"
          value={pw}
          onChange={(e) => setPw(e.target.value)}
          placeholder="Owner password"
          autoComplete="current-password"
          style={{ padding: "0.5rem", minWidth: 200 }}
        />
        <button className="primary" onClick={save} disabled={busy || !toSave.length}>
          {busy ? "Saving…" : `Save ${toSave.length} ${list ? listName + " " : ""}price${toSave.length === 1 ? "" : "s"}`}
        </button>
        {msg && <span style={{ color: "#065f46", fontWeight: 700 }}>{msg}</span>}
        {err && <span style={{ color: "#991b1b", fontWeight: 700 }}>{err}</span>}
      </div>
    </div>
  );
}
