// Brotherhood Transport WMS — standalone server.
// Node.js + Express + SQLite (node:sqlite, no external DB).
// Run: npm run seed && npm start   ->  http://localhost:3000
require('./env.js');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const { DatabaseSync } = require('node:sqlite');

const PORT = parseInt(process.env.PORT || '3000', 10);
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'wms.db');
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-only-change-me';
if (process.env.NODE_ENV === 'production' && SESSION_SECRET === 'dev-only-change-me') {
  console.warn('WARNING: SESSION_SECRET is the dev default. Set a long random SESSION_SECRET in production.');
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
// Create tables if the DB is fresh (seed.js does the same + seeds data).
require('./seed.js').init();

const app = express();app.set('trust proxy', 1);
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 12 * 60 * 60 * 1000,
  },
}));
app.use(express.static(path.join(__dirname, 'public')));

const STATUSES = ['Received', 'In Warehouse', 'Ready for Pickup', 'On Hold', 'Picked Up'];
const DATE_FIELDS = ['port_pickup_date', 'received_date', 'ready_date', 'picked_up_date', 'empty_return_date'];

function validDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'invalid';
  const d = new Date(v + 'T00:00:00Z');
  return isNaN(d.getTime()) ? 'invalid' : v;
}
function requireOps(req, res, next) {
  if (req.session && req.session.opsUser) return next();
  return res.status(401).json({ error: 'Ops login required' });
}
function unitRow(r) {
  if (!r) return null;
  return {
    id: r.id, client_id: r.client_id, client: r.client_name,
    container_no: r.container_no, status: r.status,
    location: r.location || '', description: r.description || '',
    notes: r.notes || '',
    port_pickup_date: r.port_pickup_date || null,
    received_date: r.received_date || null,
    ready_date: r.ready_date || null,
    picked_up_date: r.picked_up_date || null,
    empty_return_date: r.empty_return_date || null,
    empty_status: r.empty_return_date ? 'Returned' : 'Still Out',
    created_at: r.created_at, updated_at: r.updated_at,
  };
}
function customerUnitRow(r) {
  // Customer view: no internal notes, no other-client data.
  const u = unitRow(r);
  delete u.notes;
  return u;
}
function daysOnHand(r) {
  const start = r.received_date || r.port_pickup_date || r.created_at?.slice(0, 10);
  if (!start) return null;
  const end = r.picked_up_date || new Date().toISOString().slice(0, 10);
  return Math.max(0, Math.round((new Date(end) - new Date(start)) / 86400000));
}

// ---------- Ops auth ----------
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username));
  if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username or password' });
  }
  req.session.opsUser = user.username;
  res.json({ ok: true, username: user.username });
});
app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});
app.get('/api/auth/me', (req, res) => {
  res.json({ loggedIn: !!(req.session && req.session.opsUser), username: req.session?.opsUser || null });
});
app.post('/api/auth/change-password', requireOps, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(req.session.opsUser);
  if (!user || !bcrypt.compareSync(String(currentPassword || ''), user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?')
    .run(bcrypt.hashSync(String(newPassword), 12), user.id);
  res.json({ ok: true });
});

// ---------- Clients (ops) ----------
app.get('/api/clients', requireOps, (req, res) => {
  const rows = db.prepare(
    `SELECT c.id, c.name, c.access_code,
            COUNT(u.id) AS unit_count,
            SUM(CASE WHEN u.status != 'Picked Up' THEN 1 ELSE 0 END) AS on_hand,
            SUM(CASE WHEN u.empty_return_date IS NULL AND u.id IS NOT NULL THEN 1 ELSE 0 END) AS still_out
     FROM clients c LEFT JOIN units u ON u.client_id = c.id
     GROUP BY c.id ORDER BY c.name`).all();
  res.json(rows);
});
app.post('/api/clients', requireOps, (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) return res.status(400).json({ error: 'Client name required' });
  const { randomCode } = require('./seed.js');
  try {
    const info = db.prepare('INSERT INTO clients (name, access_code) VALUES (?, ?)')
      .run(name, randomCode());
    res.status(201).json(db.prepare('SELECT * FROM clients WHERE id = ?').get(info.lastInsertRowid));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'A client with that name already exists' });
    throw e;
  }
});
app.post('/api/clients/:id/regenerate-code', requireOps, (req, res) => {
  const { randomCode } = require('./seed.js');
  const code = randomCode();
  const info = db.prepare('UPDATE clients SET access_code = ? WHERE id = ?').run(code, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Client not found' });
  res.json({ ok: true, access_code: code });
});
app.put('/api/clients/:id', requireOps, (req, res) => {
  const name = String(req.body?.name || '').trim();
  const code = String(req.body?.access_code || '').trim().toUpperCase();
  if (name) {
    try { db.prepare('UPDATE clients SET name = ? WHERE id = ?').run(name, req.params.id); }
    catch (e) { if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'A client with that name already exists' }); throw e; }
  }
  if (code) {
    if (!/^BH-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)) return res.status(400).json({ error: 'Code must look like BH-XXXX-XXXX' });
    db.prepare('UPDATE clients SET access_code = ? WHERE id = ?').run(code, req.params.id);
  }
  const row = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Client not found' });
  res.json(row);
});
app.delete('/api/clients/:id', requireOps, (req, res) => {
  const n = db.prepare('SELECT COUNT(*) AS n FROM units WHERE client_id = ?').get(req.params.id).n;
  if (n > 0) return res.status(400).json({ error: 'Client still has ' + n + ' unit(s). Move or delete them first.' });
  const info = db.prepare('DELETE FROM clients WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Client not found' });
  res.json({ ok: true });
});

// ---------- Units (ops) ----------
app.get('/api/units', requireOps, (req, res) => {
  const { client_id, status, q } = req.query;
  let sql = `SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id WHERE 1=1`;
  const params = [];
  if (client_id) { sql += ' AND u.client_id = ?'; params.push(client_id); }
  if (status) { sql += ' AND u.status = ?'; params.push(status); }
  if (q) { sql += ' AND (u.container_no LIKE ? OR u.location LIKE ? OR u.description LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  sql += ' ORDER BY c.name, u.container_no';
  const rows = db.prepare(sql).all(...params);
  res.json(rows.map(r => ({ ...unitRow(r), days_on_hand: daysOnHand(r) })));
});
app.get('/api/stats', requireOps, (req, res) => {
  const total = db.prepare('SELECT COUNT(*) AS n FROM units').get().n;
  const onHand = db.prepare("SELECT COUNT(*) AS n FROM units WHERE status != 'Picked Up'").get().n;
  const ready = db.prepare("SELECT COUNT(*) AS n FROM units WHERE status = 'Ready for Pickup'").get().n;
  const stillOut = db.prepare('SELECT COUNT(*) AS n FROM units WHERE empty_return_date IS NULL').get().n;
  const returned = db.prepare('SELECT COUNT(*) AS n FROM units WHERE empty_return_date IS NOT NULL').get().n;
  const pickedUp = db.prepare("SELECT COUNT(*) AS n FROM units WHERE status = 'Picked Up'").get().n;
  const aging = db.prepare(`SELECT COUNT(*) AS n FROM units WHERE status != 'Picked Up'
    AND date(coalesce(received_date, port_pickup_date, created_at)) <= date('now', '-7 days')`).get().n;
  const perClient = db.prepare(
    `SELECT c.id, c.name, COUNT(u.id) AS total,
            SUM(CASE WHEN u.status != 'Picked Up' THEN 1 ELSE 0 END) AS on_hand,
            SUM(CASE WHEN u.empty_return_date IS NULL AND u.id IS NOT NULL THEN 1 ELSE 0 END) AS still_out
     FROM clients c LEFT JOIN units u ON u.client_id = c.id GROUP BY c.id ORDER BY c.name`).all();
  res.json({ total, on_hand: onHand, ready, empties_still_out: stillOut, empties_returned: returned, picked_up: pickedUp, aging_7_plus: aging, clients: db.prepare('SELECT COUNT(*) AS n FROM clients').get().n, per_client: perClient });
});
function parseUnitBody(body) {
  const out = {};
  out.container_no = String(body.container_no || '').trim().toUpperCase();
  out.status = STATUSES.includes(body.status) ? body.status : 'In Warehouse';
  out.location = String(body.location || '').trim();
  out.description = String(body.description || '').trim();
  out.notes = String(body.notes || '').trim();
  for (const f of DATE_FIELDS) {
    const v = validDate(body[f]);
    if (v === 'invalid') throw new Error('Invalid date for ' + f + ' (use YYYY-MM-DD)');
    out[f] = v;
  }
  return out;
}
app.post('/api/units', requireOps, (req, res) => {
  let u;
  try { u = parseUnitBody(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!u.container_no) return res.status(400).json({ error: 'Container No. required' });
  if (!req.body.client_id) return res.status(400).json({ error: 'Client required' });
  try {
    const info = db.prepare(`INSERT INTO units
      (client_id, container_no, status, location, description, notes,
       port_pickup_date, received_date, ready_date, picked_up_date, empty_return_date)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(req.body.client_id, u.container_no, u.status, u.location, u.description, u.notes,
        u.port_pickup_date, u.received_date, u.ready_date, u.picked_up_date, u.empty_return_date);
    const row = db.prepare('SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id WHERE u.id = ?').get(info.lastInsertRowid);
    res.status(201).json(unitRow(row));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'That container already exists for this client' });
    throw e;
  }
});
app.post('/api/units/bulk', requireOps, (req, res) => {
  const clientId = req.body?.client_id;
  const text = String(req.body?.text || '');
  if (!clientId) return res.status(400).json({ error: 'Client required' });
  const lines = text.split(/[\r\n,]+/).map(s => s.trim().toUpperCase()).filter(Boolean);
  if (lines.length === 0) return res.status(400).json({ error: 'Paste at least one container number' });
  const insert = db.prepare('INSERT OR IGNORE INTO units (client_id, container_no, status) VALUES (?, ?, ?)');
  let added = 0, skipped = 0;
  for (const no of [...new Set(lines)]) {
    const info = insert.run(clientId, no, 'In Warehouse');
    if (info.changes) added++; else skipped++;
  }
  res.json({ ok: true, added, skipped, total: lines.length });
});
app.put('/api/units/:id', requireOps, (req, res) => {
  let u;
  try { u = parseUnitBody(req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!u.container_no) return res.status(400).json({ error: 'Container No. required' });
  try {
    const info = db.prepare(`UPDATE units SET container_no = ?, status = ?, location = ?, description = ?, notes = ?,
      port_pickup_date = ?, received_date = ?, ready_date = ?, picked_up_date = ?, empty_return_date = ?,
      updated_at = datetime('now') WHERE id = ?`)
      .run(u.container_no, u.status, u.location, u.description, u.notes,
        u.port_pickup_date, u.received_date, u.ready_date, u.picked_up_date, u.empty_return_date, req.params.id);
    if (info.changes === 0) return res.status(404).json({ error: 'Unit not found' });
    const row = db.prepare('SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id WHERE u.id = ?').get(req.params.id);
    res.json(unitRow(row));
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'That container already exists for this client' });
    throw e;
  }
});
app.post('/api/units/:id/action', requireOps, (req, res) => {
  const action = req.body?.action;
  const row = db.prepare('SELECT * FROM units WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Unit not found' });
  const today = new Date().toISOString().slice(0, 10);
  const updates = {
    mark_ready: { status: 'Ready for Pickup', ready_date: row.ready_date || today },
    mark_picked_up: { status: 'Picked Up', picked_up_date: row.picked_up_date || today },
    mark_empty_returned: { empty_return_date: row.empty_return_date || today },
    hold: { status: 'On Hold' },
    unhold: { status: 'In Warehouse' },
  }[action];
  if (!updates) return res.status(400).json({ error: 'Unknown action' });
  const sets = Object.keys(updates).map(k => k + ' = ?').join(', ');
  db.prepare(`UPDATE units SET ${sets}, updated_at = datetime('now') WHERE id = ?`)
    .run(...Object.values(updates), req.params.id);
  const fresh = db.prepare('SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id WHERE u.id = ?').get(req.params.id);
  res.json(unitRow(fresh));
});
app.delete('/api/units/:id', requireOps, (req, res) => {
  const info = db.prepare('DELETE FROM units WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Unit not found' });
  res.json({ ok: true });
});

// ---------- Private Customer View ----------
// Directory lists only names (no codes). Codes are checked server-side.
app.get('/api/customer/directory', (req, res) => {
  res.json(db.prepare('SELECT id, name FROM clients ORDER BY name').all());
});
app.post('/api/customer/login', (req, res) => {
  const clientId = req.body?.client_id;
  const code = String(req.body?.code || '').trim().toUpperCase();
  if (!clientId || !code) return res.status(400).json({ error: 'Choose your company and enter your code' });
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(clientId);
  if (!client) return res.status(404).json({ error: 'Company not found' });
  // Constant-time compare so a wrong code and another customer's code both fail the same way.
  const a = Buffer.from(client.access_code || '');
  const b = Buffer.from(code);
  const match = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!match) return res.status(401).json({ error: 'That code does not match this company' });
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO customer_sessions (token, client_id) VALUES (?, ?)').run(token, client.id);
  res.json({ ok: true, token, client: { id: client.id, name: client.name } });
});
function requireCustomer(req, res, next) {
  const token = String(req.headers['x-customer-token'] || '');
  if (!token) return res.status(401).json({ error: 'Customer code required' });
  const sess = db.prepare('SELECT * FROM customer_sessions WHERE token = ?').get(token);
  if (!sess) return res.status(401).json({ error: 'Invalid or expired customer session' });
  req.customerClientId = sess.client_id;
  next();
}
app.get('/api/customer/units', requireCustomer, (req, res) => {
  const rows = db.prepare(
    'SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id WHERE u.client_id = ? ORDER BY u.container_no')
    .all(req.customerClientId);
  const client = db.prepare('SELECT id, name FROM clients WHERE id = ?').get(req.customerClientId);
  res.json({
    client,
    units: rows.map(r => ({ ...customerUnitRow(r), days_on_hand: daysOnHand(r) })),
    counts: {
      total: rows.length,
      on_hand: rows.filter(r => r.status !== 'Picked Up').length,
      ready: rows.filter(r => r.status === 'Ready for Pickup').length,
      picked_up: rows.filter(r => r.status === 'Picked Up').length,
      still_out: rows.filter(r => !r.empty_return_date).length,
      returned: rows.filter(r => r.empty_return_date).length,
    },
  });
});
app.post('/api/customer/logout', requireCustomer, (req, res) => {
  db.prepare('DELETE FROM customer_sessions WHERE token = ?').run(String(req.headers['x-customer-token'] || ''));
  res.json({ ok: true });
});

// ---------- Excel export (ops only) ----------
app.get('/api/export.xlsx', requireOps, async (req, res) => {
  const clientId = req.query.client_id ? Number(req.query.client_id) : null;
  let sql = 'SELECT u.*, c.name AS client_name FROM units u JOIN clients c ON c.id = u.client_id';
  const params = [];
  if (clientId) { sql += ' WHERE u.client_id = ?'; params.push(clientId); }
  sql += ' ORDER BY c.name, u.container_no';
  const rows = db.prepare(sql).all(...params);
  const clientName = clientId
    ? (db.prepare('SELECT name FROM clients WHERE id = ?').get(clientId)?.name || 'Client')
    : 'All Clients';

  const wb = new ExcelJS.Workbook();
  wb.creator = 'Brotherhood Transport WMS';
  const ws = wb.addWorksheet('Inventory');
  const headers = ['Container', 'Client', 'Status', 'Location', 'Description',
    'Date Picked Up From Port', 'Received', 'Ready for Pickup',
    'Picked Up From Warehouse', 'Date Empty Returned To Port',
    'Empty Status', 'Days On Hand', 'Notes'];
  ws.addRow(headers);
  const headerRow = ws.getRow(1);
  headerRow.height = 38;
  headerRow.eachCell(cell => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F2937' } };
    cell.alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
    cell.border = { bottom: { style: 'thin', color: { argb: 'FF9CA3AF' } } };
  });
  const widths = [16, 18, 16, 14, 30, 17, 14, 17, 18, 18, 13, 13, 34];
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const toDate = v => (v ? new Date(v + 'T00:00:00') : null);
  rows.forEach((r, idx) => {
    const emptyStatus = r.empty_return_date ? 'Returned' : 'Still Out';
    const row = ws.addRow([
      r.container_no, r.client_name, r.status, r.location || '', r.description || '',
      toDate(r.port_pickup_date), toDate(r.received_date), toDate(r.ready_date),
      toDate(r.picked_up_date), toDate(r.empty_return_date),
      emptyStatus, daysOnHand(r), r.notes || '',
    ]);
    row.eachCell((cell, col) => {
      cell.font = { size: 11 };
      cell.alignment = { vertical: 'middle', wrapText: col === 5 || col === 13 };
      if (idx % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
    });
    for (const col of [6, 7, 8, 9, 10]) row.getCell(col).numFmt = 'mm/dd/yyyy';
    const emptyCell = row.getCell(11);
    if (emptyStatus === 'Still Out') {
      emptyCell.font = { bold: true, color: { argb: 'FFC2410C' }, size: 11 };
    } else {
      emptyCell.font = { bold: true, color: { argb: 'FF15803D' }, size: 11 };
    }
  });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.autoFilter = { from: 'A1', to: 'M' + (rows.length + 1) };
  ws.pageSetup = { orientation: 'landscape', fitToWidth: 1, fitToHeight: 0, paperSize: 1 };

  const stamp = new Date().toISOString().slice(0, 10);
  const safeName = clientName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="brotherhood-wms-${safeName}-${stamp}.xlsx"`);
  await wb.xlsx.write(res);
  res.end();
});

// ---------- Error handler ----------
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Brotherhood WMS running at http://localhost:${PORT}`);
    console.log(`Database: ${DB_PATH}`);
  });
}
module.exports = app;
