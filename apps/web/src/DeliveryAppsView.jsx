import React, { useEffect, useState } from "react";

// Owner settings for Foodpanda / Pathao / Foodi: commission % and whether the app's
// prices already include VAT. App prices themselves are set in Barcode Catalog > Bulk Prices.

function AppCard({ c, token, api, onSaved }) {
  const [pct, setPct] = useState(String(c.commission_pct ?? 0));
  const [incl, setIncl] = useState(!!c.prices_include_vat);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const dirty = Number(pct) !== Number(c.commission_pct) || incl !== !!c.prices_include_vat;
  const priced = Object.keys(c.prices || {}).length;

  const save = async () => {
    setErr(""); setMsg("");
    const n = Number(pct);
    if (pct === "" || Number.isNaN(n) || n < 0 || n > 100) return setErr("Commission must be 0 to 100");
    setBusy(true);
    try {
      await api(`/channels/${c.channel}`, token, { commission_pct: n, prices_include_vat: incl }, "PUT");
      setMsg("Saved");
      onSaved();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  const example = 50000; // ৳500 order
  const fee = Math.round((example * (Number(pct) || 0)) / 100);

  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "1rem 1.1rem" }}>
      <h3 style={{ margin: "0 0 0.2rem", color: "var(--brand-primary)" }}>{c.name}</h3>
      <div style={{ fontSize: "0.82rem", color: "var(--ink-muted)", marginBottom: "0.8rem" }}>
        {priced > 0 ? `${priced} item${priced === 1 ? " has its" : "s have their"} own ${c.name} price` : `No ${c.name} prices yet: menu prices are used`}
      </div>

      <label style={{ display: "block", fontWeight: 600, fontSize: "0.9rem" }}>Commission %</label>
      <input type="number" min="0" max="100" step="0.5" value={pct} onChange={(e) => { setPct(e.target.value); setMsg(""); }}
        style={{ width: 120, padding: "0.45rem", margin: "0.25rem 0 0.8rem" }} />

      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.9rem", marginBottom: "0.6rem" }}>
        <input type="checkbox" checked={incl} onChange={(e) => { setIncl(e.target.checked); setMsg(""); }} />
        {c.name} prices already include VAT
      </label>
      <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)", marginBottom: "0.8rem" }}>
        {incl
          ? `The bill total = the price on ${c.name}. VAT is shown inside it.`
          : `5% VAT is added on top of the ${c.name} price.`}
        {" "}On a ৳500 order, {c.name} keeps ৳{fee / 100} and you receive ৳{(example - fee) / 100}.
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <button className="primary" onClick={save} disabled={busy || !dirty}>{busy ? "Saving…" : "Save"}</button>
        {msg && <span style={{ color: "#065f46", fontWeight: 700 }}>{msg}</span>}
        {err && <span style={{ color: "#991b1b", fontWeight: 700 }}>{err}</span>}
      </div>
    </div>
  );
}

export default function DeliveryAppsView({ token, api, onBack, onOpenPrices }) {
  const [chans, setChans] = useState([]);
  const [err, setErr] = useState("");
  const load = () => api("/channels", token).then((c) => setChans(c.filter((x) => x.delivery))).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, [token]);

  return (
    <div className="card" style={{ maxWidth: 1100, margin: "0 auto", padding: "1.5rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.8rem", marginBottom: "0.4rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
          <button className="btn-back" onClick={onBack}>← Dashboard</button>
          <h2 style={{ margin: 0, color: "var(--brand-primary)" }}>Delivery Apps</h2>
        </div>
        <button className="secondary" onClick={onOpenPrices}>Set app prices (Bulk Prices)</button>
      </div>
      <p style={{ margin: "0 0 1rem", color: "var(--ink-muted)", fontSize: "0.9rem" }}>
        Commission is worked out on every order from these apps and shown in the Sales Report as what each app keeps and what you receive.
      </p>
      {err && <p style={{ color: "#991b1b", fontWeight: 700 }}>{err}</p>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "0.9rem" }}>
        {chans.map((c) => <AppCard key={c.channel + c.commission_pct + c.prices_include_vat} c={c} token={token} api={api} onSaved={load} />)}
      </div>
    </div>
  );
}
