"""Crown POS CCTV agent: runs on a computer in the café, on the same network as the cameras.

For each camera it grabs a frame every second or so, finds people with a small YOLO model, counts how many
sit inside each table outline drawn in CCTV > Setup, and reports the counts to crownpointofsale.online.
Every 15 s it also sends one small picture so the outlines can be drawn and checked in the app.

Only counts and that one small picture leave the café: no video, no recordings, no face recognition.

    python agent.py            # real cameras, from cameras.json
    python agent.py --demo     # no cameras: made-up guests, to try the CCTV screen
"""
import argparse
import base64
import json
import logging
import random
import threading
import time
import urllib.error
import urllib.request
from collections import deque
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
log = logging.getLogger("cctv-agent")

HERE = Path(__file__).parent
CONFIG_PATH = HERE / "cameras.json"
DEFAULTS = {
    "api_url": "https://crownpointofsale.online/api",
    "agent_key": "",                 # CCTV > Setup > "Make agent key"
    "cameras": {},                   # {"cam1": "rtsp://user:pass@192.168.1.64:554/Streaming/Channels/102"}
    "interval_sec": 1.5,             # one reading per camera this often
    "snapshot_every_sec": 15,
    "model": "yolo11n.pt",           # downloaded once by ultralytics on first run
    "confidence": 0.35,
    "smooth_frames": 5,              # report the median of the last N counts (stops flicker)
    "blur_people_in_snapshot": False,
}


# ---------- server ----------
class Api:
    def __init__(self, url, key):
        self.url, self.key = url.rstrip("/"), key

    def call(self, path, body=None):
        req = urllib.request.Request(self.url + path, method="POST" if body is not None else "GET",
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Content-Type": "application/json", "X-Cctv-Key": self.key,
                                              "User-Agent": "crown-cctv-agent/1.0"})
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:300]
            raise RuntimeError(f"{e.code}: {detail}") from None


# ---------- geometry ----------
def point_in_polygon(x, y, poly):
    inside, j = False, len(poly) - 1
    for i in range(len(poly)):
        xi, yi = poly[i]
        xj, yj = poly[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-9) + xi:
            inside = not inside
        j = i
    return inside


def count_per_table(boxes, tables):
    """boxes: [(x1, y1, x2, y2)] in 0..1. A person belongs to the table whose outline holds the lower
    middle of their box (where a seated person meets the chair), or else the middle of the box."""
    counts = {str(t["id"]): 0 for t in tables}
    for x1, y1, x2, y2 in boxes:
        cx = (x1 + x2) / 2
        for py in (y1 + (y2 - y1) * 0.75, (y1 + y2) / 2):
            hit = next((t for t in tables if len(t["polygon"]) >= 3 and point_in_polygon(cx, py, t["polygon"])), None)
            if hit:
                counts[str(hit["id"])] += 1
                break
    return counts


# ---------- cameras ----------
class Camera(threading.Thread):
    """Keeps reading the stream so the frame we analyse is always the newest (RTSP buffers fall behind)."""

    def __init__(self, key, source):
        super().__init__(daemon=True)
        self.key, self.source = key, source
        self.frame, self.error, self.lock = None, None, threading.Lock()

    def run(self):
        import cv2
        src = int(self.source) if str(self.source).isdigit() else self.source
        while True:
            cap = cv2.VideoCapture(src)
            if not cap.isOpened():
                self.error = f"Can't open camera {self.key}. Check the address, user and password in cameras.json."
                time.sleep(10)
                continue
            self.error = None
            fails = 0
            while fails < 50:
                ok, frame = cap.read()
                if not ok:
                    fails += 1
                    if isinstance(src, str) and not src.startswith(("rtsp", "http")):
                        cap.set(cv2.CAP_PROP_POS_FRAMES, 0)  # a test video file: loop it
                    time.sleep(0.1)
                    continue
                fails = 0
                with self.lock:
                    self.frame = frame
            cap.release()
            self.error = f"Camera {self.key} stopped sending pictures; reconnecting."
            time.sleep(3)

    def latest(self):
        with self.lock:
            return None if self.frame is None else self.frame.copy()


def snapshot_b64(frame, boxes_px, blur):
    import cv2
    img = frame
    if blur:
        img = frame.copy()
        for x1, y1, x2, y2 in boxes_px:
            roi = img[y1:y2, x1:x2]
            if roi.size:
                img[y1:y2, x1:x2] = cv2.GaussianBlur(roi, (51, 51), 0)
    h, w = img.shape[:2]
    if w > 960:
        img = cv2.resize(img, (960, int(h * 960 / w)))
    for q in (70, 55, 40):
        ok, buf = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, q])
        if ok and len(buf) < 350_000:
            return base64.b64encode(buf.tobytes()).decode()
    return None


def run_cameras(cfg, api):
    from ultralytics import YOLO
    model = YOLO(cfg["model"])
    cams = {k: Camera(k, src) for k, src in cfg["cameras"].items()}
    for c in cams.values():
        c.start()
    history, last_snap, zones, zones_at = {}, {}, {}, 0
    while True:
        started = time.time()
        if started - zones_at > 30:
            try:
                zones = {c["key"]: c["tables"] for c in api.call("/cctv/agent/config")["cameras"]}
                zones_at = started
                missing = [k for k in zones if k not in cams]
                if missing:
                    log.warning("In the app but not in cameras.json: %s", ", ".join(missing))
            except Exception as e:
                log.error("Can't load table outlines: %s", e)
        for key, cam in cams.items():
            if key not in zones:
                continue
            try:
                if cam.error and cam.frame is None:
                    api.call("/cctv/agent/report", {"camera_key": key, "error": cam.error})
                    continue
                frame = cam.latest()
                if frame is None:
                    continue
                h, w = frame.shape[:2]
                res = model(frame, classes=[0], conf=cfg["confidence"], verbose=False)[0]
                px = [tuple(int(v) for v in b) for b in res.boxes.xyxy.tolist()]
                boxes = [(x1 / w, y1 / h, x2 / w, y2 / h) for x1, y1, x2, y2 in px]
                raw = count_per_table(boxes, zones[key])
                counts = {}
                for tid, n in raw.items():
                    q = history.setdefault((key, tid), deque(maxlen=cfg["smooth_frames"]))
                    q.append(n)
                    counts[tid] = sorted(q)[len(q) // 2]
                body = {"camera_key": key, "counts": counts, "people_total": len(boxes)}
                if started - last_snap.get(key, 0) >= cfg["snapshot_every_sec"]:
                    body["snapshot_jpeg_b64"] = snapshot_b64(frame, px, cfg["blur_people_in_snapshot"])
                    last_snap[key] = started
                api.call("/cctv/agent/report", body)
            except Exception as e:
                log.error("%s: %s", key, e)
        time.sleep(max(0.0, cfg["interval_sec"] - (time.time() - started)))


def run_demo(cfg, api):
    """No cameras: guests arrive, stay and leave at random so you can watch the CCTV screen work."""
    log.info("Demo mode: made-up guests, no cameras used.")
    guests = {}
    while True:
        try:
            for cam in api.call("/cctv/agent/config")["cameras"]:
                counts = {}
                for t in cam["tables"]:
                    tid = str(t["id"])
                    n = guests.get(tid, 0)
                    if n == 0 and random.random() < 0.03:
                        n = random.randint(1, 4)
                    elif n > 0 and random.random() < 0.02:
                        n = 0
                    guests[tid] = n
                    counts[tid] = n
                api.call("/cctv/agent/report", {"camera_key": cam["key"], "counts": counts, "people_total": sum(counts.values())})
        except Exception as e:
            log.error("%s", e)
        time.sleep(cfg["interval_sec"])


def load_config():
    cfg = dict(DEFAULTS)
    if CONFIG_PATH.exists():
        cfg.update(json.loads(CONFIG_PATH.read_text(encoding="utf-8")))
    return cfg


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--demo", action="store_true", help="no cameras: made-up guests")
    args = ap.parse_args()
    cfg = load_config()
    if not cfg["agent_key"]:
        raise SystemExit("Put your agent key in cameras.json (CCTV > Setup > Make agent key).")
    api = Api(cfg["api_url"], cfg["agent_key"])
    cams = api.call("/cctv/agent/config")["cameras"]
    log.info("Connected. Cameras in the app: %s", ", ".join(c["key"] for c in cams) or "none yet")
    if args.demo:
        run_demo(cfg, api)
    else:
        if not cfg["cameras"]:
            raise SystemExit("No cameras in cameras.json. Add one, e.g. \"cam1\": \"rtsp://...\"")
        run_cameras(cfg, api)


if __name__ == "__main__":
    main()
