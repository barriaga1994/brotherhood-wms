// Smoke test for the standalone WMS. Run: npm test
// Starts the server on a test port with a temp DB, then checks:
// login, stats, add client/unit, port pickup + empty return,
// customer code isolation, and Excel export headers.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const TEST_PORT = 3456;
const TEST_DB = path.join(__dirname, 'data', 'test-wms.db');
const TEST_PASSWORD = 'TestPass123!';

async function main() {
  try { fs.unlinkSync(TEST_DB); } catch {}
  const server = spawn('node', ['server.js'], {
    env: { ...process.env, PORT: String(TEST_PORT), DB_PATH: TEST_DB, OPS_INITIAL_PASSWORD: TEST_PASSWORD, SESSION_SECRET: 'test-secret' },
    stdio: 'pipe',
  });
  const base = `http://127.0.0.1:${TEST_PORT}`;
  const results = [];
  const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (detail ? ' — ' + detail : '')); };

  try {
    // wait for server
    let up = false;
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(base + '/'); if (r.ok) { up = true; break; } } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    check('server starts', up);
    if (!up) throw new Error('server did not start');

    const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: TEST_PASSWORD }) });
    check('ops login', login.ok);
    const cookie = login.headers.get('set-cookie')?.split(';')[0] || '';
    const H = { 'Content-Type': 'application/json', Cookie: cookie };
    const authed = (url, opts = {}) => fetch(base + url, { ...opts, headers: { ...H, ...(opts.headers || {}) } });

    const stats = await (await authed('/api/stats')).json();
    check('seeded 34 Hellmann units', stats.total === 34, 'total=' + stats.total);
    check('all 34 empties Still Out', stats.empties_still_out === 34, 'still_out=' + stats.empties_still_out);
    check('0 ready at seed', stats.ready === 0);
    check('8 clients', stats.clients === 8);

    const clients = await (await authed('/api/clients')).json();
    const hellmann = clients.find(c => c.name === 'Hellmann');
    const dachser = clients.find(c => c.name === 'Dachser');
    check('Hellmann has a BH code', /^BH-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(hellmann.access_code), hellmann.access_code);
    check('codes are unique', new Set(clients.map(c => c.access_code)).size === 8);

    // add a client + a unit, set port pickup, then empty return
    const newClient = await (await authed('/api/clients', { method: 'POST', body: JSON.stringify({ name: 'Test Client Co' }) })).json();
    check('add client', !!newClient.id && !!newClient.access_code, newClient.access_code || '');
    const unit = await (await authed('/api/units', { method: 'POST', body: JSON.stringify({ client_id: newClient.id, container_no: 'TEST9990001', status: 'In Warehouse', port_pickup_date: '2026-12-01' }) })).json();
    check('add unit with port pickup date', unit.container_no === 'TEST9990001' && unit.port_pickup_date === '2026-12-01');
    const acted = await (await authed(`/api/units/${unit.id}/action`, { method: 'POST', body: JSON.stringify({ action: 'mark_empty_returned' }) })).json();
    check('mark empty returned', acted.empty_status === 'Returned' && !!acted.empty_return_date, acted.empty_return_date || '');

    // customer isolation
    const custLogin = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: hellmann.id, code: hellmann.access_code }) });
    const cust = await custLogin.json();
    check('customer login with correct code', custLogin.ok && !!cust.token);
    const custUnits = await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': cust.token } });
    const custData = await custUnits.json();
    check('customer sees only own 34 units', custData.units.length === 34 && custData.units.every(u => u.client === 'Hellmann'), 'n=' + custData.units.length);
    check('customer units hide notes', custData.units.every(u => !('notes' in u)));
    const wrong = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: dachser.id, code: hellmann.access_code }) });
    check("Hellmann code rejected for Dachser", wrong.status === 401);
    const wrong2 = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: hellmann.id, code: 'BH-XXXX-XXXX' }) });
    check('wrong code rejected', wrong2.status === 401);
    const noAuth = await fetch(base + '/api/units');
    check('units API requires ops login', noAuth.status === 401);

    // Excel export
    const xlsx = await authed('/api/export.xlsx?client_id=' + hellmann.id);
    const buf = Buffer.from(await xlsx.arrayBuffer());
    check('Excel export returns xlsx', xlsx.ok && buf.slice(0, 2).toString() === 'PK' && buf.length > 5000, buf.length + ' bytes');
    // Verify headers by unzipping with Python (xlsx is a zip; raw bytes are compressed).
    fs.writeFileSync('/tmp/smoke-export.xlsx', buf);
    const { execSync } = require('child_process');
    const pyOut = execSync(`python3 -c "
import zipfile
z = zipfile.ZipFile('/tmp/smoke-export.xlsx')
ss = z.read('xl/sharedStrings.xml').decode()
sheet = z.read('xl/worksheets/sheet1.xml').decode()
print('HEADERS_OK' if all(t in ss for t in ['Date Picked Up From Port','Empty Status','Still Out']) else 'HEADERS_MISSING')
print('FROZEN_OK' if 'ySplit' in sheet and 'frozen' in sheet else 'FROZEN_MISSING')
print('FILTER_OK' if 'autoFilter' in sheet else 'FILTER_MISSING')
"`, { encoding: 'utf8' });
    check('Excel headers present (unzipped)', pyOut.includes('HEADERS_OK'), pyOut.trim().replace(/\n/g, ' '));
    check('Excel frozen header + filter', pyOut.includes('FROZEN_OK') && pyOut.includes('FILTER_OK'));
    try { fs.unlinkSync('/tmp/smoke-export.xlsx'); } catch {}
  } catch (e) {
    check('no uncaught error', false, e.message);
  } finally {
    server.kill();
    try { fs.unlinkSync(TEST_DB); } catch {}
  }
  const failed = results.filter(r => !r.ok);
  console.log(failed.length === 0 ? '\nALL SMOKE TESTS PASSED' : `\n${failed.length} TEST(S) FAILED`);
  process.exit(failed.length === 0 ? 0 : 1);
}
main();
