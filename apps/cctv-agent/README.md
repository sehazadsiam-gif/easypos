# Crown POS CCTV agent

Runs on one computer in the café (Mac, Windows or a mini PC) on the **same Wi-Fi/network as the cameras**.
It finds people in each camera picture with a small AI model (YOLO), counts how many sit inside each table
outline you drew in **CCTV → Setup**, and sends those counts to crownpointofsale.online.

Only counts and one small picture every 15 s leave the café. No video is uploaded or recorded, and nobody is identified.

## Set up (once)

1. In the app: **CCTV → Setup → Make agent key**. Copy the key (it is shown once).
2. In the app: add a camera. Note its key (`cam1`, `cam2`, …).
3. On the café computer, in this folder:
   ```bash
   python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
   cp cameras.example.json cameras.json
   ```
4. Edit `cameras.json`: paste the agent key, and give each camera key its stream address.
   - Hikvision: `rtsp://admin:PASSWORD@CAMERA-IP:554/Streaming/Channels/102` (102 = the smaller sub-stream, best)
   - Dahua: `rtsp://admin:PASSWORD@CAMERA-IP:554/cam/realmonitor?channel=1&subtype=1`
   - A test video file path, or `0` for the computer's own webcam, also works.
5. Run it: `.venv/bin/python agent.py`
6. Back in the app, after ~15 s the camera picture appears in **Setup**: click around each table to draw its outline.

Try the screen without cameras: `.venv/bin/python agent.py --demo` (made-up guests).

`cameras.json` holds camera passwords: keep it on this computer only (it is git-ignored).
