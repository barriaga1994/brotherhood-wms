# BDX — Brotherhood Distribution Xpress (standalone)

A real, working warehouse management system you can host yourself.
Node.js + Express + SQLite (single-file database, no external
database required). Repo/service name stays `brotherhood-wms`.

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
- Private Customer View (code-only): each customer has a unique
  random code (`BH-XXXX-XXXX`). A customer enters just their code
  — no company is picked, and no list of customers is shown, so a
  customer never sees what other customers BDX works with.
  The code alone identifies their company, and they see only their
  own units. A wrong code is rejected by the server (401).
  Internal notes are hidden from customers. There is no public
  client directory endpoint at all. Ops can view, copy, and
  regenerate each code in Ops → Clients.
- Excel export: a real formatted `.xlsx` (not CSV) — full headers,
  wide columns, wrapped header row, frozen top row, filters, dates
  as real Excel dates (`mm/dd/yyyy`), Still Out in bold orange.
  The export also includes the new detail fields and an Archived
  column. By default it exports active units only; add
  `?archived=all` to the export URL to include archived units too,
  or `?archived=1` for archived units only.
- Archive (not Delete): an admin can Archive a unit from its card.
  It leaves the active Inventory list, the On Hand counts, the
  dashboard stats, and the customer's active list — but the full
  record stays saved in the database. Use the **Archived** button
  in Inventory to see archived units, search them, and Restore
  them (admin only; team users get 403 on archive/restore, same
  as Delete). Delete still permanently removes a unit, so use
  Archive for picked-up / finished units you want to keep on file.
  Archived records are tiny (a few hundred bytes each) — even
  thousands of them use only a few MB of the 1 GB disk.
- Unit detail fields (all optional, blank by default — nothing is
  invented): Load Type (Floor Loaded / Palletized / Crates / Loose /
  Other), Hazmat (yes/no + class / UN number details, shown only
  when Hazmat is yes), Out of Gauge (yes/no), Piece Count, Weight
  (lbs), Seal Number, and Damage / Exceptions. Damage / Exceptions
  is visible to the customer, so they see it before pickup, not
  after. Internal notes stay ops-only and hidden from customers.
  The fields are on each unit card (Ops and Customer View), in the
  Add/Edit Unit form, and in the Excel export. There is no
  warehouse bay/row location field — not yet.
- Customer Notes: in Private Customer View, a customer can leave
  a special note on one of their own units — pickup instructions,
  special handling, etc. Each unit card shows their previous notes
  (newest first) and a small box with a **Leave a note** button;
  the note saves immediately and shows on the card. Ops (admin and
  team) see customer notes on the unit card in the Ops view,
  labelled "Customer note" with the date. Ops cannot reply to or
  edit customer notes in this build — they are read-only for ops.
  A customer can only add/read notes on their own client's units
  (another client's unit returns 404); empty notes and notes over
  1000 characters are rejected. Internal ops Notes stay hidden
  from customers, as before.

## Team Logins

There is exactly one admin: the user named `admin` (Bryan). The
admin is the only one with full control. Team members each get
their own username and password — they do **not** share the admin
password — and new users are always created as `team`, never as a
second admin.

How the admin adds a team member: log in as `admin`, go to
Ops → **Team**, enter a username and a password (8+ characters),
click **Add team member**. The admin can also reset a team member's
password (Reset Password) or remove them (Remove) from the same
tab. The admin user itself cannot be removed or reset from the
Team tab; the admin changes their own password in
Ops → Clients → Change Ops Password.

What team members CAN do: view the dashboard/stats, search and
filter, add and edit units, bulk add, Mark Ready / Mark Picked Up /
Mark Empty Returned / Hold, export to Excel, and change their own
password.

What team members CANNOT do (the server returns 403, not just a
hidden button): add or delete clients, regenerate customer codes,
delete units, or list/create/delete/reset team users.

Customer access codes are admin-only: only the admin sees a
customer's private code, in the UI or in the API. Team users get
the client list and counts, but `GET /api/clients` omits
`access_code` entirely for them, and the Clients tab hides the
code, Copy, and Regenerate buttons for team users.

Login is slow on Render (~13 seconds, bcrypt) — click Log in once
and wait; clicking again or refreshing starts it over.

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
