import { useState, useEffect, useRef } from "react";
import { Html5Qrcode, Html5QrcodeSupportedFormats } from "html5-qrcode";
import { IconCamera, IconClose, IconCheck, IconAlert, IconSync } from "./Icons";

let sharedAudioCtx = null;
function playBeep() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!sharedAudioCtx) sharedAudioCtx = new AudioCtx();
    if (sharedAudioCtx.state === "suspended") sharedAudioCtx.resume();
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(1400, sharedAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.14, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.08);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.08);
  } catch {
    // Ignore audio errors
  }
}

const NATIVE_FORMATS = ["code_128", "code_39", "ean_13", "ean_8", "upc_a", "upc_e", "qr_code"];

async function createNativeDetector() {
  if (typeof window === "undefined" || !("BarcodeDetector" in window)) return null;
  try {
    const supported = await window.BarcodeDetector.getSupportedFormats();
    const usable = NATIVE_FORMATS.filter((f) => supported.includes(f));
    if (!usable.includes("code_128") && usable.length === 0) return null;
    return new window.BarcodeDetector({ formats: usable.length ? usable : supported });
  } catch {
    return null;
  }
}

export function CameraScannerModal({
  title = "Camera Barcode Scanner",
  subtitle = "Instant adaptive auto-detect — tap video to refocus",
  continuous = true,
  onScan,
  onClose,
}) {
  const regionIdRef = useRef(`cam-scanner-${Math.random().toString(36).slice(2, 9)}`);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const trackRef = useRef(null);
  const rafRef = useRef(null);
  const scannerRef = useRef(null);
  const lastScanRef = useRef({ code: "", time: 0 });
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [cameras, setCameras] = useState([]);
  const [camIdx, setCamIdx] = useState(0);
  const [status, setStatus] = useState("starting"); // starting | active | error
  const [engineMode, setEngineMode] = useState(""); // "native" | "fallback"
  const [errMsg, setErrMsg] = useState("");
  const [lastCode, setLastCode] = useState("");
  const [scanCount, setScanCount] = useState(0);
  const [flash, setFlash] = useState(false);
  const [keepOpen, setKeepOpen] = useState(continuous);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoomRange, setZoomRange] = useState(null); // { min, max }
  const [zoomVal, setZoomVal] = useState(1);
  const [focusPulse, setFocusPulse] = useState(false);

  const keepOpenRef = useRef(keepOpen);
  keepOpenRef.current = keepOpen;

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stopAll = async () => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      streamRef.current = null;
    }
    trackRef.current = null;

    const inst = scannerRef.current;
    scannerRef.current = null;
    if (inst) {
      try {
        if (inst.isScanning) await inst.stop();
      } catch {}
      try {
        inst.clear();
      } catch {}
    }
  };

  const configureTrackCapabilities = async (track) => {
    trackRef.current = track || null;
    setTorchSupported(false);
    setTorchOn(false);
    setZoomRange(null);
    setZoomVal(1);
    if (!track?.getCapabilities) return;
    try {
      const caps = track.getCapabilities();
      const adv = [];
      if (caps.focusMode?.includes("continuous")) adv.push({ focusMode: "continuous" });
      if (caps.exposureMode?.includes("continuous")) adv.push({ exposureMode: "continuous" });
      if (caps.whiteBalanceMode?.includes("continuous")) adv.push({ whiteBalanceMode: "continuous" });
      if (caps.torch) setTorchSupported(true);
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        const min = Number(caps.zoom.min);
        const max = Number(caps.zoom.max);
        setZoomRange({ min, max });
        const smartZoom = Math.min(max, Math.max(min, 1.35));
        if (smartZoom > min) {
          adv.push({ zoom: smartZoom });
          setZoomVal(Number(smartZoom.toFixed(2)));
        }
      }
      if (adv.length > 0) {
        await track.applyConstraints({ advanced: adv });
      }
    } catch {
      // Ignore unsupported hardware constraints
    }
  };

  useEffect(() => {
    let cancelled = false;

    const handleDecoded = (decodedText) => {
      const clean = String(decodedText || "").trim();
      if (!clean) return;
      const now = Date.now();
      // 650ms cooldown only for identical code; 0ms between different codes
      if (lastScanRef.current.code === clean && now - lastScanRef.current.time < 650) {
        return;
      }
      lastScanRef.current = { code: clean, time: now };
      playBeep();
      if (navigator.vibrate) {
        try { navigator.vibrate(40); } catch {}
      }
      setFlash(true);
      setTimeout(() => setFlash(false), 220);
      setLastCode(clean);
      setScanCount((c) => c + 1);
      onScanRef.current?.(clean);

      if (!keepOpenRef.current) {
        stopAll().then(() => onClose());
      }
    };

    const enumerateCamerasInBackground = () => {
      if (cameras.length > 0) return;
      if (navigator.mediaDevices?.enumerateDevices) {
        navigator.mediaDevices
          .enumerateDevices()
          .then((devs) => {
            if (cancelled) return;
            const vids = devs
              .filter((d) => d.kind === "videoinput")
              .map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
            if (vids.length > 1) setCameras(vids);
          })
          .catch(() => {});
      }
    };

    const start = async () => {
      setStatus("starting");
      setErrMsg("");
      await stopAll();
      if (cancelled) return;

      const selectedDeviceId = cameras.length > 0 && camIdx > 0 && cameras[camIdx] ? cameras[camIdx].id : null;

      // FAST PATH: Direct hardware BarcodeDetector on live <video> (zero canvas copy, ~5-15ms/frame)
      const nativeDetector = await createNativeDetector();
      if (nativeDetector && navigator.mediaDevices?.getUserMedia) {
        try {
          setEngineMode("native");
          const videoConstraints = selectedDeviceId
            ? {
                deviceId: { exact: selectedDeviceId },
                width: { ideal: 1920, min: 640 },
                height: { ideal: 1080, min: 480 },
                frameRate: { ideal: 30 },
              }
            : {
                facingMode: { ideal: "environment" },
                width: { ideal: 1920, min: 640 },
                height: { ideal: 1080, min: 480 },
                frameRate: { ideal: 30 },
              };

          let stream;
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
          } catch {
            stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
          }

          if (cancelled) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }

          streamRef.current = stream;
          const videoEl = videoRef.current;
          if (!videoEl) return;
          videoEl.srcObject = stream;
          await videoEl.play();

          const track = stream.getVideoTracks()[0];
          await configureTrackCapabilities(track);
          if (cancelled) return;

          setStatus("active");
          enumerateCamerasInBackground();

          let busy = false;
          const loop = async () => {
            if (cancelled) return;
            if (!busy && videoEl.readyState >= 2) {
              busy = true;
              try {
                const results = await nativeDetector.detect(videoEl);
                if (!cancelled && results && results.length > 0) {
                  for (const r of results) {
                    if (r.rawValue) {
                      handleDecoded(r.rawValue);
                      break;
                    }
                  }
                }
              } catch {
                // Ignore transient frame decode errors
              } finally {
                busy = false;
              }
            }
            if (!cancelled) {
              rafRef.current = requestAnimationFrame(loop);
            }
          };
          rafRef.current = requestAnimationFrame(loop);
          return;
        } catch (e) {
          // If permission denied, show error immediately; otherwise fall through to Html5Qrcode
          const raw = e?.message || String(e || "");
          if (raw.toLowerCase().includes("permission") || raw.toLowerCase().includes("notallowed")) {
            if (!cancelled) {
              setStatus("error");
              setErrMsg("Camera permission denied. Please allow camera access in your browser settings and try again.");
            }
            return;
          }
          await stopAll();
        }
      }

      // FALLBACK PATH: Html5Qrcode (Safari / Firefox / older browsers) at 30 FPS HD full-frame
      setEngineMode("fallback");
      const el = document.getElementById(regionIdRef.current);
      if (!el) return;

      const formatsToSupport = [
        Html5QrcodeSupportedFormats.CODE_128,
        Html5QrcodeSupportedFormats.CODE_39,
        Html5QrcodeSupportedFormats.EAN_13,
        Html5QrcodeSupportedFormats.EAN_8,
        Html5QrcodeSupportedFormats.UPC_A,
        Html5QrcodeSupportedFormats.UPC_E,
        Html5QrcodeSupportedFormats.QR_CODE,
      ];

      const html5QrCode = new Html5Qrcode(regionIdRef.current, {
        formatsToSupport,
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });
      scannerRef.current = html5QrCode;

      const cameraSource = selectedDeviceId || { facingMode: "environment" };
      const startConfig = selectedDeviceId
        ? { fps: 30, disableFlip: false }
        : {
            fps: 30,
            disableFlip: false,
            videoConstraints: {
              facingMode: "environment",
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
          };

      try {
        try {
          await html5QrCode.start(cameraSource, startConfig, handleDecoded, () => {});
        } catch {
          await html5QrCode.start({ facingMode: "user" }, { fps: 30, disableFlip: false }, handleDecoded, () => {});
        }

        if (cancelled) {
          await stopAll();
          return;
        }

        const videoEl = el.querySelector("video");
        const track = videoEl?.srcObject?.getVideoTracks?.()?.[0];
        await configureTrackCapabilities(track);
        setStatus("active");
        enumerateCamerasInBackground();
      } catch (e) {
        if (!cancelled) {
          setStatus("error");
          const raw = e?.message || String(e || "Unable to access camera");
          if (raw.toLowerCase().includes("permission") || raw.toLowerCase().includes("notallowed")) {
            setErrMsg("Camera permission denied. Please allow camera access in your browser settings and try again.");
          } else if (
            window.location.protocol !== "https:" &&
            window.location.hostname !== "localhost" &&
            window.location.hostname !== "127.0.0.1"
          ) {
            setErrMsg("Camera scanning requires HTTPS. Open the app over https:// to use the camera.");
          } else {
            setErrMsg(raw);
          }
        }
      }
    };

    start();

    return () => {
      cancelled = true;
      stopAll();
    };
  }, [camIdx]);

  const switchCamera = () => {
    if (cameras.length < 2) return;
    setCamIdx((prev) => (prev + 1) % cameras.length);
  };

  const toggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next }] });
      setTorchOn(next);
    } catch {}
  };

  const applyZoom = async (targetZoom) => {
    const track = trackRef.current;
    if (!track || !zoomRange) return;
    const clamped = Math.min(zoomRange.max, Math.max(zoomRange.min, targetZoom));
    try {
      await track.applyConstraints({ advanced: [{ zoom: clamped }] });
      setZoomVal(Number(clamped.toFixed(2)));
    } catch {}
  };

  const triggerTapRefocus = async () => {
    const track = trackRef.current;
    setFocusPulse(true);
    setTimeout(() => setFocusPulse(false), 450);
    if (!track?.getCapabilities) return;
    try {
      const caps = track.getCapabilities();
      if (caps.focusMode?.includes("single-shot")) {
        await track.applyConstraints({ advanced: [{ focusMode: "single-shot" }] });
        if (caps.focusMode?.includes("continuous")) {
          setTimeout(() => {
            track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(() => {});
          }, 500);
        }
      }
    } catch {}
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="confirm-modal"
        style={{ maxWidth: "560px", padding: "1.25rem" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row" style={{ marginBottom: "0.75rem", alignItems: "flex-start" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.6rem" }}>
            <div
              style={{
                width: "38px",
                height: "38px",
                borderRadius: "10px",
                background: "var(--brand-light)",
                color: "var(--brand-primary)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <IconCamera size={20} />
            </div>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                <h3 style={{ margin: 0, fontSize: "1.08rem", fontWeight: 800, color: "var(--ink)" }}>
                  {title}
                </h3>
                {status === "active" && engineMode && (
                  <span
                    style={{
                      fontSize: "0.68rem",
                      fontWeight: 800,
                      padding: "2px 7px",
                      borderRadius: "999px",
                      background: engineMode === "native" ? "#dcfce7" : "#e0f2fe",
                      color: engineMode === "native" ? "#166534" : "#0369a1",
                      textTransform: "uppercase",
                      letterSpacing: "0.03em",
                    }}
                  >
                    {engineMode === "native" ? "Fast Hardware" : "Adaptive 30fps"}
                  </span>
                )}
              </div>
              <p style={{ margin: "2px 0 0", fontSize: "0.8rem", color: "var(--ink-muted)" }}>
                {subtitle}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{ minHeight: "34px", padding: "0 10px", borderRadius: "999px" }}
            aria-label="Close scanner"
          >
            <IconClose size={15} />
          </button>
        </div>

        <div
          onClick={status === "active" ? triggerTapRefocus : undefined}
          style={{
            position: "relative",
            width: "100%",
            minHeight: "270px",
            background: "#090d16",
            borderRadius: "14px",
            overflow: "hidden",
            border: flash ? "3px solid #10b981" : "2px solid #1e293b",
            transition: "border-color 0.12s ease",
            cursor: status === "active" ? "crosshair" : "default",
          }}
        >
          {/* Native fast-path video element */}
          <video
            ref={videoRef}
            playsInline
            muted
            style={{
              display: engineMode === "native" ? "block" : "none",
              width: "100%",
              maxHeight: "360px",
              objectFit: "cover",
            }}
          />

          {/* Fallback Html5Qrcode container */}
          <div
            id={regionIdRef.current}
            style={{
              display: engineMode === "native" ? "none" : "block",
              width: "100%",
            }}
          />

          {status === "active" && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <div
                style={{
                  width: "90%",
                  height: "48%",
                  border: flash
                    ? "2.5px solid #34d399"
                    : focusPulse
                    ? "2px solid #38bdf8"
                    : "1.5px solid rgba(255,255,255,0.45)",
                  borderRadius: "10px",
                  position: "relative",
                  boxShadow: "0 0 0 9999px rgba(9, 13, 22, 0.2)",
                  transition: "border-color 0.15s ease",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    left: "5%",
                    right: "5%",
                    top: "50%",
                    height: "2px",
                    background: flash ? "#34d399" : "rgba(244, 63, 94, 0.85)",
                    boxShadow: flash ? "0 0 10px #34d399" : "0 0 8px rgba(244, 63, 94, 0.8)",
                  }}
                />
              </div>
            </div>
          )}

          {status === "starting" && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                color: "#cbd5e1",
                fontSize: "0.9rem",
                fontWeight: 600,
                gap: "0.5rem",
              }}
            >
              <IconCamera size={28} color="#818cf8" />
              <span>Starting fast camera...</span>
            </div>
          )}

          {status === "error" && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                padding: "1.25rem",
                textAlign: "center",
                color: "#fecdd3",
                gap: "0.6rem",
              }}
            >
              <IconAlert size={28} color="#fb7185" />
              <div style={{ fontWeight: 700, fontSize: "0.92rem" }}>Camera Unavailable</div>
              <div style={{ fontSize: "0.82rem", color: "#cbd5e1", lineHeight: 1.45 }}>{errMsg}</div>
            </div>
          )}
        </div>

        {/* Adaptive lens controls (Zoom + Flash) when supported by hardware */}
        {status === "active" && (zoomRange || torchSupported) && (
          <div style={{ marginTop: "0.65rem", display: "flex", gap: "0.45rem", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
            {zoomRange && (
              <div style={{ display: "flex", gap: "0.35rem", alignItems: "center" }}>
                <span style={{ fontSize: "0.76rem", fontWeight: 700, color: "var(--ink-muted)" }}>Zoom:</span>
                {[1, 1.5, 2]
                  .filter((z) => z >= zoomRange.min && z <= zoomRange.max + 0.05)
                  .map((z) => (
                    <button
                      key={z}
                      type="button"
                      className={Math.abs(zoomVal - z) < 0.2 ? "primary" : "secondary"}
                      style={{ minHeight: "30px", padding: "0.15rem 0.55rem", fontSize: "0.76rem" }}
                      onClick={() => applyZoom(z)}
                    >
                      {z}x
                    </button>
                  ))}
              </div>
            )}
            {torchSupported && (
              <button
                type="button"
                className={torchOn ? "primary" : "secondary"}
                style={{ minHeight: "30px", padding: "0.15rem 0.7rem", fontSize: "0.78rem" }}
                onClick={toggleTorch}
              >
                {torchOn ? "Flash: ON" : "Flash: OFF"}
              </button>
            )}
          </div>
        )}

        {lastCode && (
          <div
            style={{
              marginTop: "0.75rem",
              padding: "0.6rem 0.85rem",
              borderRadius: "10px",
              background: "var(--emerald-light)",
              border: "1px solid var(--emerald-border)",
              color: "#065f46",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "0.5rem",
              fontSize: "0.85rem",
              fontWeight: 700,
            }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
              <IconCheck size={15} color="#059669" />
              <span>Scanned: <code>{lastCode}</code></span>
            </span>
            <span style={{ fontSize: "0.75rem", opacity: 0.85 }}>Total: {scanCount}</span>
          </div>
        )}

        <div
          className="row"
          style={{ marginTop: "0.9rem", flexWrap: "wrap", gap: "0.6rem" }}
        >
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.45rem",
              fontSize: "0.84rem",
              fontWeight: 600,
              color: "var(--ink-muted)",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={keepOpen}
              onChange={(e) => setKeepOpen(e.target.checked)}
              style={{ width: "16px", height: "16px" }}
            />
            Continuous scan
          </label>

          <div style={{ display: "flex", gap: "0.5rem" }}>
            {cameras.length > 1 && (
              <button
                className="secondary"
                onClick={switchCamera}
                style={{ minHeight: "38px", padding: "0 0.85rem", display: "inline-flex", alignItems: "center", gap: "0.35rem", fontSize: "0.84rem" }}
              >
                <IconSync size={14} />
                <span>Switch Camera</span>
              </button>
            )}
            <button
              className="primary"
              onClick={onClose}
              style={{ minHeight: "38px", padding: "0 1.15rem", fontSize: "0.85rem" }}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
