import { useState, useEffect, useCallback, useRef } from "react";
import { IconAlert, IconCheck, IconClose, IconEdit, IconPlus, IconShoppingBag, IconUser, IconSync } from "./Icons";

const UNITS = ["kg", "g", "ltr", "ml", "pcs", "tray", "dozen", "hali", "packet", "bottle", "can", "box", "bag", "bundle"];
const WHEN_CHIPS = ["আজ সকালে", "আজ সকাল ১০টার মধ্যে", "আজ বিকেলে", "আগামীকাল সকালে"];
const bnDigits = (v) => String(v).replace(/[0-9]/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);

const newUuid = () =>
  (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `bz-${Date.now()}-${Math.random().toString(16).slice(2)}`;

const fmtQty = (q) => (q == null ? "" : Number.isInteger(q) ? String(q) : String(Number(q.toFixed(3))));

const fmtTime = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: true });
};

const STATUS_STYLE = {
  pending: { bg: "var(--gold-light)", fg: "#92400e", label: "Waiting for approval" },
  approved: { bg: "var(--emerald-light)", fg: "var(--emerald)", label: "Approved" },
  rejected: { bg: "var(--rose-light)", fg: "var(--rose)", label: "Rejected" },
};

function StatusPill({ status, extra }) {
  const s = STATUS_STYLE[status] || STATUS_STYLE.pending;
  return (
    <span style={{ background: s.bg, color: s.fg, borderRadius: 999, padding: "0.2rem 0.7rem", fontSize: "0.78rem", fontWeight: 700, whiteSpace: "nowrap" }}>
      {extra || s.label}
    </span>
  );
}

function Banner({ kind = "error", children, onClose }) {
  const err = kind === "error";
  return (
    <div style={{ display: "flex", gap: "0.5rem", alignItems: "flex-start", padding: "0.7rem 0.9rem", borderRadius: 10, marginBottom: "1rem",
      background: err ? "var(--rose-light)" : "var(--emerald-light)", color: err ? "var(--rose)" : "var(--emerald)",
      border: `1px solid ${err ? "var(--rose-border)" : "var(--emerald-border)"}`, fontSize: "0.9rem" }}>
      {err ? <IconAlert size={16} /> : <IconCheck size={16} />}
      <div style={{ flex: 1 }}>{children}</div>
      {onClose && <button onClick={onClose} style={{ minHeight: 0, padding: 0, background: "none", border: "none", boxShadow: "none", color: "inherit" }}><IconClose size={14} /></button>}
    </div>
  );
}

function LinesByShop({ lines }) {
  const groups = {};
  lines.forEach((l) => {
    const k = l.shop_name || "No shop yet";
    (groups[k] = groups[k] || []).push(l);
  });
  return (
    <div style={{ display: "grid", gap: "0.6rem" }}>
      {Object.entries(groups).map(([shop, items]) => (
        <div key={shop} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "0.6rem 0.8rem" }}>
          <div style={{ fontWeight: 700, fontSize: "0.85rem", color: "var(--brand-primary)", marginBottom: "0.3rem" }}>{shop}</div>
          {items.map((l, i) => (
            <div key={i} style={{ fontSize: "0.9rem", display: "flex", justifyContent: "space-between", gap: "1rem" }}>
              <span>{l.name}{l.name_bn ? <span style={{ color: "var(--ink-muted)" }}> · {l.name_bn}</span> : null}</span>
              <b>{[fmtQty(l.qty), l.unit].filter(Boolean).join(" ") || "—"}</b>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/* =========================================================================
   CHEF: type the list like a WhatsApp message and submit
   ========================================================================= */
/* Speak the list instead of typing: browser speech-to-text, Bangla or English. Each pause adds a new line. */
function VoiceButton({ onText }) {
  const SR = typeof window !== "undefined" ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
  const [on, setOn] = useState(false);
  const [lang, setLang] = useState("bn-BD");
  const [err, setErr] = useState("");
  const rec = useRef(null);
  useEffect(() => () => { try { rec.current && rec.current.stop(); } catch (e) {} }, []);
  if (!SR) {
    return <small style={{ color: "var(--ink-muted)" }}>Tip: tap the 🎤 on your phone keyboard to speak the list instead of typing.</small>;
  }
  const start = () => {
    const r = new SR();
    r.lang = lang; r.continuous = true; r.interimResults = false;
    r.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) onText(e.results[i][0].transcript.trim());
      }
    };
    r.onerror = (e) => setErr(e.error === "not-allowed" || e.error === "service-not-allowed"
      ? "Allow the microphone for this site in your browser settings."
      : e.error === "no-speech" ? "" : `Voice stopped (${e.error}).`);
    r.onend = () => setOn(false);
    try { r.start(); rec.current = r; setOn(true); setErr(""); } catch (e) { setErr("Couldn't start the microphone."); }
  };
  const stop = () => { try { rec.current && rec.current.stop(); } catch (e) {} setOn(false); };
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
      <button onClick={on ? stop : start} className={on ? "primary" : ""} style={{ minHeight: 40, fontWeight: 700, background: on ? "#d93025" : undefined, borderColor: on ? "#d93025" : undefined }}>
        {on ? "⏹ Stop" : "🎤 Speak the list"}
      </button>
      {!on && (
        <select value={lang} onChange={(e) => setLang(e.target.value)} style={{ minHeight: 40 }}>
          <option value="bn-BD">বাংলা</option>
          <option value="en-US">English</option>
        </select>
      )}
      <small style={{ color: on ? "#d93025" : "var(--ink-muted)" }}>
        {on ? "Listening… say one item, pause, then the next." : err || "Say e.g. “পেঁয়াজ পাঁচ কেজি”"}
      </small>
    </div>
  );
}

export function ChefBazaarView({ token, api, me }) {
  const [text, setText] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [note, setNote] = useState("");
  const [uuid, setUuid] = useState(newUuid);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [done, setDone] = useState(null);
  const [mine, setMine] = useState([]);
  const [managerWa, setManagerWa] = useState(null);

  const load = useCallback(() => {
    api("/bazaar/requisitions?limit=20", token).then(setMine).catch(() => {});
    api("/bazaar/status", token).then((st) => setManagerWa(st.manager_wa)).catch(() => {});
  }, [api, token]);

  const alertUrl = (r) => managerWa
    ? `https://wa.me/${managerWa}?text=${encodeURIComponent(`নতুন বাজার লিস্ট #${bnDigits(r.id)} অনুমোদনের অপেক্ষায় আছে।\nপাঠিয়েছেন: ${me?.name || "শেফ"}\nমোট আইটেম: ${bnDigits(r.lines.length)}টি\n${window.location.origin}`)}`
    : null;

  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);

  const submit = async () => {
    if (!text.trim()) { setErr("Type the bazaar list first."); return; }
    setBusy(true); setErr("");
    try {
      const r = await api("/bazaar/requisitions", token, { raw_text: text, needed_by: neededBy, note, client_uuid: uuid });
      setDone(r);
      setText(""); setNote(""); setNeededBy(""); setUuid(newUuid());
      load();
    } catch (e) {
      setErr(navigator.onLine ? e.message : "No internet. Your list is still here — tap Send again when you're back online.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ maxWidth: 760, margin: "0 auto" }}>
      <div style={{ marginBottom: "1.2rem" }}>
        <h2 style={{ margin: "0 0 0.3rem", letterSpacing: "-0.02em" }}>Bazaar list</h2>
        <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.92rem" }}>
          Type it exactly like you do in WhatsApp. Bangla, English or mixed is fine. The owner approves it and sends each list to the designated shops.
        </p>
      </div>

      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
      {done && (
        <Banner kind="ok" onClose={() => setDone(null)}>
          <b>List #{done.id} sent for approval.</b> {done.lines.length} items, sorted by shop:
          <div style={{ marginTop: "0.6rem", color: "var(--ink)" }}><LinesByShop lines={done.lines} /></div>
          {alertUrl(done) && (
            <a href={alertUrl(done)} target="_blank" rel="noopener noreferrer"
              style={{ display: "flex", alignItems: "center", justifyContent: "center", marginTop: "0.7rem", minHeight: 44, borderRadius: 10, background: "#25D366", color: "white", fontWeight: 700, textDecoration: "none" }}>
              Tell the manager on WhatsApp
            </a>
          )}
        </Banner>
      )}

      <div className="card" style={{ padding: "1.1rem" }}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={9}
          placeholder={"chicken 12 kg\npeyaj 5 kg, roshun 1 kg\ndim 3 tray\nmilk 10 ltr\nbutter 2 kg"}
          style={{ width: "100%", fontSize: "1.05rem", lineHeight: 1.5, padding: "0.8rem", borderRadius: 10, border: "1.5px solid var(--line-strong)", resize: "vertical", fontFamily: "inherit", boxSizing: "border-box" }}
        />
        <div style={{ marginTop: "0.6rem" }}>
          <VoiceButton onText={(said) => setText((t) => (t && !t.endsWith("\n") ? t + "\n" : t) + said)} />
        </div>
        <div style={{ marginTop: "0.8rem" }}>
          <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--ink-muted)", marginBottom: "0.35rem" }}>Needed by (optional)</div>
          <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", marginBottom: "0.5rem" }}>
            {WHEN_CHIPS.map((c) => (
              <button key={c} onClick={() => setNeededBy(c)} className={neededBy === c ? "primary" : ""} style={{ minHeight: 32, padding: "0.25rem 0.75rem", fontSize: "0.82rem" }}>{c}</button>
            ))}
          </div>
          <input value={neededBy} onChange={(e) => setNeededBy(e.target.value)} placeholder="or type a time" style={{ width: "100%", boxSizing: "border-box" }} />
        </div>
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note for the shops (optional)" style={{ width: "100%", marginTop: "0.6rem", boxSizing: "border-box" }} />
        <button className="primary" onClick={submit} disabled={busy} style={{ width: "100%", marginTop: "0.9rem", minHeight: 50, fontSize: "1.05rem", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.5rem" }}>
          {busy ? <><IconSync size={16} /> Sorting your list…</> : <><IconShoppingBag size={18} /> Send for approval</>}
        </button>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", margin: "1.6rem 0 0.7rem" }}>
        <h3 style={{ margin: 0 }}>My recent lists</h3>
        <button onClick={load} title="Check for updates now" style={{ minHeight: 32, padding: "0.2rem 0.75rem", fontSize: "0.85rem" }}>⟳ Refresh</button>
      </div>
      {mine.length === 0 && <p style={{ color: "var(--ink-muted)" }}>No lists yet.</p>}
      <div style={{ display: "grid", gap: "0.6rem" }}>
        {mine.map((r) => {
          const shopsInList = new Set(r.lines.map((l) => l.shop_id).filter(Boolean));
          const allSent = r.status === "approved" && shopsInList.size > 0 && [...shopsInList].every((id) => r.sent_shop_ids.includes(id));
          return (
            <details key={r.id} className="card" style={{ padding: "0.8rem 1rem" }}>
              <summary style={{ cursor: "pointer", display: "flex", justifyContent: "space-between", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
                <span><b>#{r.id}</b> · {fmtTime(r.created_at)} · {r.lines.length} items</span>
                <StatusPill status={r.status} extra={allSent ? "Sent to shops" : null} />
              </summary>
              <div style={{ marginTop: "0.7rem" }}>
                {r.reject_reason && <Banner>Reason: {r.reject_reason}</Banner>}
                <LinesByShop lines={r.lines} />
              </div>
            </details>
          );
        })}
      </div>
    </div>
  );
}

/* =========================================================================
   MANAGER / OWNER: review, edit, approve, then tap-to-send per shop
   ========================================================================= */
function LineEditor({ req, shops, token, api, onChanged, onApproved }) {
  const [lines, setLines] = useState(() => req.lines.map((l) => ({ ...l, qty: l.qty ?? "" })));
  const [neededBy, setNeededBy] = useState(req.needed_by || "");
  const [note, setNote] = useState(req.note || "");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  // editing a row clears the parser's warning; a missing shop still shows
  const set = (i, k, v) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, [k]: v, flagged: false, flag_reason: null } : l)));
  const remove = (i) => setLines((ls) => ls.filter((_, j) => j !== i));
  const add = () => setLines((ls) => [...ls, { name: "", name_bn: "", qty: "", unit: "kg", shop_id: null, flagged: true, flag_reason: "New item" }]);

  const payload = () => ({
    lines: lines.filter((l) => l.name.trim()).map((l) => ({
      name: l.name.trim(),
      name_bn: (l.name_bn || "").trim() || null,
      qty: l.qty === "" || l.qty == null ? null : Number(l.qty),
      unit: l.unit || "",
      shop_id: l.shop_id ? Number(l.shop_id) : null,
    })),
    needed_by: neededBy,
    note,
  });

  const save = async () => {
    setBusy("save"); setErr("");
    try { const r = await api(`/bazaar/requisitions/${req.id}/lines`, token, payload(), "PUT"); onChanged(r); }
    catch (e) { setErr(e.message); }
    finally { setBusy(""); }
  };

  const approve = async () => {
    const p = payload();
    const noShop = p.lines.filter((l) => !l.shop_id).map((l) => l.name);
    if (noShop.length) { setErr("Pick a shop for: " + noShop.join(", ")); return; }
    setBusy("approve"); setErr("");
    try {
      await api(`/bazaar/requisitions/${req.id}/lines`, token, p, "PUT");
      const r = await api(`/bazaar/requisitions/${req.id}/approve`, token, {});
      onApproved(r);
    } catch (e) { setErr(e.message); }
    finally { setBusy(""); }
  };

  const reject = async () => {
    setBusy("reject"); setErr("");
    try { const r = await api(`/bazaar/requisitions/${req.id}/reject`, token, { reason }); onChanged(r); }
    catch (e) { setErr(e.message); }
    finally { setBusy(""); }
  };

  const flaggedCount = lines.filter((l) => l.flagged || !l.shop_id).length;

  return (
    <div className="card" style={{ padding: "1.1rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.6rem", flexWrap: "wrap", marginBottom: "0.8rem" }}>
        <div>
          <h3 style={{ margin: 0 }}>List #{req.id} <small style={{ color: "var(--ink-muted)", fontWeight: 500 }}>from {req.created_by} · {fmtTime(req.created_at)}</small></h3>
          <small style={{ color: "var(--ink-muted)" }}>{req.parser === "sorting" ? "⏳ AI is sorting this list… it updates by itself in a few seconds" : req.parser === "ai" ? "Sorted by AI (Gemini)" : "Sorted automatically (basic mode)"} · AI picks each shop from what it sells{flaggedCount ? ` · ${flaggedCount} need a look` : " · all items matched"}</small>
        </div>
      </div>

      <details style={{ marginBottom: "0.9rem" }}>
        <summary style={{ cursor: "pointer", fontSize: "0.85rem", color: "var(--ink-muted)" }}>What the chef typed</summary>
        <pre style={{ whiteSpace: "pre-wrap", background: "var(--paper-subtle)", padding: "0.7rem", borderRadius: 8, fontFamily: "inherit", fontSize: "0.9rem", margin: "0.5rem 0 0" }}>{req.raw_text}</pre>
      </details>

      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}

      <datalist id="bazaar-units">{UNITS.map((u) => <option key={u} value={u} />)}</datalist>
      <div style={{ display: "grid", gap: "0.5rem" }}>
        {lines.map((l, i) => {
          const warn = l.flagged || !l.shop_id;
          return (
            <div key={i} className="bz-line" style={{ padding: "0.45rem", borderRadius: 10, background: warn ? "var(--gold-light)" : "var(--paper-subtle)", border: warn ? "1px solid #f5c26b" : "1px solid transparent" }}>
              <input className="bz-name" value={l.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Item" title={l.original_text ? `Chef wrote: ${l.original_text}` : ""} />
              <input className="bz-bn" value={l.name_bn || ""} onChange={(e) => set(i, "name_bn", e.target.value)} placeholder="বাংলা নাম (optional)" lang="bn" />
              <input className="bz-qty" value={l.qty} onChange={(e) => set(i, "qty", e.target.value)} type="number" min="0" step="any" inputMode="decimal" placeholder="Qty" />
              <input className="bz-unit" value={l.unit} onChange={(e) => set(i, "unit", e.target.value)} list="bazaar-units" placeholder="Unit" />
              <select className="bz-shop" value={l.shop_id || ""} onChange={(e) => set(i, "shop_id", e.target.value ? Number(e.target.value) : null)}>
                <option value="">— Pick shop —</option>
                {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <button className="bz-del" onClick={() => remove(i)} title="Remove item" style={{ minHeight: 34, padding: 0 }}><IconClose size={14} /></button>
              {warn && (
                <div className="bz-why" style={{ fontSize: "0.78rem", color: "#92400e", display: "flex", alignItems: "center", gap: "0.3rem", flexWrap: "wrap" }}>
                  <IconAlert size={13} color="#92400e" />
                  <span>{l.flag_reason || [!l.shop_id && "Pick a shop"].filter(Boolean).join("; ")}{l.original_text ? ` · chef wrote "${l.original_text}"` : ""}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <button onClick={add} style={{ marginTop: "0.6rem", minHeight: 36, display: "inline-flex", alignItems: "center", gap: "0.35rem" }}><IconPlus size={14} /> Add item</button>

      <div className="bz-two" style={{ marginTop: "0.9rem" }}>
        <input value={neededBy} onChange={(e) => setNeededBy(e.target.value)} placeholder="কখন লাগবে (যেমন: আজ সকাল ১০টার মধ্যে)" />
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="দোকানের জন্য নোট (optional)" />
      </div>

      {rejecting ? (
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "1rem", flexWrap: "wrap" }}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for the chef (optional)" style={{ flex: 1, minWidth: 200 }} autoFocus />
          <button onClick={() => setRejecting(false)}>Cancel</button>
          <button className="danger-solid" onClick={reject} disabled={!!busy}>{busy === "reject" ? "Rejecting…" : "Reject list"}</button>
        </div>
      ) : (
        <div className="bz-actions" style={{ display: "flex", gap: "0.5rem", marginTop: "1rem", flexWrap: "wrap", justifyContent: "flex-end" }}>
          <button onClick={() => setRejecting(true)} disabled={!!busy}>Reject</button>
          <button onClick={save} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save changes"}</button>
          <button className="primary" onClick={approve} disabled={!!busy} style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "0.4rem" }}>
            <IconCheck size={16} /> {busy === "approve" ? "Approving…" : "Approve & send"}
          </button>
        </div>
      )}
    </div>
  );
}

/* One message per shop for every approved list not sent yet: kitchen + bar orders to the same
   shop go out together, and the same item is added up (onion 5 kg + 2 kg -> 7 kg). */
function CombinedSendPanel({ token, api, onSentChange, refreshKey }) {
  const [box, setBox] = useState(null);
  const [sent, setSent] = useState({});
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(null);

  const load = useCallback(() => {
    api("/bazaar/outbox", token).then((r) => { setBox(r); setSent({}); }).catch((e) => setErr(e.message));
  }, [api, token]);
  useEffect(() => { load(); }, [load, refreshKey]);

  const markSent = async (m) => {
    setSent((x) => ({ ...x, [m.shop_id]: true }));
    try {
      await api("/bazaar/outbox/sent", token, { shop_id: m.shop_id, requisition_ids: m.requisition_ids });
      onSentChange && onSentChange();
    } catch (e) { setErr(e.message); }
  };
  const copy = async (m) => {
    try { await navigator.clipboard.writeText(m.text); setCopied(m.shop_id); setTimeout(() => setCopied(null), 1500); } catch (e) {}
  };

  if (err) return <Banner onClose={() => { setErr(""); load(); }}>{err}</Banner>;
  if (!box) return <p style={{ color: "var(--ink-muted)" }}>Loading…</p>;
  if (box.shops.length === 0) return <p style={{ color: "var(--ink-muted)" }}>Everything approved has been sent. ✓</p>;
  const left = box.shops.filter((m) => !sent[m.shop_id]).length;

  return (
    <div className="card" style={{ padding: "1.1rem" }}>
      <h3 style={{ margin: "0 0 0.25rem" }}>Send to shops — combined</h3>
      <p style={{ margin: "0 0 1rem", color: "var(--ink-muted)", fontSize: "0.88rem" }}>
        All approved lists (kitchen, bar…) are merged: <b>one message per shop</b>, and the same item is added up.
        Tap the green button, press <b>Send</b> in WhatsApp, come back.
        {left ? ` ${left} shop${left > 1 ? "s" : ""} left.` : " All shops done ✓"}
      </p>
      {box.manager_copy && (
        <a href={box.manager_copy.wa_url} target="_blank" rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", marginBottom: "1rem", padding: "0.45rem 0.9rem", borderRadius: 10, border: "1.5px solid #25D366", color: "#128C7E", fontWeight: 700, textDecoration: "none", fontSize: "0.88rem" }}>
          Send the full combined list to my WhatsApp
        </a>
      )}
      <div style={{ display: "grid", gap: "0.8rem", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))" }}>
        {box.shops.map((m) => {
          const done = sent[m.shop_id];
          return (
            <div key={m.shop_id} style={{ border: `1.5px solid ${done ? "var(--emerald-border)" : "var(--line)"}`, borderRadius: 12, padding: "0.8rem", background: done ? "var(--emerald-light)" : "white", minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
                <b>{m.shop_name}</b>
                <small style={{ color: "var(--ink-muted)" }}>{m.item_count} items</small>
              </div>
              <small style={{ color: "var(--ink-muted)" }}>
                From {m.sources.map((x) => `#${x.id}${x.created_by ? ` (${x.created_by})` : ""}`).join(" + ")}
              </small>
              <pre className="bz-preview" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "0.82rem", background: "var(--paper-subtle)", borderRadius: 8, padding: "0.55rem", maxHeight: 200, overflow: "auto" }}>{m.text}</pre>
              <a href={m.wa_url} target="_blank" rel="noopener noreferrer" onClick={() => markSent(m)}
                style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.45rem", minHeight: 44, borderRadius: 10, background: "#25D366", color: "white", fontWeight: 700, textDecoration: "none" }}>
                {done ? "✓ Sent · send again" : "Send on WhatsApp"}
              </a>
              <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.4rem", fontSize: "0.78rem", color: "var(--ink-muted)" }}>
                <span>{m.phone}</span>
                <button onClick={() => copy(m)} style={{ minHeight: 0, padding: "0.1rem 0.5rem", fontSize: "0.78rem" }}>{copied === m.shop_id ? "Copied" : "Copy text"}</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SendPanel({ req, token, api, onSentChange }) {
  const [msgs, setMsgs] = useState(null);
  const [copyForMe, setCopyForMe] = useState(null);
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(null);

  const load = useCallback(() => {
    api(`/bazaar/requisitions/${req.id}/messages`, token)
      .then((res) => { setMsgs(res.shops); setCopyForMe(res.manager_copy); })
      .catch((e) => setErr(e.message));
  }, [api, token, req.id]);
  useEffect(() => { load(); }, [load]);

  const markSent = async (shopId) => {
    try {
      await api(`/bazaar/requisitions/${req.id}/sent`, token, { shop_id: shopId });
      setMsgs((ms) => ms.map((m) => (m.shop_id === shopId ? { ...m, sent_at: new Date().toISOString() } : m)));
      onSentChange && onSentChange();
    } catch (e) { setErr(e.message); }
  };

  const copy = async (m) => {
    try { await navigator.clipboard.writeText(m.text); setCopied(m.shop_id); setTimeout(() => setCopied(null), 1500); } catch (e) {}
  };

  if (err) return <Banner>{err}</Banner>;
  if (!msgs) return <p style={{ color: "var(--ink-muted)" }}>Loading messages…</p>;
  const left = msgs.filter((m) => !m.sent_at).length;

  return (
    <div className="card" style={{ padding: "1.1rem" }}>
      <h3 style={{ margin: "0 0 0.25rem" }}>Send list #{req.id} to shops</h3>
      <p style={{ margin: "0 0 1rem", color: "var(--ink-muted)", fontSize: "0.88rem" }}>
        Tap a green button: your WhatsApp opens with that shop's order already typed (in Bangla where a Bangla name is set). Press <b>Send</b> in WhatsApp, then come back here.
        {left ? ` ${left} shop${left > 1 ? "s" : ""} left.` : " All shops done ✓"}
      </p>
      {copyForMe ? (
        <a href={copyForMe.wa_url} target="_blank" rel="noopener noreferrer"
          style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", marginBottom: "1rem", padding: "0.45rem 0.9rem", borderRadius: 10, border: "1.5px solid #25D366", color: "#128C7E", fontWeight: 700, textDecoration: "none", fontSize: "0.88rem" }}>
          Send the full list to my WhatsApp ({copyForMe.phone})
        </a>
      ) : (
        <p style={{ margin: "0 0 1rem", fontSize: "0.82rem", color: "var(--ink-muted)" }}>Tip: add your own WhatsApp number in the Settings tab to get a full copy of each list.</p>
      )}
      <div style={{ display: "grid", gap: "0.8rem", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 260px), 1fr))" }}>
        {msgs.map((m) => (
          <div key={m.shop_id} style={{ border: `1.5px solid ${m.sent_at ? "var(--emerald-border)" : "var(--line)"}`, borderRadius: 12, padding: "0.8rem", background: m.sent_at ? "var(--emerald-light)" : "white" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "0.5rem" }}>
              <b>{m.shop_name}</b>
              <small style={{ color: "var(--ink-muted)" }}>{m.item_count} items</small>
            </div>
            <pre className="bz-preview" style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "0.82rem", background: "var(--paper-subtle)", borderRadius: 8, padding: "0.55rem", maxHeight: 180, overflow: "auto" }}>{m.text}</pre>
            <a href={m.wa_url} target="_blank" rel="noopener noreferrer" onClick={() => markSent(m.shop_id)}
              style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "0.45rem", minHeight: 44, borderRadius: 10, background: "#25D366", color: "white", fontWeight: 700, textDecoration: "none" }}>
              {m.sent_at ? "✓ Sent · send again" : "Send on WhatsApp"}
            </a>
            <div style={{ display: "flex", justifyContent: "space-between", marginTop: "0.4rem", fontSize: "0.78rem", color: "var(--ink-muted)" }}>
              <span>{m.phone}</span>
              <button onClick={() => copy(m)} style={{ minHeight: 0, padding: "0.1rem 0.5rem", fontSize: "0.78rem" }}>{copied === m.shop_id ? "Copied" : "Copy text"}</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ShopsTab({ token, api }) {
  const empty = { name: "", phone: "", sells: "", active: true, sort_order: 0 };
  const [shops, setShops] = useState([]);
  const [form, setForm] = useState(empty);
  const [editId, setEditId] = useState(null);
  const [err, setErr] = useState("");

  const load = useCallback(() => { api("/bazaar/shops?include_inactive=true", token).then(setShops).catch((e) => setErr(e.message)); }, [api, token]);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setErr("");
    try {
      if (editId) await api(`/bazaar/shops/${editId}`, token, form, "PUT");
      else await api("/bazaar/shops", token, form);
      setForm(empty); setEditId(null); load();
    } catch (e) { setErr(e.message); }
  };
  const toggle = async (s) => {
    try { await api(`/bazaar/shops/${s.id}`, token, { ...s, active: !s.active }, "PUT"); load(); } catch (e) { setErr(e.message); }
  };

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <div className="card" style={{ padding: "1.1rem" }}>
        <h3 style={{ margin: "0 0 0.3rem" }}>{editId ? "Edit shop" : "Add a shop"}</h3>
        <p style={{ margin: "0 0 0.8rem", color: "var(--ink-muted)", fontSize: "0.86rem" }}>
          "What they sell" helps the AI pick the right shop. After you approve a few lists, the system also remembers each item's shop on its own.
        </p>
        {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
        <div className="bz-two">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Shop name (e.g. Mudi Bazar)" />
          <input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="WhatsApp number (01XXXXXXXXX)" inputMode="tel" />
          <input value={form.sells} onChange={(e) => setForm({ ...form, sells: e.target.value })} placeholder="What they sell, e.g. vegetables, fruits / meat, chicken / rice, dal, oil, spices. The AI uses this to pick the shop" style={{ gridColumn: "1 / -1" }} />
        </div>
        <div style={{ display: "flex", gap: "0.5rem", justifyContent: "flex-end", marginTop: "0.7rem" }}>
          {editId && <button onClick={() => { setForm(empty); setEditId(null); }}>Cancel</button>}
          <button className="primary" onClick={save} disabled={!form.name.trim() || !form.phone.trim()}>{editId ? "Save shop" : "Add shop"}</button>
        </div>
      </div>

      <div style={{ display: "grid", gap: "0.5rem" }}>
        {shops.length === 0 && <p style={{ color: "var(--ink-muted)" }}>No shops yet. Add Mudi Bazar, Vegetables, Chicken and the others above.</p>}
        {shops.map((s) => (
          <div key={s.id} className="card" style={{ padding: "0.8rem 1rem", display: "flex", gap: "0.8rem", alignItems: "center", flexWrap: "wrap", opacity: s.active ? 1 : 0.55 }}>
            <div style={{ flex: 1, minWidth: 200 }}>
              <b>{s.name}</b> {!s.active && <small>(off)</small>}
              <div style={{ fontSize: "0.85rem", color: "var(--ink-muted)" }}>{s.phone} · {s.sells || "no items listed"}</div>
            </div>
            <button onClick={() => { setForm({ name: s.name, phone: s.phone, sells: s.sells, active: s.active, sort_order: s.sort_order }); setEditId(s.id); window.scrollTo({ top: 0, behavior: "smooth" }); }}
              style={{ minHeight: 34, display: "inline-flex", alignItems: "center", gap: "0.3rem" }}><IconEdit size={14} /> Edit</button>
            <button onClick={() => toggle(s)} style={{ minHeight: 34 }}>{s.active ? "Turn off" : "Turn on"}</button>
          </div>
        ))}
      </div>
    </div>
  );
}

const b64ToBytes = (b64) => {
  const s = atob((b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
const swReady = () => Promise.race([
  navigator.serviceWorker.ready,
  new Promise((_, no) => setTimeout(() => no(new Error("The app's background service isn't running. Reload the page and try again.")), 8000)),
]);

/* Phone notification when a chef sends a list (Web Push). */
export function PhoneAlerts({ token, api, title = "🔔 Phone alerts for new lists", hint = "Get a notification on this phone or computer the moment a chef sends a bazaar list. Turn it on separately on each device you use." }) {
  const supported = typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const isIOS = typeof navigator !== "undefined" && /iPhone|iPad|iPod/.test(navigator.userAgent);
  const [state, setState] = useState(supported ? "checking" : "unsupported");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!supported) return;
    if (Notification.permission === "denied") { setState("blocked"); return; }
    swReady().then((reg) => reg.pushManager.getSubscription()).then((sub) => setState(sub ? "on" : "off")).catch(() => setState("off"));
  }, [supported]);

  const turnOn = async () => {
    setErr(""); setBusy(true);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { setState(perm === "denied" ? "blocked" : "off"); return; }
      const { public_key } = await api("/bazaar/push/key", token);
      const reg = await swReady();
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(public_key) });
      await api("/bazaar/push/subscribe", token, sub.toJSON());
      setState("on");
      await api("/bazaar/push/test", token, {}).catch((e) => setErr(e.message));
    } catch (e) {
      setErr(e.message || "Couldn't turn on alerts on this device.");
    } finally { setBusy(false); }
  };
  const turnOff = async () => {
    setErr(""); setBusy(true);
    try {
      const reg = await swReady();
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await api("/bazaar/push/unsubscribe", token, sub.toJSON()).catch(() => {}); await sub.unsubscribe(); }
      setState("off");
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  return (
    <div style={{ marginTop: "1.2rem", paddingTop: "1rem", borderTop: "1px solid var(--line)" }}>
      <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 700 }}>{title}</label>
      <small style={{ color: "var(--ink-muted)" }}>{hint}</small>
      {err && <div style={{ marginTop: "0.5rem" }}><Banner onClose={() => setErr("")}>{err}</Banner></div>}
      <div style={{ display: "flex", alignItems: "center", gap: "0.6rem", marginTop: "0.6rem", flexWrap: "wrap" }}>
        {state === "on" && <><span className="status-badge online">On for this device</span><button onClick={turnOff} disabled={busy}>Turn off</button><button onClick={() => api("/bazaar/push/test", token, {}).catch((e) => setErr(e.message))} disabled={busy}>Send a test</button></>}
        {state === "off" && <button className="primary" onClick={turnOn} disabled={busy}>{busy ? "Turning on…" : "Turn on alerts on this device"}</button>}
        {state === "checking" && <small>Checking…</small>}
        {state === "blocked" && <small style={{ color: "#b3261e" }}>Notifications are blocked for this site. Allow them in your browser's site settings, then reload.</small>}
        {state === "unsupported" && <small style={{ color: "var(--ink-muted)" }}>{isIOS ? "On iPhone: open this site in Safari, tap Share → Add to Home Screen, open it from the Home Screen, then turn alerts on here." : "This browser can't show notifications. Use Chrome on Android or a desktop browser."}</small>}
      </div>
    </div>
  );
}

/* Learning stage: first N days every guessed shop is highlighted for the owner to confirm. */
function LearningSettings({ form, setForm, learning }) {
  return (
    <div style={{ marginTop: "1.2rem", paddingTop: "1rem", borderTop: "1px solid var(--line)" }}>
      <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 700 }}>🧠 Shop learning stage</label>
      <small style={{ color: "var(--ink-muted)" }}>
        For the first days, every shop the AI guesses is highlighted so you confirm it. Each item you approve is remembered and goes to the same shop automatically after that.
      </small>
      {learning && (
        <div style={{ margin: "0.5rem 0", fontSize: "0.9rem" }}>
          {learning.active ? <>Learning: <b>day {learning.day} of {learning.days}</b></> : <>Learning stage finished — only new or unusual items are highlighted.</>} · <b>{learning.learned_items}</b> items learned
        </div>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <span style={{ fontSize: "0.88rem" }}>Length (days)</span>
        <input type="number" min={0} max={365} value={form.learning_days} onChange={(e) => setForm({ ...form, learning_days: e.target.value })} style={{ width: 90 }} />
        <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.88rem" }}>
          <input type="checkbox" checked={form.restart_learning} onChange={(e) => setForm({ ...form, restart_learning: e.target.checked })} /> Restart from today
        </label>
      </div>
    </div>
  );
}

function SettingsTab({ token, api }) {
  const [form, setForm] = useState(null);
  const [learning, setLearning] = useState(null);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  useEffect(() => {
    api("/bazaar/settings", token)
      .then((st) => { setLearning(st.learning); setForm({ manager_phone: st.manager_phone || "", business_name_bn: st.business_name_bn || "", learning_days: st.learning ? st.learning.days : 30, restart_learning: false }); })
      .catch((e) => setErr(e.message));
  }, [api, token]);

  const save = async () => {
    setErr(""); setOk("");
    try {
      const days = parseInt(form.learning_days, 10);
      const r = await api("/bazaar/settings", token, { ...form, learning_days: Number.isFinite(days) ? days : null }, "PUT");
      setLearning(r.learning); setForm({ ...form, restart_learning: false }); setOk("Saved.");
    } catch (e) { setErr(e.message); }
  };

  if (!form) return err ? <Banner>{err}</Banner> : null;
  return (
    <div className="card" style={{ padding: "1.1rem", maxWidth: 640 }}>
      <h3 style={{ margin: "0 0 0.3rem" }}>Settings</h3>
      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
      {ok && <Banner kind="ok" onClose={() => setOk("")}>{ok}</Banner>}
      <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 700, marginTop: "0.6rem" }}>Purchase manager's WhatsApp (your number)</label>
      <small style={{ color: "var(--ink-muted)" }}>Chefs get a button to tell you when they send a list, and you can send yourself a full copy.</small>
      <input value={form.manager_phone} onChange={(e) => setForm({ ...form, manager_phone: e.target.value })} placeholder="01XXXXXXXXX" inputMode="tel" style={{ width: "100%", boxSizing: "border-box", marginTop: "0.35rem" }} />
      <label style={{ display: "block", fontSize: "0.85rem", fontWeight: 700, marginTop: "0.9rem" }}>Business name in Bangla</label>
      <small style={{ color: "var(--ink-muted)" }}>The heading of every shop message.</small>
      <input value={form.business_name_bn} onChange={(e) => setForm({ ...form, business_name_bn: e.target.value })} placeholder="ক্রাউন কফি" lang="bn" style={{ width: "100%", boxSizing: "border-box", marginTop: "0.35rem" }} />
      <LearningSettings form={form} setForm={setForm} learning={learning} />
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "0.9rem" }}>
        <button className="primary" onClick={save}>Save settings</button>
      </div>
      <PhoneAlerts token={token} api={api} />
    </div>
  );
}

function ChefsTab({ token, api, isOwner }) {
  const [chefs, setChefs] = useState([]);
  const [form, setForm] = useState({ name: "", password: "" });
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");

  const load = useCallback(() => { api("/bazaar/chefs", token).then(setChefs).catch((e) => setErr(e.message)); }, [api, token]);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    setErr(""); setOk("");
    try {
      const c = await api("/bazaar/chefs", token, form);
      setOk(`${c.name} can now log in with the password you set.`);
      setForm({ name: "", password: "" }); load();
    } catch (e) { setErr(e.message); }
  };

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {isOwner && (
        <div className="card" style={{ padding: "1.1rem" }}>
          <h3 style={{ margin: "0 0 0.3rem" }}>Add a chef login</h3>
          <p style={{ margin: "0 0 0.8rem", color: "var(--ink-muted)", fontSize: "0.86rem" }}>The chef logs in with just this password. Chefs only see the bazaar list page: no sales, reports or stock. Each person needs a different password.</p>
          {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
          {ok && <Banner kind="ok" onClose={() => setOk("")}>{ok}</Banner>}
          <div className="bz-two">
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Chef name" />
            <input value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="Password / PIN (min 4)" type="password" autoComplete="new-password" />
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "0.7rem" }}>
            <button className="primary" onClick={add} disabled={!form.name || form.password.length < 4}>Add chef</button>
          </div>
        </div>
      )}
      <div style={{ display: "grid", gap: "0.5rem" }}>
        {chefs.length === 0 && <p style={{ color: "var(--ink-muted)" }}>No chef logins yet.</p>}
        {chefs.map((c) => (
          <div key={c.id} className="card" style={{ padding: "0.7rem 1rem", display: "flex", gap: "0.6rem", alignItems: "center" }}>
            <IconUser size={16} /> <b>{c.name}</b> <small style={{ color: "var(--ink-muted)" }}>Employee ID {c.emp_id}</small>
          </div>
        ))}
      </div>
    </div>
  );
}

export function BazaarManagerView({ token, api, me, onPendingChange }) {
  const [tab, setTab] = useState("pending");
  const [reqs, setReqs] = useState([]);
  const [shops, setShops] = useState([]);
  const [status, setStatus] = useState({ ai_enabled: false, pending: 0, shops: 0 });
  const [openId, setOpenId] = useState(null);
  const [sendId, setSendId] = useState(null);
  const [toast, setToast] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const [r, s, st] = await Promise.all([
        api("/bazaar/requisitions?limit=60", token),
        api("/bazaar/shops", token),
        api("/bazaar/status", token),
      ]);
      setReqs(r); setShops(s); setStatus(st);
      onPendingChange && onPendingChange(st.pending || 0);
    } catch (e) {}
  }, [api, token, onPendingChange]);

  // check every 4 s while the AI is still sorting a list, otherwise every 20 s
  const sorting = reqs.some((r) => r.parser === "sorting");
  useEffect(() => { load(); const t = setInterval(load, sorting ? 4000 : 20000); return () => clearInterval(t); }, [load, sorting]);

  const pending = reqs.filter((r) => r.status === "pending");
  const unsent = (r) => {
    const ids = new Set(r.lines.map((l) => l.shop_id).filter(Boolean));
    return [...ids].filter((id) => !r.sent_shop_ids.includes(id)).length;
  };
  const toSend = reqs.filter((r) => r.status === "approved" && unsent(r) > 0);
  const history = reqs.filter((r) => r.status !== "pending" && !(r.status === "approved" && unsent(r) > 0));

  const replaceReq = (r) => setReqs((rs) => rs.map((x) => (x.id === r.id ? r : x)));

  const tabBtn = (k, label, n) => (
    <button className={tab === k ? "active" : ""} onClick={() => { setTab(k); setOpenId(null); setSendId(null); load(); }}>
      {label}{n ? <span style={{ marginLeft: 6, background: "var(--rose)", color: "white", borderRadius: 999, padding: "0 0.45rem", fontSize: "0.75rem" }}>{n}</span> : null}
    </button>
  );

  const removeReq = async (r) => {
    const sent = r.sent_shop_ids && r.sent_shop_ids.length;
    if (!window.confirm(`Delete list #${r.id} (${r.lines.length} items from ${r.created_by || "chef"})?${sent ? "\nIt was already sent to shops on WhatsApp; deleting won't unsend it." : ""}\nThis can't be undone.`)) return;
    try {
      await api(`/bazaar/requisitions/${r.id}`, token, null, "DELETE");
      setReqs((rs) => rs.filter((x) => x.id !== r.id));
      setOpenId(null); setSendId(null);
      setToast(`List #${r.id} deleted.`);
      load();
    } catch (e) { setToast(""); window.alert(e.message); }
  };

  const reqRow = (r, onOpen, right) => (
    <div key={r.id} style={{ display: "flex", gap: "0.4rem", alignItems: "stretch" }}>
    <button className="card" onClick={onOpen}
      style={{ textAlign: "left", padding: "0.8rem 1rem", display: "flex", justifyContent: "space-between", gap: "0.8rem", alignItems: "center", flexWrap: "wrap", flex: 1, minWidth: 0 }}>
      <span>
        <b>#{r.id}</b> · {r.created_by} · {fmtTime(r.created_at)}
        <div style={{ fontSize: "0.82rem", color: "var(--ink-muted)", marginTop: 2 }}>
          {r.lines.length} items · {[...new Set(r.lines.map((l) => l.shop_name).filter(Boolean))].join(", ") || "no shops yet"}
          {r.needed_by ? ` · needed ${r.needed_by}` : ""}
        </div>
      </span>
      {right}
    </button>
    <button onClick={() => removeReq(r)} title={`Delete list #${r.id}`} aria-label={`Delete list #${r.id}`}
      style={{ minWidth: 44, padding: "0 0.6rem", color: "#b3261e", borderColor: "var(--line)" }}>🗑</button>
    </div>
  );

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.6rem", marginBottom: "1rem" }}>
        <div>
          <h2 style={{ margin: "0 0 0.25rem", letterSpacing: "-0.02em" }}>Bazaar approvals</h2>
          <p style={{ margin: 0, color: "var(--ink-muted)", fontSize: "0.9rem" }}>Chef lists arrive here sorted by shop. Check, edit, approve, then send each shop its part on WhatsApp.</p>
        </div>
        <div className="bz-head-badges" style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap", alignItems: "center" }}>
        <button onClick={async () => { setRefreshing(true); await load(); setTimeout(() => setRefreshing(false), 400); }} disabled={refreshing}
          title="Check for new lists now" style={{ minHeight: 32, padding: "0.2rem 0.75rem", fontSize: "0.85rem" }}>
          {refreshing ? "Refreshing…" : "⟳ Refresh"}
        </button>
        {status.learning && status.learning.active && (
          <span className="status-badge" title="Every guessed shop is highlighted for you to confirm. Change it in Settings.">🧠 Learning shops · day {status.learning.day}/{status.learning.days} · {status.learning.learned_items} learned</span>
        )}
        <span className={`status-badge ${status.ai_enabled ? "online" : "offline"}`} title={status.ai_enabled ? "Sorting with Google Gemini" : "Set GEMINI_API_KEY on the server to turn on the AI"}>
          {status.ai_enabled ? "AI sorting on" : "AI off · basic sorting"}
        </span>
        </div>
      </div>

      {toast && <Banner kind="ok" onClose={() => setToast("")}>{toast}</Banner>}
      {status.ai_enabled && status.ai_error && (
        <Banner>The AI couldn't sort the last list, so basic sorting was used. Reason: <code>{status.ai_error}</code></Banner>
      )}
      {status.shops === 0 && tab !== "shops" && (
        <Banner>No shops yet. Open the <b>Shops</b> tab and add your shops with their WhatsApp numbers first.</Banner>
      )}

      <div className="nav-tabs bz-tabs">
        {tabBtn("pending", "To approve", pending.length)}
        {tabBtn("send", "To send", toSend.length)}
        {tabBtn("history", "History")}
        {tabBtn("shops", "Shops")}
        {tabBtn("chefs", "Chefs")}
        {tabBtn("settings", "Settings")}
        {tabBtn("new", "+ New list")}
      </div>

      {tab === "pending" && (
        openId && pending.find((r) => r.id === openId) ? (
          <div>
            <button onClick={() => setOpenId(null)} style={{ marginBottom: "0.8rem" }}>← All lists</button>
            <LineEditor
              key={`${openId}-${pending.find((r) => r.id === openId).parser === "sorting"}`}
              req={pending.find((r) => r.id === openId)}
              shops={shops}
              token={token}
              api={api}
              onChanged={(r) => { replaceReq(r); if (r.status === "rejected") { setOpenId(null); setToast(`List #${r.id} rejected.`); load(); } }}
              onApproved={(r) => { replaceReq(r); setOpenId(null); setTab("send"); setSendId(null); setToast(`List #${r.id} approved. Its items are merged into the shop messages below.`); load(); }}
            />
          </div>
        ) : (
          <div style={{ display: "grid", gap: "0.5rem" }}>
            {pending.length === 0 && <p style={{ color: "var(--ink-muted)" }}>Nothing waiting. New chef lists show up here automatically.</p>}
            {pending.map((r) => {
              const issues = r.lines.filter((l) => l.flagged || !l.shop_id).length;
              return reqRow(r, () => setOpenId(r.id), issues ? <StatusPill status="pending" extra={`${issues} to check`} /> : <StatusPill status="approved" extra="Ready" />);
            })}
          </div>
        )
      )}

      {tab === "send" && (
        sendId && reqs.find((r) => r.id === sendId) ? (
          <div>
            <button onClick={() => { setSendId(null); load(); }} style={{ marginBottom: "0.8rem" }}>← All lists</button>
            <SendPanel req={reqs.find((r) => r.id === sendId)} token={token} api={api} onSentChange={load} />
          </div>
        ) : (
          <div style={{ display: "grid", gap: "0.5rem" }}>
            <CombinedSendPanel token={token} api={api} onSentChange={load} />
            {toSend.length > 0 && (
              <details style={{ marginTop: "0.6rem" }}>
                <summary style={{ cursor: "pointer", fontSize: "0.88rem", color: "var(--ink-muted)" }}>Or send one list at a time ({toSend.length})</summary>
                <div style={{ display: "grid", gap: "0.5rem", marginTop: "0.6rem" }}>
                  {toSend.map((r) => reqRow(r, () => setSendId(r.id), <StatusPill status="pending" extra={`${unsent(r)} shop${unsent(r) > 1 ? "s" : ""} left`} />))}
                </div>
              </details>
            )}
          </div>
        )
      )}

      {tab === "history" && (
        sendId && reqs.find((r) => r.id === sendId) ? (
          <div>
            <button onClick={() => setSendId(null)} style={{ marginBottom: "0.8rem" }}>← History</button>
            <SendPanel req={reqs.find((r) => r.id === sendId)} token={token} api={api} onSentChange={load} />
          </div>
        ) : (
          <div style={{ display: "grid", gap: "0.5rem" }}>
            {history.length === 0 && <p style={{ color: "var(--ink-muted)" }}>No finished lists yet.</p>}
            {history.map((r) => reqRow(r, () => (r.status === "approved" ? setSendId(r.id) : null),
              <StatusPill status={r.status} extra={r.status === "approved" ? "Sent to shops" : null} />))}
          </div>
        )
      )}

      {tab === "shops" && <ShopsTab token={token} api={api} />}
      {tab === "chefs" && <ChefsTab token={token} api={api} isOwner={me.role === "owner"} />}
      {tab === "settings" && <SettingsTab token={token} api={api} />}
      {tab === "new" && <ChefBazaarView token={token} api={api} me={me} />}
    </div>
  );
}
