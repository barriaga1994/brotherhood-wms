// Seed: creates data/wms.db with the 8 real clients and the 34 real
// Hellmann units. No dates are invented — every date starts blank,
// so all 34 empties show as "Still Out" until real dates are entered.
// Safe to re-run: it will not duplicate clients/units that exist.
require('./env.js');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'wms.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

const HELLMANN_UNITS = [
  'CAIU4944567','CAIU4596224','MSCU5293361','TCNU4249722','TGBU5972720',
  'MSNU7083765','CAAU7550733','MSMU7120318','GDLU7718080','CAIU9227912',
  'GAOU6088833','FFAU1379205','BMOU6798754','FSCU8840634','TGBU7198336',
  'CAAU5807530','TRHU8347084','ZCSU7958460','TGBU5758914','TGBU7229313',
  'ZCSU6553132','ZCSU6901813','ZCSU7332373','CAIU4302382','BSIU9699236',
  'JXLU7433276','TCNU3265816','TCNU3254982','GAOU6039778','GAOU6111532',
  'CAIU9230140','ZCSU7390071','CAIU4291647','TGBU7233530',
]; // 34 unique; CAIU9230140 appeared twice in the source list, counted once.

const CLIENTS = [
  'Hellmann','C.H. Robinson','Dachser','A.M. World',
  'Bruzzone','Nolan Transport','Onboard Logistics','Traffix',
];

function randomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I/O/0/1 to avoid confusion
  let s = 'BH-';
  for (let i = 0; i < 4; i++) s += chars[crypto.randomInt(chars.length)];
  s += '-';
  for (let i = 0; i < 4; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}

function init() {
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL,
    access_code TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS units (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    container_no TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'In Warehouse',
    location TEXT DEFAULT '',
    description TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    port_pickup_date TEXT,
    received_date TEXT,
    ready_date TEXT,
    picked_up_date TEXT,
    empty_return_date TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(client_id, container_no)
  )`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_sessions (
    token TEXT PRIMARY KEY,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  // Backfill a random code for any client missing one (never overwrites).
  const missing = db.prepare('SELECT id FROM clients WHERE access_code IS NULL OR access_code = ?').all('');
  for (const row of missing) {
    db.prepare('UPDATE clients SET access_code = ? WHERE id = ?').run(randomCode(), row.id);
  }

  const insertClient = db.prepare('INSERT OR IGNORE INTO clients (name, access_code) VALUES (?, ?)');
  const clientIds = {};
  for (const name of CLIENTS) {
    insertClient.run(name, randomCode());
    clientIds[name] = db.prepare('SELECT id FROM clients WHERE name = ?').get(name).id;
  }
  const insertUnit = db.prepare(
    'INSERT OR IGNORE INTO units (client_id, container_no, status) VALUES (?, ?, ?)');
  for (const no of HELLMANN_UNITS) {
    insertUnit.run(clientIds['Hellmann'], no, 'In Warehouse');
  }

  // First ops user, only if none exists. Password comes from env, never
  // hard-coded; if unset, generate a random one and print it once.
  const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  if (userCount === 0) {
    let pw = process.env.OPS_INITIAL_PASSWORD;
    const generated = !pw;
    if (generated) pw = crypto.randomBytes(9).toString('base64url');
    const hash = bcrypt.hashSync(pw, 12);
    db.prepare('INSERT INTO users (username, password_hash) VALUES (?, ?)').run('admin', hash);
    console.log('Created ops user: admin');
    if (generated) {
      console.log('*** GENERATED OPS PASSWORD (change it after first login): ' + pw + ' ***');
    } else {
      console.log('Ops password taken from OPS_INITIAL_PASSWORD. Change it after first login.');
    }
  }

  const counts = db.prepare(
    'SELECT c.name, COUNT(u.id) AS n FROM clients c LEFT JOIN units u ON u.client_id = c.id GROUP BY c.id ORDER BY c.name').all();
  console.log('Seeded. Clients/units:');
  for (const c of counts) console.log('  ' + c.name + ': ' + c.n);
  console.log('Total units: ' + db.prepare('SELECT COUNT(*) AS n FROM units').get().n);
}

if (require.main === module) init();
module.exports = { init, HELLMANN_UNITS, CLIENTS, randomCode, DB_PATH };
