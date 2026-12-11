# EasyPOS Local ESC/POS Print Agent

Standalone daemon that connects to the EasyPOS API via HTTP polling or WebSockets and writes raw ESC/POS bytes directly to kitchen and counter thermal printers (USB, Network/LAN, Bluetooth).

### Configuration
Set environment variables:
- `EASYPOS_API_URL`: Backend URL (e.g. `http://localhost:8000` or `https://crownpointofsale.online/api`)
- `EASYPOS_AGENT_TOKEN`: JWT Auth token of a POS terminal/user
- `POLL_INTERVAL_SEC`: Check frequency in seconds (default: 3)

### Run
```bash
python3 agent.py
```

## Crown Coffee setup: CrownPrint.exe (Windows PC + LAN printers)

1. On the café PC, open the GitHub release **"print-agent"** and download **CrownPrint.exe**
   (it is rebuilt automatically whenever this folder changes on `main`).
2. Put it somewhere permanent, e.g. `C:\CrownPrint\CrownPrint.exe`, and double-click it.
   If Windows shows "Windows protected your PC", click **More info → Run anyway** (the file isn't code-signed).
3. The setup asks:
   - the **Cashier** password (use the cashier account, not the owner);
   - it then finds the printers on the network by itself and prints **PRINTER 1 / PRINTER 2** on each;
   - type which number is the **kitchen** and which is the **counter**. Bar tickets print at the counter.
   - "Start automatically when this PC turns on?" → press Enter (yes).
4. It prints a test slip on each printer and starts working. Keep the window open (minimise it).

Later: `CrownPrint.exe --setup` redoes the setup (new printer, new password); `CrownPrint.exe --test` prints test slips.
Settings are kept in `%APPDATA%\CrownPrint\printers.json`.

Jobs older than `max_job_age_min` (default 60 minutes) are skipped, so old tickets never
print by surprise. If a printer is off, its jobs wait and print once it is back (within that hour).

Running from source instead: `python agent.py` (Python 3.9+, no extra packages) does the same setup.
