import { useState, useEffect, useRef, useCallback } from "react";
import { IconAlert, IconCheck, IconClose, IconCamera, IconSync, IconPlus } from "./Icons";
import { PhoneAlerts } from "./BazaarSuite";

/* CCTV: live table status from the café cameras.
   A small agent on a café computer counts people inside each table outline; the server turns that into
   free / occupied / needs cleaning. This screen shows it, lets staff mark a table cleaned, and lets the
   owner connect cameras and draw the table outlines. */

const STATE = {
  free: { label: "Free", fg: "#047857", bg: "#ecfdf5", border: "#34d399", stroke: "#10b981" },
  occupied: { label: "Occupied", fg: "#b91c1c", bg: "#fef2f2", border: "#f87171", stroke: "#ef4444" },
  dirty: { label: "Needs cleaning", fg: "#b45309", bg: "#fffbeb", border: "#fbbf24", stroke: "#f59e0b" },
};

const fmtDur = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (h) return `${h} h ${m} min`;
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
};
const fmtMin = (v) => (v == null ? "—" : v >= 60 ? `${Math.floor(v / 60)} h ${Math.round(v % 60)} min` : `${Math.round(v)} min`);
const todayDhaka = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);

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

/* Server clock offset, so timers tick right even if this device's clock is off. */
function useBoard(token, api) {
  const [board, setBoard] = useState(null);
  const [err, setErr] = useState("");
  const [offset, setOffset] = useState(0);
  const load = useCallback(async () => {
    try {
      const b = await api("/cctv/board", token);
      setOffset(new Date(b.server_now).getTime() - Date.now());
      setBoard(b);
      setErr("");
    } catch (e) { setErr(e.message); }
  }, [token, api]);
  useEffect(() => {
    load();
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [load]);
  return { board, err, load, offset };
}

function useNow(offset) {
  const [t, setT] = useState(Date.now() + offset);
  useEffect(() => {
    const id = setInterval(() => setT(Date.now() + offset), 1000);
    return () => clearInterval(id);
  }, [offset]);
  return t;
}

/* The camera's latest picture (needs the login header, so it's fetched as a blob). */
function useSnapshot(token, camera) {
  const [url, setUrl] = useState(null);
  const key = camera && camera.has_snapshot ? `${camera.id}@${camera.snapshot_at}` : null;
  useEffect(() => {
    if (!key) { setUrl(null); return; }
    // A data: URL, not a blob: URL: the site's Content-Security-Policy allows data: images only.
    let live = true;
    fetch(`/api/cctv/cameras/${camera.id}/snapshot`, { headers: { Authorization: "Bearer " + token } })
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => {
        if (!b || !live) return;
        const fr = new FileReader();
        fr.onload = () => { if (live) setUrl(fr.result); };
        fr.readAsDataURL(b);
      })
      .catch(() => {});
    return () => { live = false; };
  }, [key, token]); // eslint-disable-line react-hooks/exhaustive-deps
  return url;
}

/* Picture with the table outlines drawn on top, coloured by state (like the reel). */
function CameraPicture({ token, camera, tables, nowMs, draft, onPoint, highlightId }) {
  const url = useSnapshot(token, camera);
  const ref = useRef(null);
  const click = (e) => {
    if (!onPoint) return;
    const r = ref.current.getBoundingClientRect();
    onPoint([+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)]);
  };
  return (
    <div ref={ref} onClick={click}
      style={{ position: "relative", width: "100%", aspectRatio: "16 / 9", borderRadius: 12, overflow: "hidden", background: "#0f172a",
        cursor: onPoint ? "crosshair" : "default", userSelect: "none" }}>
      {url
        ? <img src={url} alt={`${camera.name} camera`} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "fill" }} draggable={false} />
        : <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", color: "#94a3b8", fontSize: "0.9rem", textAlign: "center", padding: "1rem" }}>
            No picture from this camera yet. It appears about 15 seconds after the café computer starts the agent.{onPoint ? " You can still draw outlines now." : ""}
          </div>}
      <svg viewBox="0 0 1000 562.5" preserveAspectRatio="none" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }}>
        {tables.map((t) => {
          const s = STATE[t.state] || STATE.free;
          const pts = t.polygon.map(([x, y]) => `${x * 1000},${y * 562.5}`).join(" ");
          const minX = Math.min(...t.polygon.map((p) => p[0])) * 1000, minY = Math.min(...t.polygon.map((p) => p[1])) * 562.5;
          const since = nowMs - new Date(t.state_since).getTime();
          const text = t.state === "free" ? `${t.label} · Free` : t.state === "occupied" ? `${t.label} · ${t.guests} · ${fmtDur(since)}` : `${t.label} · Dirty ${fmtDur(since)}`;
          const dim = highlightId != null && highlightId !== t.id;
          return (
            <g key={t.id} opacity={dim ? 0.35 : 1}>
              <polygon points={pts} fill={s.stroke} fillOpacity="0.18" stroke={s.stroke} strokeWidth="4" />
              <rect x={minX} y={Math.max(0, minY - 30)} width={text.length * 10.5 + 16} height="28" rx="6" fill="rgba(15,23,42,0.85)" />
              <text x={minX + 8} y={Math.max(0, minY - 30) + 20} fill={s.stroke} fontSize="18" fontWeight="700" fontFamily="system-ui, sans-serif">{text}</text>
            </g>
          );
        })}
        {draft && draft.length > 0 && (
          <g>
            <polyline points={draft.map(([x, y]) => `${x * 1000},${y * 562.5}`).join(" ")} fill="rgba(99,102,241,0.2)" stroke="#818cf8" strokeWidth="4" strokeDasharray="10 6" />
            {draft.map(([x, y], i) => <circle key={i} cx={x * 1000} cy={y * 562.5} r={i === 0 ? 9 : 6} fill={i === 0 ? "#facc15" : "#818cf8"} stroke="white" strokeWidth="2" />)}
          </g>
        )}
      </svg>
      <div style={{ position: "absolute", top: 8, left: 8, display: "flex", gap: 6, alignItems: "center" }}>
        <span style={{ background: "rgba(15,23,42,0.8)", color: "white", borderRadius: 999, padding: "0.15rem 0.6rem", fontSize: "0.78rem", fontWeight: 700 }}>
          <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 99, background: camera.online ? "#22c55e" : "#ef4444", marginRight: 6 }} />
          {camera.name}{camera.online ? ` · ${camera.people_now} people` : " · offline"}
        </span>
      </div>
    </div>
  );
}

function TableCard({ t, nowMs, onFree, busy }) {
  const s = STATE[t.state] || STATE.free;
  const since = nowMs - new Date(t.state_since).getTime();
  const warn = t.late_clean || t.long_stay;
  return (
    <div style={{ border: `2px solid ${s.border}`, background: s.bg, borderRadius: 14, padding: "0.8rem 0.9rem", display: "flex", flexDirection: "column", gap: 4,
      boxShadow: t.late_clean ? "0 0 0 3px rgba(245,158,11,0.35)" : "none" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
        <b style={{ fontSize: "1.05rem" }}>{t.label}</b>
        <span style={{ color: s.fg, fontWeight: 800, fontSize: "0.78rem", textTransform: "uppercase", letterSpacing: "0.03em" }}>{s.label}</span>
      </div>
      {t.state === "occupied" && <div style={{ fontSize: "0.92rem" }}>{t.guests} guest{t.guests === 1 ? "" : "s"}{t.maybe_leaving ? <span style={{ color: "var(--ink-muted)" }}> · maybe leaving</span> : null}</div>}
      {t.state !== "free" && <div style={{ fontVariantNumeric: "tabular-nums", fontWeight: 800, fontSize: "1.35rem", color: warn ? s.fg : "var(--ink)" }}>{fmtDur(since)}</div>}
      {t.state === "free" && <div style={{ fontSize: "0.85rem", color: "var(--ink-muted)" }}>{t.seats} seats · free {fmtDur(since)}</div>}
      {t.long_stay && <small style={{ color: s.fg, fontWeight: 700 }}>Long stay</small>}
      {t.late_clean && <small style={{ color: s.fg, fontWeight: 700 }}>Waiting too long. Please clean.</small>}
      {t.state === "dirty" && <button className="primary" disabled={busy} onClick={() => onFree(t)} style={{ marginTop: 4 }}>✓ Cleaned</button>}
      {t.state === "occupied" && <button disabled={busy} onClick={() => onFree(t)} style={{ marginTop: 4, fontSize: "0.8rem", minHeight: 32 }}>Mark free</button>}
    </div>
  );
}

function LiveTab({ token, api, board, nowMs, reload, isOwner, goSetup }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const free = async (t) => {
    if (t.state === "occupied" && !window.confirm(`Mark ${t.label} free? Only if the camera got it wrong and nobody is sitting there.`)) return;
    setBusy(true);
    try { await api(`/cctv/tables/${t.id}/free`, token, {}); await reload(); } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!board.tables.length) {
    return (
      <div className="card" style={{ textAlign: "center", padding: "2rem" }}>
        <IconCamera size={32} />
        <h3 style={{ margin: "0.6rem 0 0.3rem" }}>No tables set up yet</h3>
        <p style={{ color: "var(--ink-muted)", margin: 0 }}>{isOwner ? "Connect a camera and draw your tables on its picture." : "Ask the owner to set up the cameras in CCTV > Setup."}</p>
        {isOwner && <button className="primary" onClick={goSetup} style={{ marginTop: "1rem" }}>Go to Setup</button>}
      </div>
    );
  }
  const count = (st) => board.tables.filter((t) => t.state === st).length;
  const late = board.tables.filter((t) => t.late_clean);
  const offline = board.cameras.filter((c) => c.active && !c.online);
  return (
    <div>
      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
      {offline.length > 0 && (
        <Banner>
          {offline.map((c) => c.name).join(", ")} {offline.length > 1 ? "are" : "is"} offline, so {offline.length > 1 ? "their" : "its"} tables may be out of date.
          {offline.find((c) => c.last_error) ? ` ${offline.find((c) => c.last_error).last_error}` : " Check that the café computer is on and the agent is running."}
        </Banner>
      )}
      {late.length > 0 && <Banner>{late.map((t) => t.label).join(", ")} waiting to be cleaned for over {board.settings.dirty_alert_min} min.</Banner>}
      <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", marginBottom: "1rem" }}>
        {["free", "occupied", "dirty"].map((st) => (
          <div key={st} style={{ flex: "1 1 120px", background: STATE[st].bg, border: `1.5px solid ${STATE[st].border}`, borderRadius: 12, padding: "0.6rem 0.9rem" }}>
            <div style={{ fontSize: "1.6rem", fontWeight: 800, color: STATE[st].fg }}>{count(st)}</div>
            <div style={{ fontSize: "0.82rem", fontWeight: 700, color: STATE[st].fg }}>{STATE[st].label}</div>
          </div>
        ))}
        <div style={{ flex: "1 1 120px", background: "white", border: "1.5px solid var(--line)", borderRadius: 12, padding: "0.6rem 0.9rem" }}>
          <div style={{ fontSize: "1.6rem", fontWeight: 800 }}>{board.tables.reduce((n, t) => n + (t.state === "occupied" ? t.guests : 0), 0)}</div>
          <div style={{ fontSize: "0.82rem", fontWeight: 700, color: "var(--ink-muted)" }}>Guests seated</div>
        </div>
      </div>
      <div style={{ display: "grid", gap: "0.7rem", gridTemplateColumns: "repeat(auto-fill, minmax(165px, 1fr))", marginBottom: "1.4rem" }}>
        {board.tables.map((t) => <TableCard key={t.id} t={t} nowMs={nowMs} onFree={free} busy={busy} />)}
      </div>
      <div style={{ display: "grid", gap: "1rem", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 460px), 1fr))" }}>
        {board.cameras.filter((c) => c.active).map((c) => (
          <CameraPicture key={c.id} token={token} camera={c} tables={board.tables.filter((t) => t.camera_id === c.id)} nowMs={nowMs} />
        ))}
      </div>
      <p style={{ color: "var(--ink-muted)", fontSize: "0.8rem", marginTop: "0.8rem" }}>Pictures refresh every 15 seconds; table status every few seconds.</p>
    </div>
  );
}

function TodayTab({ token, api }) {
  const [day, setDay] = useState(todayDhaka());
  const [s, setS] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    setErr("");
    api(`/cctv/stats?day=${day}`, token).then(setS).catch((e) => setErr(e.message));
  }, [day, token, api]);
  const peak = s ? Math.max(1, ...s.visits_by_hour) : 1;
  const h12 = (h) => `${h % 12 || 12}${h < 12 ? "am" : "pm"}`;
  return (
    <div>
      <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", marginBottom: "1rem", flexWrap: "wrap" }}>
        <label style={{ fontWeight: 700 }}>Day</label>
        <input type="date" value={day} max={todayDhaka()} onChange={(e) => setDay(e.target.value)} style={{ maxWidth: 180 }} />
      </div>
      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
      {s && (
        <>
          <div style={{ display: "grid", gap: "0.6rem", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", marginBottom: "1.2rem" }}>
            {[
              ["Tables seated", s.visits],
              ["Guests", s.guests],
              ["Average stay", fmtMin(s.avg_stay_min)],
              ["Average wait to clean", fmtMin(s.avg_clean_wait_min)],
              ["Seated at a dirty table", s.seated_at_dirty],
              ["Busiest hour", s.busiest_hour == null ? "—" : `${h12(s.busiest_hour)}–${h12((s.busiest_hour + 1) % 24)}`],
            ].map(([k, v]) => (
              <div key={k} className="card" style={{ padding: "0.8rem 1rem" }}>
                <div style={{ fontSize: "1.4rem", fontWeight: 800 }}>{v}</div>
                <div style={{ fontSize: "0.8rem", color: "var(--ink-muted)", fontWeight: 600 }}>{k}</div>
              </div>
            ))}
          </div>
          <div className="card" style={{ padding: "1rem", marginBottom: "1.2rem" }}>
            <b style={{ fontSize: "0.9rem" }}>Tables seated by hour</b>
            <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 110, marginTop: "0.8rem" }}>
              {s.visits_by_hour.map((n, h) => (
                <div key={h} title={`${h12(h)}: ${n}`} style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
                  <div style={{ width: "100%", height: `${(n / peak) * 90}px`, minHeight: n ? 3 : 0, background: "var(--brand-primary)", borderRadius: "3px 3px 0 0" }} />
                  <span style={{ fontSize: "0.6rem", color: "var(--ink-muted)" }}>{h % 3 === 0 ? h12(h) : ""}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="card" style={{ padding: 0, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.88rem" }}>
              <thead><tr style={{ background: "var(--brand-light)", textAlign: "left" }}>
                {["Table", "Seated", "Guests", "Avg stay", "Longest", "Avg wait to clean", "Sat at dirty"].map((h) => <th key={h} style={{ padding: "0.6rem 0.8rem" }}>{h}</th>)}
              </tr></thead>
              <tbody>
                {s.tables.map((r) => (
                  <tr key={r.table_id} style={{ borderTop: "1px solid var(--line)" }}>
                    <td style={{ padding: "0.55rem 0.8rem", fontWeight: 700 }}>{r.label}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{r.visits}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{r.guests}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{fmtMin(r.avg_stay_min)}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{fmtMin(r.longest_stay_min)}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{fmtMin(r.avg_clean_wait_min)}</td>
                    <td style={{ padding: "0.55rem 0.8rem" }}>{r.seated_at_dirty}</td>
                  </tr>
                ))}
                {!s.tables.length && <tr><td colSpan={7} style={{ padding: "1rem", color: "var(--ink-muted)" }}>No tables set up yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function SetupTab({ token, api, board, reload, nowMs }) {
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [key, setKey] = useState("");
  const [camName, setCamName] = useState("");
  const [camId, setCamId] = useState(board.cameras[0]?.id || null);
  const [draft, setDraft] = useState([]);
  const [editId, setEditId] = useState(null);
  const [label, setLabel] = useState("");
  const [seats, setSeats] = useState(2);
  const [form, setForm] = useState(board.settings);
  const cam = board.cameras.find((c) => c.id === camId) || board.cameras[0];
  useEffect(() => { if (!camId && board.cameras[0]) setCamId(board.cameras[0].id); }, [board.cameras, camId]);
  const run = async (fn, msg) => {
    setErr(""); setOk("");
    try { await fn(); if (msg) setOk(msg); await reload(); } catch (e) { setErr(e.message); }
  };
  const camTables = cam ? board.tables.filter((t) => t.camera_id === cam.id) : [];
  const resetDraft = () => { setDraft([]); setEditId(null); setLabel(""); setSeats(2); };
  const saveTable = () => run(async () => {
    const body = { camera_id: cam.id, label: label.trim(), seats: Number(seats) || 2, polygon: draft, sort_order: board.tables.length };
    if (editId) await api(`/cctv/tables/${editId}`, token, body, "PUT"); else await api("/cctv/tables", token, body);
    resetDraft();
  }, editId ? "Table outline updated." : "Table added.");

  const step = { fontWeight: 800, fontSize: "1rem", margin: "0 0 0.3rem" };
  return (
    <div style={{ display: "grid", gap: "1.2rem" }}>
      {err && <Banner onClose={() => setErr("")}>{err}</Banner>}
      {ok && <Banner kind="ok" onClose={() => setOk("")}>{ok}</Banner>}

      <div className="card" style={{ padding: "1.1rem" }}>
        <h3 style={step}>1. Connect the café computer</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: "0.88rem", margin: "0 0 0.7rem" }}>
          A computer in the café, on the same network as the cameras, runs the CCTV agent (in the project's <code>apps/cctv-agent</code> folder).
          It counts people at each table and sends only those counts and one small picture every 15 seconds. No video is uploaded.
        </p>
        <div style={{ display: "flex", gap: "0.6rem", alignItems: "center", flexWrap: "wrap" }}>
          <span className={`status-badge ${board.agent.online ? "online" : "offline"}`}>
            {board.agent.online ? "Agent connected" : board.agent.has_key ? "Agent not running" : "No agent key yet"}
          </span>
          {board.agent.key_hint && <small style={{ color: "var(--ink-muted)" }}>Key ending …{board.agent.key_hint}</small>}
          <button onClick={() => {
            if (board.agent.has_key && !window.confirm("Make a new key? The café computer stops working until you paste the new key into its cameras.json.")) return;
            run(async () => setKey((await api("/cctv/agent-key", token, {})).key));
          }}>{board.agent.has_key ? "Make a new agent key" : "Make agent key"}</button>
        </div>
        {key && (
          <div style={{ marginTop: "0.8rem", background: "var(--gold-light)", borderRadius: 10, padding: "0.7rem 0.9rem" }}>
            <b>Copy this key now. It won't be shown again.</b>
            <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
              <input readOnly value={key} onFocus={(e) => e.target.select()} style={{ fontFamily: "monospace", flex: 1 }} />
              <button onClick={() => navigator.clipboard?.writeText(key).then(() => setOk("Key copied."))}>Copy</button>
            </div>
            <small>Paste it as <code>agent_key</code> in <code>cameras.json</code> on the café computer.</small>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: "1.1rem" }}>
        <h3 style={step}>2. Cameras</h3>
        <p style={{ color: "var(--ink-muted)", fontSize: "0.88rem", margin: "0 0 0.7rem" }}>Add each camera that looks at tables. Put its key and stream address in <code>cameras.json</code>.</p>
        <div style={{ display: "grid", gap: 6, marginBottom: "0.7rem" }}>
          {board.cameras.map((c) => (
            <div key={c.id} style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", border: "1px solid var(--line)", borderRadius: 10, padding: "0.5rem 0.7rem" }}>
              <span style={{ width: 9, height: 9, borderRadius: 99, background: c.online ? "#22c55e" : "#ef4444" }} />
              <b>{c.name}</b>
              <code style={{ background: "var(--brand-light)", padding: "0 0.4rem", borderRadius: 6 }}>{c.key}</code>
              <small style={{ color: c.last_error ? "var(--rose)" : "var(--ink-muted)", flex: 1 }}>{c.last_error || (c.online ? `${c.people_now} people in view` : "offline")}</small>
              <button style={{ minHeight: 30, fontSize: "0.8rem" }} onClick={() => run(() => api(`/cctv/cameras/${c.id}`, token, { name: c.name, active: !c.active, sort_order: c.sort_order }, "PUT"))}>{c.active ? "Pause" : "Resume"}</button>
              <button style={{ minHeight: 30, fontSize: "0.8rem", color: "#b3261e" }} onClick={() => window.confirm(`Delete camera ${c.name}?`) && run(() => api(`/cctv/cameras/${c.id}`, token, null, "DELETE"), "Camera deleted.")}>Delete</button>
            </div>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); if (camName.trim()) run(async () => { const c = await api("/cctv/cameras", token, { name: camName.trim() }); setCamId(c.id); setCamName(""); }, "Camera added."); }}
          style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          <input placeholder="Camera name, e.g. Front hall" value={camName} onChange={(e) => setCamName(e.target.value)} style={{ flex: "1 1 200px" }} maxLength={60} />
          <button className="primary" type="submit" disabled={!camName.trim()}><IconPlus size={14} /> Add camera</button>
        </form>
      </div>

      {cam && (
        <div className="card" style={{ padding: "1.1rem" }}>
          <h3 style={step}>3. Draw your tables</h3>
          <p style={{ color: "var(--ink-muted)", fontSize: "0.88rem", margin: "0 0 0.7rem" }}>
            Click around a table and its chairs on the picture (4 or more points), give it a name, and save. Include the chairs: a person counts where they sit.
          </p>
          {board.cameras.length > 1 && (
            <div className="nav-tabs" style={{ marginBottom: "0.7rem" }}>
              {board.cameras.map((c) => <button key={c.id} className={c.id === cam.id ? "active" : ""} onClick={() => { setCamId(c.id); resetDraft(); }}>{c.name}</button>)}
            </div>
          )}
          <CameraPicture token={token} camera={cam} tables={camTables.filter((t) => t.id !== editId)} nowMs={nowMs} draft={draft} onPoint={(p) => setDraft((d) => [...d, p])} />
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center", marginTop: "0.7rem" }}>
            <small style={{ color: "var(--ink-muted)" }}>{draft.length} point{draft.length === 1 ? "" : "s"}{editId ? " · redrawing" : ""}</small>
            <button disabled={!draft.length} onClick={() => setDraft((d) => d.slice(0, -1))}>Undo point</button>
            <button disabled={!draft.length && !editId} onClick={resetDraft}>Cancel</button>
            <input placeholder="Table name, e.g. T1" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={30} style={{ width: 150 }} />
            <label style={{ fontSize: "0.85rem" }}>Seats <input type="number" min={1} max={30} value={seats} onChange={(e) => setSeats(e.target.value)} style={{ width: 64 }} /></label>
            <button className="primary" disabled={draft.length < 3 || !label.trim()} onClick={saveTable}>{editId ? "Save outline" : "Save table"}</button>
          </div>
          {camTables.length > 0 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: "0.8rem" }}>
              {camTables.map((t) => (
                <span key={t.id} style={{ display: "inline-flex", gap: 4, alignItems: "center", border: "1px solid var(--line)", borderRadius: 999, padding: "0.15rem 0.3rem 0.15rem 0.7rem", fontSize: "0.85rem" }}>
                  <b>{t.label}</b> · {t.seats} seats
                  <button style={{ minHeight: 26, padding: "0 0.5rem", fontSize: "0.75rem" }} onClick={() => { setEditId(t.id); setDraft(t.polygon); setLabel(t.label); setSeats(t.seats); }}>Redraw</button>
                  <button style={{ minHeight: 26, padding: "0 0.5rem", fontSize: "0.75rem", color: "#b3261e" }} onClick={() => window.confirm(`Delete table ${t.label} and its history?`) && run(() => api(`/cctv/tables/${t.id}`, token, null, "DELETE"), "Table deleted.")}>Delete</button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="card" style={{ padding: "1.1rem" }}>
        <h3 style={step}>4. Timing and alerts</h3>
        <div style={{ display: "grid", gap: "0.7rem", gridTemplateColumns: "repeat(auto-fill, minmax(210px, 1fr))" }}>
          {[
            ["leave_grace_sec", "Guests have left after the table looks empty for (seconds)", 10, 900],
            ["dirty_alert_min", "Alert when a table waits to be cleaned for (minutes)", 1, 120],
            ["long_stay_min", "Highlight guests sitting longer than (minutes)", 10, 600],
          ].map(([k, l, mn, mx]) => (
            <label key={k} style={{ fontSize: "0.85rem", fontWeight: 600 }}>{l}
              <input type="number" min={mn} max={mx} value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} style={{ marginTop: 4 }} />
            </label>
          ))}
        </div>
        <button className="primary" style={{ marginTop: "0.8rem" }} onClick={() => run(() => api("/cctv/settings", token, form, "PUT"), "Saved.")}>Save timing</button>
        <PhoneAlerts token={token} api={api} title="🔔 Phone alerts"
          hint="Get a notification on this phone when a table waits too long to be cleaned. It's the same switch as Bazaar alerts: one switch per device covers both." />
      </div>
    </div>
  );
}

export function CctvView({ token, api, me }) {
  const isOwner = me?.role === "owner";
  const { board, err, load, offset } = useBoard(token, api);
  const nowMs = useNow(offset);
  const [tab, setTab] = useState("live");
  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap", marginBottom: "0.8rem" }}>
        <div>
          <h2 style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}><IconCamera size={22} /> CCTV</h2>
          <small style={{ color: "var(--ink-muted)" }}>Live tables from the café cameras</small>
        </div>
        <button onClick={load} style={{ display: "inline-flex", gap: 6, alignItems: "center" }}><IconSync size={14} /> Refresh</button>
      </div>
      <div className="nav-tabs" style={{ marginBottom: "1rem" }}>
        <button className={tab === "live" ? "active" : ""} onClick={() => setTab("live")}>Live tables</button>
        <button className={tab === "today" ? "active" : ""} onClick={() => setTab("today")}>Figures</button>
        {isOwner && <button className={tab === "setup" ? "active" : ""} onClick={() => setTab("setup")}>Setup</button>}
      </div>
      {err && <Banner>{err}</Banner>}
      {!board && !err && <p style={{ color: "var(--ink-muted)" }}>Loading…</p>}
      {board && tab === "live" && <LiveTab token={token} api={api} board={board} nowMs={nowMs} reload={load} isOwner={isOwner} goSetup={() => setTab("setup")} />}
      {board && tab === "today" && <TodayTab token={token} api={api} />}
      {board && tab === "setup" && isOwner && <SetupTab token={token} api={api} board={board} reload={load} nowMs={nowMs} />}
    </div>
  );
}
