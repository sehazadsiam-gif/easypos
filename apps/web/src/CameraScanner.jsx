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
    osc.frequency.setValueAtTime(1320, sharedAudioCtx.currentTime);
    gain.gain.setValueAtTime(0.14, sharedAudioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, sharedAudioCtx.currentTime + 0.09);
    osc.connect(gain);
    gain.connect(sharedAudioCtx.destination);
    osc.start();
    osc.stop(sharedAudioCtx.currentTime + 0.09);
  } catch {
    // Ignore audio errors
  }
}

export function CameraScannerModal({
  title = "Camera Barcode Scanner",
  subtitle = "Hold barcode steady inside frame — instant auto-detect",
  continuous = true,
  onScan,
  onClose,
}) {
  const regionIdRef = useRef(`cam-scanner-${Math.random().toString(36).slice(2, 9)}`);
  const scannerRef = useRef(null);
  const lastScanRef = useRef({ code: "", time: 0 });
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [cameras, setCameras] = useState([]);
  const [camIdx, setCamIdx] = useState(0);
  const [status, setStatus] = useState("starting"); // starting | active | error
  const [errMsg, setErrMsg] = useState("");
  const [lastCode, setLastCode] = useState("");
  const [scanCount, setScanCount] = useState(0);
  const [flash, setFlash] = useState(false);
  const [keepOpen, setKeepOpen] = useState(continuous);
  const keepOpenRef = useRef(keepOpen);
  keepOpenRef.current = keepOpen;

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const stopScanner = async () => {
    const inst = scannerRef.current;
    scannerRef.current = null;
    if (!inst) return;
    try {
      if (inst.isScanning) {
        await inst.stop();
      }
    } catch {
      // Ignore stop errors
    }
    try {
      inst.clear();
    } catch {
      // Ignore clear errors
    }
  };

  useEffect(() => {
    let cancelled = false;

    const start = async () => {
      setStatus("starting");
      setErrMsg("");

      await stopScanner();
      if (cancelled) return;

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

      // Enable hardware-accelerated BarcodeDetector when supported by browser/OS
      const html5QrCode = new Html5Qrcode(regionIdRef.current, {
        formatsToSupport,
        experimentalFeatures: {
          useBarCodeDetectorIfSupported: true,
        },
        verbose: false,
      });
      scannerRef.current = html5QrCode;

      // High-FPS full-frame HD scanning (no narrow qrbox that crops wide CODE-128 labels)
      const config = {
        fps: 25,
        disableFlip: false,
        videoConstraints: {
          facingMode: "environment",
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      };

      const handleDecoded = (decodedText) => {
        const clean = String(decodedText || "").trim();
        if (!clean) return;
        const now = Date.now();
        // 900ms cooldown only for identical code; different codes scan with 0ms delay!
        if (lastScanRef.current.code === clean && now - lastScanRef.current.time < 900) {
          return;
        }
        lastScanRef.current = { code: clean, time: now };
        playBeep();
        if (navigator.vibrate) {
          try { navigator.vibrate(45); } catch {}
        }
        setFlash(true);
        setTimeout(() => setFlash(false), 260);
        setLastCode(clean);
        setScanCount((c) => c + 1);
        onScanRef.current?.(clean);

        if (!keepOpenRef.current) {
          stopScanner().then(() => onClose());
        }
      };

      try {
        // Start immediately on rear camera (or chosen deviceId) without blocking on getCameras()
        const cameraSource =
          cameras.length > 0 && camIdx > 0 && cameras[camIdx]
            ? cameras[camIdx].id
            : { facingMode: "environment" };

        const startConfig =
          typeof cameraSource === "string"
            ? { fps: 25, disableFlip: false }
            : config;

        try {
          await html5QrCode.start(cameraSource, startConfig, handleDecoded, () => {});
        } catch {
          // Fallback to default/front camera (e.g. desktop/laptop webcam)
          await html5QrCode.start(
            { facingMode: "user" },
            { fps: 25, disableFlip: false },
            handleDecoded,
            () => {}
          );
        }

        if (cancelled) {
          await stopScanner();
          return;
        }

        // Request continuous autofocus on mobile lenses if supported
        try {
          const videoEl = el.querySelector("video");
          const track = videoEl?.srcObject?.getVideoTracks?.()?.[0];
          const caps = track?.getCapabilities?.();
          if (caps?.focusMode?.includes("continuous")) {
            await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] });
          }
        } catch {
          // Ignore unsupported autofocus constraint
        }

        setStatus("active");

        // Enumerate cameras in background for the Switch Camera button
        if (cameras.length === 0) {
          Html5Qrcode.getCameras()
            .then((cams) => {
              if (!cancelled && cams.length > 1) setCameras(cams);
            })
            .catch(() => {});
        }
      } catch (e) {
        if (!cancelled) {
          setStatus("error");
          const raw = e?.message || String(e || "Unable to access camera");
          if (raw.toLowerCase().includes("permission") || raw.toLowerCase().includes("notallowed")) {
            setErrMsg("Camera permission denied. Please allow camera access in your browser settings and try again.");
          } else if (window.location.protocol !== "https:" && window.location.hostname !== "localhost" && window.location.hostname !== "127.0.0.1") {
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
      stopScanner();
    };
  }, [camIdx]);

  const switchCamera = () => {
    if (cameras.length < 2) return;
    setCamIdx((prev) => (prev + 1) % cameras.length);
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
              <h3 style={{ margin: 0, fontSize: "1.08rem", fontWeight: 800, color: "var(--ink)" }}>
                {title}
              </h3>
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
          style={{
            position: "relative",
            width: "100%",
            minHeight: "270px",
            background: "#090d16",
            borderRadius: "14px",
            overflow: "hidden",
            border: flash ? "3px solid #10b981" : "2px solid #1e293b",
            transition: "border-color 0.15s ease",
          }}
        >
          <div id={regionIdRef.current} style={{ width: "100%" }} />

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
                  width: "88%",
                  height: "46%",
                  border: flash ? "2px solid #34d399" : "1.5px solid rgba(255,255,255,0.45)",
                  borderRadius: "10px",
                  position: "relative",
                  boxShadow: "0 0 0 9999px rgba(9, 13, 22, 0.22)",
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    left: "6%",
                    right: "6%",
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
              <span>Starting HD camera...</span>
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
              style={{ minHeight: "auto", width: "16px", height: "16px" }}
            />
            <span>Continuous scan</span>
          </label>

          <div style={{ display: "flex", gap: "0.5rem" }}>
            {cameras.length > 1 && (
              <button
                className="secondary"
                onClick={switchCamera}
                style={{ minHeight: "38px", padding: "0.35rem 0.85rem", fontSize: "0.84rem" }}
              >
                <IconSync size={14} />
                <span>Switch Camera</span>
              </button>
            )}
            <button
              className="primary"
              onClick={onClose}
              style={{ minHeight: "38px", padding: "0.35rem 1.15rem", fontSize: "0.86rem" }}
            >
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
