# EasyPOS
Cloud POS for cafés and restaurants. This is the **Phase 0/1 starter**: working login, shifts, menu, orders, payments and a daily report.

## Run in Antigravity (2 terminals)
**API** (Python 3.11+)
```
cd apps/api
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```
**Web** (Node 18+)
```
cd apps/web
npm install
npm run dev
```
Open http://localhost:5173. Demo login: tenant `crown`, employee `1001`, password `admin123`. API docs: http://localhost:8000/docs

Default DB is SQLite (`easypos.db`). For Postgres: `docker compose up -d db`, then set `DATABASE_URL=postgresql+psycopg://easypos:easypos@localhost:5432/easypos` and `pip install psycopg[binary]`.

## Included
Login (JWT) · multi-tenant `tenant_id` on every table · shifts (open/close, cash) · menu items (Kitchen/Bar station) · dine-in table layout + takeaway/delivery slots · orders with VAT/service charge in paisa · idempotent order create (`client_uuid`) · payments with change · per-shift daily report · no delete endpoints (append-only direction).

## Next (see AGENTS.md and docs/SPEC.md)
Offline outbox sync · recipes + inventory + Daily Bazar · KOT/receipt print agent · voids/refunds with manager PIN · roles enforcement · Postgres RLS · super-admin · billing.

Before production: change `JWT_SECRET`, enable HTTPS, set up off-server backups.

## Bazaar requisitions (chef → AI → approval → WhatsApp)
- **Chef** logs in with their own password and types the bazaar list like a WhatsApp message.
- The list is split into items and sorted by shop. With `GEMINI_API_KEY` set on the API, Google Gemini (free tier) does the sorting (Bangla/Banglish/typos); without it, a basic offline sorter runs and flags anything it can't place.
- **Owner/Manager** opens **Bazaar Approvals**, edits quantities or shops, taps **Approve & send**, then taps **Send on WhatsApp** for each shop. That opens your own WhatsApp with the order already typed (wa.me link); you press Send.
- Every approved item→shop choice is remembered, so the same item goes to the same shop next time.
- Setup: **Bazaar Approvals → Shops** (name, WhatsApp number, what they sell) and **Chefs** (owner adds chef logins).
- Env: `GEMINI_API_KEY` (optional, free key from aistudio.google.com, turns on AI sorting), `GEMINI_MODEL` (default `gemini-3.8-flash`). If the free daily limit is used up, lists still go through with basic sorting.

## Staying signed in
Each device stays signed in (token renewed while in use, `TOKEN_HOURS`, default 72 h without use). After 10 min idle
(owner/manager) or 30 min (cashier/chef) the screen locks; the same person's PIN unlocks it, even offline.
"Switch user" or Log Out signs the device out.

## Backups
The `backup` service dumps the database every night at 21:00 UTC (03:00 Dhaka) into the `backups` volume and keeps 14 days
(`BACKUP_HOUR_UTC`, `BACKUP_KEEP_DAYS`). The owner of the `BACKUP_TENANT` business (default `crown`) sees **Data backup**
on the home screen: "Back up now" and Download. Keep downloaded copies off the server (Google Drive).

Restore (overwrites the database; stop the api first):
```
docker compose stop api
docker compose cp crown-2026-12-05-nightly.dump db:/tmp/r.dump
docker compose exec db pg_restore -U easypos -d easypos --clean --if-exists /tmp/r.dump
docker compose start api
```

## Auto-deploy
`.github/workflows/deploy.yml` runs the tests and the web build on every push to `main`, then calls Coolify's deploy
webhook. Add repository secrets `COOLIFY_WEBHOOK` and `COOLIFY_TOKEN`; without them it only tests.
