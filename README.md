# Brotherhood Transport — Warehouse Management System (standalone)

A real, working WMS you can host yourself. Node.js + Express + SQLite
(single-file database, no external database required).

## What it does

- Multi-client warehouse inventory: Hellmann (34 real units, seeded) plus
  C.H. Robinson, Dachser, A.M. World, Bruzzone, Nolan Transport,
  Onboard Logistics, Traffix (start empty). Add customers anytime.
- Per-unit lifecycle: Container No., Client, Status (Received / In
  Warehouse / Ready for Pickup / On Hold / Picked Up), Location,
  Description, Date Picked Up From Port, Date Received,
  Date Ready for Pickup, Date Picked Up From Warehouse,
  Date Empty Returned To Port. A blank empty-return date shows as
  **Still Out** — never a guessed date.
- Ops dashboard: On Hand, Ready for Pickup, Empties Still Out,
  Aging 7+ Days, per-client counts, search/filter, Mark Ready /
  Mark Picked Up / Mark Empty Returned / Hold, Edit / Delete,
  single add and bulk paste.
- Private Customer View: each customer has a unique random code
  (`BH-XXXX-XXXX`). A customer enters their code to see only their
  own units. A wrong code — or another customer's code — is rejected
  by the server. Internal notes are hidden from customers.
  Ops can view, copy, and regenerate each code in Ops → Clients.
- Excel export: a real formatted `.xlsx` (not CSV) — full headers,
  wide columns, wrapped header row, frozen top row, filters, dates
  as real Excel dates (`mm/dd/yyyy`), Still Out in bold orange.

## Quick start (local)

```bash
cd brotherhood-wms-standalone
npm install
cp .env.example .env        # then edit .env — set a strong OPS_INITIAL_PASSWORD and SESSION_SECRET
npm run seed                # creates data/wms.db with the 8 clients + 34 Hellmann units
npm start                   # http://localhost:3000
```

On first start, if no ops user exists, one is created:
username `admin`, password from `OPS_INITIAL_PASSWORD` in `.env`
(if that is unset, a random password is printed once in the server
log — change it immediately). Change the password after logging in:
Ops → Change Password. Passwords are stored hashed (bcrypt), never
in plain text in the code or the database.

The seeded Hellmann units have **no dates** — all dates start blank,
and all 34 empties show as Still Out until you enter real dates.

## Hosting

Any host that runs Node.js 22+ works. Examples:

- **VPS (e.g. DigitalOcean / Linode / Hetzner):** install Node 22+,
  copy this folder, `npm install`, set `.env`, `npm run seed`,
  run with `pm2 start server.js` or a systemd service, and put
  nginx/Caddy in front with HTTPS. Keep port 3000 private.
- **Render / Railway / Fly.io:** create a Node web service from this
  folder, set the environment variables from `.env.example`, add a
  persistent disk/volume mounted at `data/` (otherwise the SQLite
  file is lost on redeploy), set the start command to `npm start`.

Environment variables (see `.env.example`):
`PORT` (default 3000), `SESSION_SECRET` (required in production),
`OPS_INITIAL_PASSWORD`, `DB_PATH` (default `data/wms.db`).

## Backup

The whole system is one file: `data/wms.db`. Back it up by copying
that file while the server is stopped, or on a schedule (e.g. nightly
`cp data/wms.db backups/wms-$(date +%F).db`). To restore, stop the
server, replace `data/wms.db` with the backup, and restart.

## Files

- `server.js` — Express server, API, auth, customer-code checks, Excel export
- `seed.js` — creates the database with the 8 clients + 34 Hellmann units
- `env.js` — minimal `.env` loader (no dependency)
- `test-smoke.js` — automated test (`npm test`): login, add client/unit, dates, customer-code isolation, Excel export
- `public/` — the browser app (no build step): `index.html`, `styles.css`, `app.js`
- `data/wms.db` — the SQLite database (created by `npm run seed`; not in git)

## Security notes

- Ops login is required for all inventory changes and exports.
- Customer codes are random per customer, stored in the database,
  and checked server-side. Customers never see other clients, codes,
  or internal notes.
- Do not commit `.env` or `data/wms.db` (both are gitignored).
  Use HTTPS in production; the app sets secure-ish session cookies
  automatically when `NODE_ENV=production`.
