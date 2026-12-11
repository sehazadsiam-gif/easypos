import React, { useEffect, useState } from "react";

// Daily sales report: one business day (Dhaka) or a date range.

const tk = (p) => "৳" + Math.round((p || 0) / 100).toLocaleString("en-IN");
const PAY_NAMES = { cash: "Cash", card: "Card", mfs: "bKash / Nagad (MFS)", foodpanda: "Foodpanda", pathao: "Pathao", foodi: "Foodi", other: "Other" };

function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function Card({ label, value, sub }) {
  return (
    <div style={{ background: "var(--surface, #fff)", border: "1px solid var(--line)", borderRadius: 12, padding: "0.9rem 1rem" }}>
      <div style={{ fontSize: "0.78rem", color: "var(--ink-muted)", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>{label}</div>
      <div style={{ fontSize: "1.6rem", fontWeight: 800, color: "var(--ink)", marginTop: 2 }}>{value}</div>
      {sub && <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)" }}>{sub}</div>}
    </div>
  );
}

function Breakdown({ title, rows, total }) {
  return (
    <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "0.9rem 1rem" }}>
      <h3 style={{ margin: "0 0 0.6rem", fontSize: "1rem" }}>{title}</h3>
      {rows.length === 0 && <div style={{ color: "var(--ink-muted)", fontSize: "0.9rem" }}>No sales</div>}
      {rows.map((r) => {
        const pct = total ? Math.round((r.amount * 100) / total) : 0;
        return (
          <div key={r.label} style={{ marginBottom: "0.55rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.92rem" }}>
              <span>{r.label}{r.note ? <span style={{ color: "var(--ink-muted)" }}> · {r.note}</span> : null}</span>
              <b>{tk(r.amount)} <span style={{ color: "var(--ink-muted)", fontWeight: 500 }}>{pct}%</span></b>
            </div>
            <div style={{ height: 6, background: "var(--line)", borderRadius: 3, marginTop: 3 }}>
              <div style={{ width: `${pct}%`, height: "100%", background: "var(--brand-primary)", borderRadius: 3 }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function ReportsView({ token, api, onBack }) {
  const [date, setDate] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [range, setRange] = useState(false);
  const [r, setR] = useState(null);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  const load = (d, d2) => {
    setLoading(true); setErr("");
    const q = d ? `?date=${d}${d2 ? `&date_to=${d2}` : ""}` : "";
    api("/reports/daily" + q, token)
      .then((res) => { setR(res); if (!d) setDate(res.date); })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  };

  useEffect(() => { load(""); }, [token]);

  const go = (d, d2) => { setDate(d); if (d2 !== undefined) setDateTo(d2); load(d, range ? (d2 ?? dateTo) : ""); };

  const hours = r ? r.by_hour.map((v, h) => ({ h, v })).filter((x) => x.v > 0) : [];
  const maxHour = Math.max(1, ...hours.map((x) => x.v));

  return (
    <div className="card" style={{ maxWidth: 1100, margin: "0 auto", padding: "1.5rem" }}>
      <div className="no-print" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.8rem", marginBottom: "1rem" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.75rem" }}>
          <button className="btn-back" onClick={onBack}>← Dashboard</button>
          <h2 style={{ margin: 0, color: "var(--brand-primary)" }}>Sales Report</h2>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
          {!range && <button className="secondary" onClick={() => go(addDays(date, -1))} disabled={!date}>‹ Prev day</button>}
          <input type="date" value={date} onChange={(e) => go(e.target.value)} style={{ padding: "0.4rem" }} />
          {range && (
            <>
              <span>to</span>
              <input type="date" value={dateTo} min={date} onChange={(e) => { setDateTo(e.target.value); load(date, e.target.value); }} style={{ padding: "0.4rem" }} />
            </>
          )}
          {!range && <button className="secondary" onClick={() => go(addDays(date, 1))} disabled={!date}>Next day ›</button>}
          <label style={{ fontSize: "0.85rem", display: "inline-flex", alignItems: "center", gap: 4 }}>
            <input type="checkbox" checked={range} onChange={(e) => {
              setRange(e.target.checked);
              if (e.target.checked) { const t = date; setDateTo(t); load(date, t); } else { setDateTo(""); load(date); }
            }} /> Date range
          </label>
          <button className="primary" onClick={() => window.print()}>Print</button>
        </div>
      </div>

      {err && <p style={{ color: "#991b1b", fontWeight: 700 }}>{err}</p>}
      {loading && !r && <p>Loading…</p>}

      {r && (
        <div style={{ opacity: loading ? 0.5 : 1 }}>
          <p style={{ margin: "0 0 1rem", color: "var(--ink-muted)", fontSize: "0.88rem" }}>
            {r.date === r.date_to ? <>Business day <b>{r.date}</b></> : <><b>{r.date}</b> to <b>{r.date_to}</b></>}
            {" "}· day runs {r.day_starts_at} to {r.day_starts_at} next day (Dhaka) · paid orders only
          </p>

          {r.open_orders > 0 && (
            <div style={{ background: "#fef3c7", color: "#92400e", padding: "0.6rem 0.9rem", borderRadius: 8, marginBottom: "1rem", fontWeight: 600 }}>
              {r.open_orders} order{r.open_orders === 1 ? " is" : "s are"} still open (not paid): {tk(r.open_orders_total)}. They are not in the totals below.
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "0.8rem", marginBottom: "1rem" }}>
            <Card label="Total sales" value={tk(r.total)} sub="incl. VAT & service" />
            <Card label="Orders" value={r.orders} sub={`Average ${tk(r.avg_order)}`} />
            <Card label="VAT collected" value={tk(r.total_vat)} sub={`Service charge ${tk(r.total_service)}`} />
            <Card label="Food cost" value={`${r.food_cost_pct}%`} sub={`${tk(r.total_cost)} of ${tk(r.subtotal)} food sales`} />
            {r.total_commission > 0 && (
              <Card label="Delivery apps keep" value={tk(r.total_commission)} sub={`You receive ${tk(r.net_after_commission)}`} />
            )}
            <Card label="Voids / refunds" value={tk(r.voids_refunds_total)} sub={`${r.voids_refunds_count} record${r.voids_refunds_count === 1 ? "" : "s"}`} />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "0.8rem", marginBottom: "1rem" }}>
            <Breakdown title="By channel" total={r.total}
              rows={r.channels.map((c) => ({
                label: c.name,
                note: `${c.orders} order${c.orders === 1 ? "" : "s"}${c.commission ? ` · app keeps ${tk(c.commission)}, you get ${tk(c.net)}` : ""}`,
                amount: c.total,
              }))} />
            <Breakdown title="By payment" total={r.total}
              rows={Object.entries(r.by_payment).sort((a, b) => b[1] - a[1]).map(([m, v]) => ({ label: PAY_NAMES[m] || m, amount: v }))} />
            <Breakdown title="By shift" total={r.total}
              rows={Object.entries(r.by_shift).sort((a, b) => b[1] - a[1]).map(([s, v]) => ({ label: s, amount: v }))} />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "0.8rem" }}>
            <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "0.9rem 1rem" }}>
              <h3 style={{ margin: "0 0 0.6rem", fontSize: "1rem" }}>Top items</h3>
              {r.top_items.length === 0 && <div style={{ color: "var(--ink-muted)", fontSize: "0.9rem" }}>No sales</div>}
              <table style={{ width: "100%", fontSize: "0.9rem", borderCollapse: "collapse" }}>
                <tbody>
                  {r.top_items.map((t, i) => (
                    <tr key={t.name} style={{ borderTop: i ? "1px solid var(--line)" : "none" }}>
                      <td style={{ padding: "4px 0" }}>{i + 1}. {t.name}</td>
                      <td style={{ textAlign: "right" }}>× {t.qty}</td>
                      <td style={{ textAlign: "right", fontWeight: 700 }}>{tk(t.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "0.9rem 1rem" }}>
              <h3 style={{ margin: "0 0 0.6rem", fontSize: "1rem" }}>Sales by hour</h3>
              {hours.length === 0 && <div style={{ color: "var(--ink-muted)", fontSize: "0.9rem" }}>No sales</div>}
              {hours.map(({ h, v }) => (
                <div key={h} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.85rem", marginBottom: 3 }}>
                  <span style={{ width: 52, color: "var(--ink-muted)" }}>{((h + 11) % 12) + 1} {h < 12 ? "am" : "pm"}</span>
                  <div style={{ flex: 1, height: 10, background: "var(--line)", borderRadius: 3 }}>
                    <div style={{ width: `${(v * 100) / maxHour}%`, height: "100%", background: "var(--brand-primary)", borderRadius: 3 }} />
                  </div>
                  <b style={{ width: 70, textAlign: "right" }}>{tk(v)}</b>
                </div>
              ))}
            </div>

            <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "0.9rem 1rem" }}>
              <h3 style={{ margin: "0 0 0.6rem", fontSize: "1rem" }}>Mushak (VAT) summary</h3>
              <div style={{ fontSize: "0.92rem", lineHeight: 1.8 }}>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Sales excluding VAT</span><b>{tk(r.mushak_summary.sales_excluding_tax)}</b></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>VAT collected</span><b>{tk(r.mushak_summary.vat_collected)}</b></div>
                <div style={{ display: "flex", justifyContent: "space-between" }}><span>Total with VAT</span><b>{tk(r.mushak_summary.total_with_vat)}</b></div>
              </div>
              {r.voids_refunds.length > 0 && (
                <>
                  <h4 style={{ margin: "0.8rem 0 0.3rem" }}>Voids & refunds</h4>
                  {r.voids_refunds.map((v, i) => (
                    <div key={i} style={{ fontSize: "0.85rem", display: "flex", justifyContent: "space-between" }}>
                      <span>#{v.order_id} {v.type}{v.reason ? `: ${v.reason}` : ""}</span><b>{tk(v.amount)}</b>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
