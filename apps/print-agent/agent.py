"""Crown Coffee print agent (CrownPrint).

Runs on the café PC. Every few seconds it asks crownpointofsale.online for new
print jobs (kitchen / bar KOTs and customer bills) and sends them to the LAN
thermal printers.

First run: a short setup asks for the Cashier password, finds the printers on
the network by itself, prints "PRINTER 1 / PRINTER 2" on each, and asks which
one is in the kitchen. Settings are saved for next time.

    CrownPrint.exe            start (runs setup the first time)
    CrownPrint.exe --setup    run the setup again (new printer, new password)
    CrownPrint.exe --test     print a test slip on every printer

Settings can still be given by environment variables or a printers.json next
to agent.py (older setup), see README.md.
"""
import asyncio
import concurrent.futures
import getpass
import ipaddress
import json
import logging
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("PrintAgent")

APP_NAME = "CrownPrint"
DEFAULT_API = "https://crownpointofsale.online/api"
PRINTER_PORT = 9100
FROZEN = getattr(sys, "frozen", False)  # True inside CrownPrint.exe


def config_path() -> Path:
    """printers.json beside agent.py if it exists (older setups), else in the user's app data."""
    if not FROZEN:
        legacy = Path(__file__).parent / "printers.json"
        if legacy.exists():
            return legacy
    base = os.getenv("APPDATA") or str(Path.home() / ".config")
    return Path(base) / APP_NAME / "printers.json"


def load_config():
    cfg = {
        "api_url": os.getenv("EASYPOS_API_URL", DEFAULT_API).rstrip("/"),
        "poll_interval": int(os.getenv("POLL_INTERVAL_SEC", "3")),
        "max_job_age_min": int(os.getenv("MAX_JOB_AGE_MIN", "60")),
        "agent_token": os.getenv("EASYPOS_AGENT_TOKEN", ""),
        "tenant": os.getenv("EASYPOS_TENANT", "crown"),
        "emp_id": os.getenv("EASYPOS_EMP_ID", ""),
        "password": os.getenv("EASYPOS_PASSWORD", ""),
        "printers": {
            "kitchen": os.getenv("KITCHEN_PRINTER", ""),
            "bar": os.getenv("BAR_PRINTER", ""),
            "counter": os.getenv("COUNTER_PRINTER", ""),
        },
    }
    path = config_path()
    if path.exists():
        try:
            file_cfg = json.loads(path.read_text(encoding="utf-8"))
            for k in ("api_url", "poll_interval", "max_job_age_min", "agent_token", "tenant", "emp_id", "password"):
                if k in file_cfg and file_cfg[k]:
                    cfg[k] = file_cfg[k]
            if isinstance(file_cfg.get("printers"), dict):
                cfg["printers"].update(file_cfg["printers"])
            cfg["api_url"] = str(cfg["api_url"]).rstrip("/")
        except Exception as e:
            logger.error(f"Failed to read {path}: {e}")
    return cfg


def is_configured(cfg) -> bool:
    has_login = bool(cfg.get("agent_token") or cfg.get("password"))
    has_printer = any(str(v).strip() for v in cfg["printers"].values())
    return has_login and has_printer


def save_config(cfg):
    path = config_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    keep = {k: cfg[k] for k in ("api_url", "poll_interval", "max_job_age_min", "tenant", "emp_id", "password", "printers")}
    path.write_text(json.dumps(keep, indent=2), encoding="utf-8")
    return path


# ==============================================================================
# Printing
# ==============================================================================
ESC = b"\x1b"
GS = b"\x1d"
INIT_PRINTER = ESC + b"@"
CUT_PAPER = GS + b"V\x00"
BIG_ON = GS + b"!\x11"   # double width + height
BIG_OFF = GS + b"!\x00"


def send_raw(target: str, payload: bytes, timeout=5) -> bool:
    host, port = target.rsplit(":", 1)
    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.sendall(payload)
    return True


class EscPosRouter:
    """Routes print jobs by station ('kitchen', 'bar', 'counter') to the thermal printers.
    A station with no printer of its own prints on the counter printer."""

    def __init__(self, station_map: dict):
        self.station_map = {k.lower(): str(v).strip() for k, v in station_map.items() if v and str(v).strip()}
        if not self.station_map:
            logger.warning("No printers configured: jobs will only be shown on screen (console mode).")

    def target_for(self, station: str):
        st = (station or "kitchen").lower()
        return (self.station_map.get(st) or self.station_map.get("counter")
                or ("console" if not self.station_map else None))

    @staticmethod
    def _build_escpos_bytes(text: str) -> bytes:
        body = text.replace("৳", "Tk ").encode("ascii", errors="replace")
        return INIT_PRINTER + body + b"\n\n\n\n" + CUT_PAPER

    def send(self, station: str, text: str, job_type: str = "receipt") -> bool:
        st = (station or "kitchen").lower()
        target = self.target_for(st)
        if not target:
            logger.error(f"No printer for station '{st}' and no counter printer. Job left pending.")
            return False
        logger.info(f"Routing [{st.upper()}] ({job_type}) -> {target}")

        if target == "console":
            print(f"\n--- [STATION: {st.upper()} | TYPE: {job_type}] ---\n{text}\n--- [CUT PAPER] ---\n")
            return True

        payload = self._build_escpos_bytes(text)

        # LAN thermal printer, e.g. "192.168.1.50:9100"
        if ":" in target and not target.startswith("lp:") and not target.startswith("/dev/"):
            try:
                send_raw(target, payload)
                logger.info(f"Printed to LAN printer {target}")
                return True
            except Exception as e:
                logger.error(f"LAN printer {target} failed: {e}")
                return False

        # OS printer queue via `lp` (macOS / Linux), e.g. "lp:Kitchen_Thermal"
        if target.startswith("lp:"):
            queue_name = target[3:].strip()
            try:
                proc = subprocess.run(["lp", "-d", queue_name, "-o", "raw"], input=payload, capture_output=True, timeout=10)
                if proc.returncode == 0:
                    logger.info(f"Printed to OS queue '{queue_name}'")
                    return True
                logger.error(f"lp failed for '{queue_name}': {proc.stderr.decode(errors='ignore')}")
            except Exception as e:
                logger.error(f"OS printer '{queue_name}' failed: {e}")
            return False

        # Raw device path (Linux), e.g. "/dev/usb/lp0"
        try:
            with open(target, "wb") as dev:
                dev.write(payload)
            logger.info(f"Printed to device {target}")
            return True
        except Exception as e:
            logger.error(f"Device {target} failed: {e}")
            return False


def print_test_pages(router: EscPosRouter):
    now = datetime.now().strftime("%d %b %Y %H:%M")
    ok_all = True
    for station in ("kitchen", "bar", "counter"):
        target = router.target_for(station) or "-"
        text = (f"=== TEST PRINT: {station.upper()} ===\n"
                f"Crown Coffee print agent\n"
                f"Printer: {target}\n{now}\n"
                f"{station.title()} tickets will print here.\n")
        ok = router.send(station, text, "test")
        print(f"  {station:8s} -> {target:22s} {'OK' if ok else 'FAILED'}")
        ok_all = ok_all and ok
    return ok_all


# ==============================================================================
# Finding printers on the network
# ==============================================================================
def local_ipv4s():
    """This PC's LAN addresses (no traffic is sent)."""
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.add(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except Exception:
        pass
    return sorted(ip for ip in ips if ip and not ip.startswith("127.") and not ip.startswith("169.254."))


def _port_open(host, port, timeout):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except Exception:
        return False


def scan_printers(timeout=0.4):
    """Every device on this PC's network(s) with port 9100 open, e.g. ["192.168.1.50:9100"].
    CROWNPRINT_SCAN="host:port,host:port" replaces the scan (for testing)."""
    override = os.getenv("CROWNPRINT_SCAN")
    if override:
        cands = [c.strip() for c in override.split(",") if c.strip()]
        return [c for c in cands if _port_open(c.rsplit(":", 1)[0], int(c.rsplit(":", 1)[1]), 1)]

    hosts = []
    for ip in local_ipv4s():
        net = ipaddress.ip_network(f"{ip}/24", strict=False)
        hosts += [str(h) for h in net.hosts() if str(h) != ip]
    found = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=128) as ex:
        for h, ok in ex.map(lambda h: (h, _port_open(h, PRINTER_PORT, timeout)), hosts):
            if ok:
                found.append(f"{h}:{PRINTER_PORT}")
    return sorted(set(found), key=lambda t: ipaddress.ip_address(t.rsplit(":", 1)[0]))


# ==============================================================================
# Server
# ==============================================================================
def login(cfg: dict):
    """Returns (token, name, role) or (None, error_message, None)."""
    body = {"tenant": cfg["tenant"], "password": cfg["password"]}
    if cfg.get("emp_id"):
        body["emp_id"] = cfg["emp_id"]
    req = urllib.request.Request(f"{cfg['api_url']}/auth/login", data=json.dumps(body).encode("utf-8"),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            d = json.loads(r.read().decode())
            return d.get("token", ""), d.get("name"), d.get("role")
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            return None, "Wrong password", None
        if e.code == 429:
            return None, "Too many tries, wait a minute", None
        return None, f"Server error {e.code}", None
    except Exception as e:
        return None, f"Cannot reach {cfg['api_url']} ({e})", None


def login_for_token(cfg: dict) -> str:
    if cfg.get("agent_token"):
        return cfg["agent_token"]
    if not cfg.get("password"):
        return ""
    token, name, role = login(cfg)
    if token:
        logger.info(f"Signed in as {name} ({role})")
        return token
    logger.error(f"Sign-in failed: {name}")
    return ""


def fetch_pending_jobs(api_url: str, token: str):
    req = urllib.request.Request(f"{api_url}/printers/jobs?status=pending", headers={"Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=8) as response:
            if response.status == 200:
                return json.loads(response.read().decode())
    except urllib.error.HTTPError as e:
        if e.code == 401:
            return None  # sign in again
        logger.warning(f"HTTP {e.code} checking print jobs")
    except Exception as e:
        logger.warning(f"Error checking print jobs: {e}")
    return []


def ack_job(api_url: str, job_id: int, token: str):
    req = urllib.request.Request(f"{api_url}/printers/jobs/{job_id}/ack", data=b"{}",
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as response:
            return response.status == 200
    except Exception as e:
        logger.error(f"Failed to ack job {job_id}: {e}")
    return False


def job_age_minutes(job: dict):
    """Minutes since the job was created (server time is UTC), or None if unknown."""
    try:
        created = datetime.fromisoformat(str(job.get("created_at")))
        if created.tzinfo is None:
            created = created.replace(tzinfo=timezone.utc)
        return (datetime.now(timezone.utc) - created).total_seconds() / 60
    except Exception:
        return None


# ==============================================================================
# Windows: start with Windows
# ==============================================================================
def autostart_command():
    if FROZEN:
        return f'"{sys.executable}"'
    return f'"{sys.executable}" "{Path(__file__).resolve()}"'


def set_autostart(enable: bool) -> bool:
    if os.name != "nt":
        return False
    try:
        import winreg
        key = winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Run", 0, winreg.KEY_SET_VALUE)
        if enable:
            winreg.SetValueEx(key, APP_NAME, 0, winreg.REG_SZ, autostart_command())
        else:
            try:
                winreg.DeleteValue(key, APP_NAME)
            except FileNotFoundError:
                pass
        winreg.CloseKey(key)
        return True
    except Exception as e:
        print(f"  Could not set auto-start: {e}")
        return False


# ==============================================================================
# First-run setup
# ==============================================================================
def ask(prompt, default=""):
    try:
        ans = input(f"{prompt}{f' [{default}]' if default else ''}: ").strip()
    except EOFError:
        ans = ""
    return ans or default


def ask_secret(prompt):
    try:
        return getpass.getpass(f"{prompt}: ") if sys.stdin.isatty() else input(f"{prompt}: ")
    except EOFError:
        raise SystemExit("Setup cancelled.")


def print_label(target: str, number: int) -> bool:
    payload = (INIT_PRINTER + BIG_ON + f"\n  PRINTER {number}\n".encode() + BIG_OFF
               + f"\n{target}\nCrown Coffee setup\n\n\n\n".encode() + CUT_PAPER)
    try:
        return send_raw(target, payload)
    except Exception as e:
        print(f"  Could not print on {target}: {e}")
        return False


def pick_number(prompt, n, allow_none=False):
    while True:
        a = ask(prompt)
        if allow_none and a in ("", "0"):
            return None
        if a.isdigit() and 1 <= int(a) <= n:
            return int(a)
        print(f"  Please type a number from 1 to {n}{' (or press Enter for none)' if allow_none else ''}.")


def run_setup(cfg) -> dict:
    line = "=" * 52
    print(f"\n{line}\n  Crown Coffee printer setup\n{line}")

    # 1. Sign in
    print("\nStep 1 of 3: sign in to crownpointofsale.online")
    print("  Use the Cashier password (not the owner password).")
    while True:
        cfg["password"] = ask_secret("  Password")
        if not cfg["password"]:
            continue
        token, name, role = login(cfg)
        if token:
            print(f"  OK, signed in as {name} ({role}).")
            if role == "owner":
                print("  Note: this is the OWNER account. A cashier account is safer on a shared PC.")
            break
        print(f"  {name}. Try again.")

    # 2. Find printers
    print("\nStep 2 of 3: looking for printers on this network (about 10 seconds)...")
    while True:
        found = scan_printers()
        if found:
            break
        print("  No printers found. Check they are switched on and their network cable is in the router.")
        manual = ask("  Press Enter to search again, or type a printer IP (e.g. 192.168.1.50)")
        if manual:
            found = [manual if ":" in manual else f"{manual}:{PRINTER_PORT}"]
            break

    print(f"  Found {len(found)} printer{'s' if len(found) != 1 else ''}. Printing a number on each...")
    for i, t in enumerate(found, 1):
        ok = print_label(t, i)
        print(f"   {i}. {t}  {'printed' if ok else 'did NOT print'}")

    # 3. Which is which
    print("\nStep 3 of 3: which printer is where?")
    printers = {"kitchen": "", "bar": "", "counter": ""}
    if len(found) == 1:
        print("  Only one printer: kitchen tickets, bar tickets and bills will all print on it.")
        printers["counter"] = found[0]
    else:
        print("  Look at the slips that just came out ('PRINTER 1', 'PRINTER 2', ...).")
        k = pick_number("  Kitchen printer number", len(found))
        c = pick_number("  Counter printer number (bills)", len(found))
        b = None
        if len(found) > 2:
            b = pick_number("  Bar printer number (press Enter if bar tickets go to the counter)", len(found), allow_none=True)
        printers.update(kitchen=found[k - 1], counter=found[c - 1], bar=found[b - 1] if b else "")
        if not b:
            print("  Bar tickets (coffee, shakes) will print at the counter.")
    cfg["printers"] = printers

    path = save_config(cfg)
    print(f"\n  Saved. (settings file: {path})")

    if os.name == "nt":
        if ask("\nStart CrownPrint automatically when this PC turns on? (Y/n)", "Y").lower().startswith("y"):
            if set_autostart(True):
                print("  Done: it will start with Windows.")

    print("\nPrinting a test slip on each printer...")
    print_test_pages(EscPosRouter(printers))
    print(f"\n{line}\n  Setup finished. Keep this window open (you can minimise it).\n{line}\n")
    return cfg


# ==============================================================================
# Main loop
# ==============================================================================
async def run_agent(cfg):
    logger.info(f"Crown Coffee print agent running. API: {cfg['api_url']} | Printers: {cfg['printers']}")
    router = EscPosRouter(cfg["printers"])
    max_age = int(cfg.get("max_job_age_min") or 0)
    token = login_for_token(cfg)
    last_error_log = 0.0

    while True:
        try:
            if not token:
                token = login_for_token(cfg)
            if token:
                jobs = fetch_pending_jobs(cfg["api_url"], token)
                if jobs is None:
                    token = login_for_token(cfg)
                else:
                    for j in jobs:
                        age = job_age_minutes(j)
                        if max_age and age is not None and age > max_age:
                            # A ticket from hours ago is no use in the kitchen: mark it done without printing.
                            logger.warning(f"Skipping old Job #{j['id']} ({j['type']}, order #{j['order_id']}, {age:.0f} min old)")
                            ack_job(cfg["api_url"], j["id"], token)
                            continue
                        logger.info(f"Job #{j['id']} | {j['type']} | Order #{j['order_id']}")
                        if router.send(j.get("station", "kitchen"), j["payload"], j["type"]):
                            ack_job(cfg["api_url"], j["id"], token)
        except Exception as e:  # never die on one bad job or a network blip
            if time.time() - last_error_log > 60:
                logger.error(f"Unexpected error, carrying on: {e}")
                last_error_log = time.time()
        await asyncio.sleep(cfg["poll_interval"])


def main():
    args = sys.argv[1:]
    cfg = load_config()

    if "--test" in args:
        ok = print_test_pages(EscPosRouter(cfg["printers"]))
        if FROZEN:
            ask("\nPress Enter to close")
        sys.exit(0 if ok else 1)

    if "--setup" in args or not is_configured(cfg):
        cfg = run_setup(cfg)

    try:
        asyncio.run(run_agent(cfg))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:  # show the error instead of a window that just vanishes
        print(f"\nCrownPrint stopped: {e}")
        if FROZEN:
            ask("Press Enter to close")
        raise
