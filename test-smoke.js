// Smoke test for BDX (Brotherhood Distribution Xpress), standalone. Run: npm test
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

    // customer login is code-only: no company is picked, and there
    // is no client directory for unauthenticated users to list.
    const dirRes = await fetch(base + '/api/customer/directory');
    check('customer directory endpoint is gone (no client list leak)', dirRes.status === 404, 'status=' + dirRes.status);
    const custLogin = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: hellmann.access_code }) });
    const cust = await custLogin.json();
    check('customer login with correct code only', custLogin.ok && !!cust.token && cust.client.name === 'Hellmann');
    const custUnits = await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': cust.token } });
    const custData = await custUnits.json();
    check('customer sees only own 34 units', custData.units.length === 34 && custData.units.every(u => u.client === 'Hellmann'), 'n=' + custData.units.length);
    check('customer portal shows only own company name', custData.client.name === 'Hellmann');
    check('customer units hide notes', custData.units.every(u => !('notes' in u)));
    // The other client's code also logs in — code-only — but only
    // into that client's own units, never Hellmann's.
    const dachLogin = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: dachser.access_code }) });
    const dach = await dachLogin.json();
    check('other client code logs into its own company only', dachLogin.ok && dach.client.name === 'Dachser');
    const dachUnits = await (await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': dach.token } })).json();
    check('other client sees 0 Hellmann units', dachUnits.units.length === 0 && dachUnits.client.name === 'Dachser');
    const wrong2 = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'BH-XXXX-XXXX' }) });
    check('wrong code rejected', wrong2.status === 401);
    const noCode = await fetch(base + '/api/customer/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    check('login with no code rejected', noCode.status === 400);

    // ---- Customer notes: customer leaves special notes for ops ----
    const ownUnit = custData.units[0];
    const noteRes = await fetch(base + `/api/customer/units/${ownUnit.id}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Customer-Token': cust.token }, body: JSON.stringify({ note: 'Driver arrives Friday 9am, please have the seal ready' }) });
    const noteCreated = await noteRes.json();
    check('customer can add a note to their own unit', noteRes.status === 201 && noteCreated.note === 'Driver arrives Friday 9am, please have the seal ready' && !!noteCreated.created_at, 'status=' + noteRes.status);
    const custReload = await (await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': cust.token } })).json();
    const reloadedUnit = custReload.units.find(u => u.id === ownUnit.id);
    check('customer sees their note on reload (newest first)', reloadedUnit && reloadedUnit.customer_notes && reloadedUnit.customer_notes.length === 1 && reloadedUnit.customer_notes[0].note.includes('Friday 9am'), JSON.stringify(reloadedUnit?.customer_notes || []));
    check('customer still does not see internal ops notes', reloadedUnit && !('notes' in reloadedUnit));
    const emptyNote = await fetch(base + `/api/customer/units/${ownUnit.id}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Customer-Token': cust.token }, body: JSON.stringify({ note: '   ' }) });
    check('empty customer note is rejected', emptyNote.status === 400);
    const longNote = await fetch(base + `/api/customer/units/${ownUnit.id}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Customer-Token': cust.token }, body: JSON.stringify({ note: 'x'.repeat(1001) }) });
    check('over-long customer note is rejected', longNote.status === 400);
    const noTokenNote = await fetch(base + `/api/customer/units/${ownUnit.id}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ note: 'hello' }) });
    check('customer note without a token is rejected', noTokenNote.status === 401);
    // Another client's unit: create one for Dachser, then the
    // Hellmann customer must get 404 — no leak that it exists.
    const dachUnit = await (await authed('/api/units', { method: 'POST', body: JSON.stringify({ client_id: dachser.id, container_no: 'DACH0000001', status: 'In Warehouse' }) })).json();
    check('setup: Dachser unit created for isolation check', !!dachUnit.id);
    const crossNote = await fetch(base + `/api/customer/units/${dachUnit.id}/notes`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Customer-Token': cust.token }, body: JSON.stringify({ note: 'not mine' }) });
    check('customer cannot add a note to another client\'s unit', crossNote.status === 404, 'status=' + crossNote.status);
    const opsUnits = await (await authed('/api/units')).json();
    const opsUnit = opsUnits.find(u => u.id === ownUnit.id);
    check('ops sees the customer note on GET /api/units', opsUnit && opsUnit.customer_notes && opsUnit.customer_notes.length === 1 && opsUnit.customer_notes[0].note.includes('Friday 9am'), JSON.stringify(opsUnit?.customer_notes || []));
    const dachOpsUnit = opsUnits.find(u => u.id === dachUnit.id);
    check('ops sees no customer note on the other unit', dachOpsUnit && Array.isArray(dachOpsUnit.customer_notes) && dachOpsUnit.customer_notes.length === 0);
    // Clean up the Dachser unit so later client-count checks stay exact.
    await authed(`/api/units/${dachUnit.id}`, { method: 'DELETE' });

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

    // ---- Team logins: admin is the only one with full control ----
    const meRes = await authed('/api/auth/me');
    const meData = await meRes.json();
    check('admin /api/auth/me returns role admin', meData.loggedIn && meData.username === 'admin' && meData.role === 'admin', JSON.stringify(meData));
    const usersList = await (await authed('/api/users')).json();
    const adminUser = usersList.find(u => u.username === 'admin');
    check('admin can list users, no password hashes', Array.isArray(usersList) && adminUser && adminUser.role === 'admin' && !('password_hash' in adminUser), 'n=' + usersList.length);
    // Even asking for role=admin must still create a team user.
    const teamCreatedRes = await authed('/api/users', { method: 'POST', body: JSON.stringify({ username: 'teammate', password: 'TeamPass123!', role: 'admin' }) });
    const teamUser = await teamCreatedRes.json();
    check('admin creates a team user (role forced to team)', teamCreatedRes.status === 201 && teamUser.role === 'team', JSON.stringify(teamUser));
    const dupRes = await authed('/api/users', { method: 'POST', body: JSON.stringify({ username: 'teammate', password: 'TeamPass123!' }) });
    check('duplicate team username is 409', dupRes.status === 409);

    const teamLogin = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'teammate', password: 'TeamPass123!' }) });
    check('team user can log in', teamLogin.ok);
    const teamCookie = teamLogin.headers.get('set-cookie')?.split(';')[0] || '';
    const TH = { 'Content-Type': 'application/json', Cookie: teamCookie };
    const teamAuthed = (url, opts = {}) => fetch(base + url, { ...opts, headers: { ...TH, ...(opts.headers || {}) } });
    const teamMe = await (await teamAuthed('/api/auth/me')).json();
    check('team /api/auth/me returns role team', teamMe.loggedIn && teamMe.role === 'team', JSON.stringify(teamMe));

    // Customer codes are admin-only: team must never receive them.
    const adminClients = await (await authed('/api/clients')).json();
    check('admin GET /api/clients includes access codes', adminClients.every(c => /^BH-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c.access_code || '')));
    const teamClients = await (await teamAuthed('/api/clients')).json();
    check('team GET /api/clients omits access_code', teamClients.length === 9 && teamClients.every(c => !('access_code' in c)), 'n=' + teamClients.length + ' keys=' + Object.keys(teamClients[0] || {}).join(','));
    check('team still sees client names/counts', teamClients.some(c => c.name === 'Hellmann' && c.unit_count === 34));

    // Team CAN add a unit.
    const teamUnitRes = await teamAuthed('/api/units', { method: 'POST', body: JSON.stringify({ client_id: hellmann.id, container_no: 'TEAM0000001', status: 'In Warehouse' }) });
    const teamUnit = await teamUnitRes.json();
    check('team user can add a unit', teamUnitRes.status === 201 && teamUnit.container_no === 'TEAM0000001', teamUnitRes.status + ' ' + JSON.stringify(teamUnit).slice(0, 120));
    // Team CANNOT do admin-only things (403).
    check('team gets 403 on POST /api/clients', (await teamAuthed('/api/clients', { method: 'POST', body: JSON.stringify({ name: 'Nope Co' }) })).status === 403);
    check('team gets 403 on DELETE /api/units/:id', (await teamAuthed(`/api/units/${teamUnit.id}`, { method: 'DELETE' })).status === 403);
    check('team gets 403 on GET /api/users', (await teamAuthed('/api/users')).status === 403);
    check('team gets 403 on POST /api/users', (await teamAuthed('/api/users', { method: 'POST', body: JSON.stringify({ username: 'other', password: 'OtherPass123!' }) })).status === 403);
    check('team gets 403 on regenerate customer code', (await teamAuthed(`/api/clients/${hellmann.id}/regenerate-code`, { method: 'POST' })).status === 403);

    // Admin resets the team password; new password works.
    const resetRes = await authed(`/api/users/${teamUser.id}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword: 'ResetPass123!' }) });
    check('admin can reset team password', resetRes.ok, 'status=' + resetRes.status);
    const teamLogin2 = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'teammate', password: 'ResetPass123!' }) });
    check('team user can log in with reset password', teamLogin2.ok);
    const teamOldLogin = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'teammate', password: 'TeamPass123!' }) });
    check('old team password no longer works', teamOldLogin.status === 401);
    const resetAdminRes = await authed(`/api/users/${adminUser.id}/reset-password`, { method: 'POST', body: JSON.stringify({ newPassword: 'NopePass123!' }) });
    check('admin cannot reset the admin password this way', resetAdminRes.status === 403);

    // Admin deletes the team user; admin cannot delete self.
    const delSelfRes = await authed(`/api/users/${adminUser.id}`, { method: 'DELETE' });
    check('admin cannot delete self', delSelfRes.status === 403, 'status=' + delSelfRes.status);
    const delTeamRes = await authed(`/api/users/${teamUser.id}`, { method: 'DELETE' });
    check('admin can delete the team user', delTeamRes.ok, 'status=' + delTeamRes.status);
    const teamGoneLogin = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'teammate', password: 'ResetPass123!' }) });
    check('deleted team user can no longer log in', teamGoneLogin.status === 401);

    // ---- New unit detail fields + Archive ----
    const detailBody = {
      client_id: hellmann.id, container_no: 'ARCH0000001', status: 'In Warehouse',
      load_type: 'Palletized', hazmat: true, hazmat_details: 'Class 3, UN 1993',
      out_of_gauge: true, piece_count: 24, weight_lbs: 12000, seal_number: 'SEAL123456',
      damage_notes: 'Dent on right door, 2 cartons crushed',
    };
    const detailRes = await authed('/api/units', { method: 'POST', body: JSON.stringify(detailBody) });
    const detailUnit = await detailRes.json();
    check('create unit with all new detail fields', detailRes.status === 201
      && detailUnit.load_type === 'Palletized' && detailUnit.hazmat === true
      && detailUnit.hazmat_details === 'Class 3, UN 1993' && detailUnit.out_of_gauge === true
      && detailUnit.piece_count === 24 && detailUnit.weight_lbs === 12000
      && detailUnit.seal_number === 'SEAL123456' && detailUnit.damage_notes === 'Dent on right door, 2 cartons crushed'
      && detailUnit.archived === false, detailRes.status + ' ' + JSON.stringify(detailUnit).slice(0, 200));
    // Edit round-trip: change the fields, verify they save.
    const editRes = await authed(`/api/units/${detailUnit.id}`, { method: 'PUT', body: JSON.stringify({ ...detailBody, container_no: 'ARCH0000001', load_type: 'Crates', hazmat: false, hazmat_details: 'should be cleared', out_of_gauge: false, piece_count: 30, weight_lbs: 13500, seal_number: 'SEAL999999', damage_notes: '' }) });
    const edited = await editRes.json();
    check('edit round-trips new fields (hazmat details cleared when hazmat off)', editRes.ok
      && edited.load_type === 'Crates' && edited.hazmat === false && edited.hazmat_details === ''
      && edited.piece_count === 30 && edited.weight_lbs === 13500 && edited.seal_number === 'SEAL999999', JSON.stringify(edited).slice(0, 200));
    // Customer view sees the detail fields (and damage), but not internal notes.
    const custUnits2 = await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': cust.token } });
    const custData2 = await custUnits2.json();
    const custDetail = custData2.units.find(u => u.container_no === 'ARCH0000001');
    check('customer view sees new detail fields', !!custDetail && custDetail.load_type === 'Crates'
      && custDetail.piece_count === 30 && custDetail.seal_number === 'SEAL999999' && !('notes' in custDetail),
      custDetail ? JSON.stringify(custDetail).slice(0, 200) : 'not found');

    // Archive: leaves active list/counts, stays in DB, restorable.
    const statsBefore = await (await authed('/api/stats')).json();
    const archRes = await authed(`/api/units/${detailUnit.id}/archive`, { method: 'POST' });
    check('admin can archive a unit', archRes.ok && (await archRes.json()).archived === true, 'status=' + archRes.status);
    const statsAfter = await (await authed('/api/stats')).json();
    check('archived unit leaves active total/counts', statsAfter.total === statsBefore.total - 1 && statsAfter.archived === statsBefore.archived + 1,
      'before total=' + statsBefore.total + ' archived=' + statsBefore.archived + ' after total=' + statsAfter.total + ' archived=' + statsAfter.archived);
    const activeList = await (await authed('/api/units')).json();
    check('archived unit not in active list', !activeList.some(u => u.container_no === 'ARCH0000001'));
    const archList = await (await authed('/api/units?archived=1')).json();
    check('archived unit is in archived list', archList.some(u => u.container_no === 'ARCH0000001' && u.archived === true));
    const allList = await (await authed('/api/units?archived=all')).json();
    check('archived=all includes archived unit', allList.some(u => u.container_no === 'ARCH0000001'));
    const custAfterArch = await (await fetch(base + '/api/customer/units', { headers: { 'X-Customer-Token': cust.token } })).json();
    check('archived unit hidden from customer view', !custAfterArch.units.some(u => u.container_no === 'ARCH0000001'));
    // Team cannot archive (admin only, like Delete).
    const team2Res = await authed('/api/users', { method: 'POST', body: JSON.stringify({ username: 'teammate2', password: 'TeamPass123!' }) });
    const team2 = await team2Res.json();
    const team2Login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'teammate2', password: 'TeamPass123!' }) });
    const team2Cookie = team2Login.headers.get('set-cookie')?.split(';')[0] || '';
    const T2H = { 'Content-Type': 'application/json', Cookie: team2Cookie };
    const team2Authed = (url, opts = {}) => fetch(base + url, { ...opts, headers: { ...T2H, ...(opts.headers || {}) } });
    check('team gets 403 on archive', (await team2Authed(`/api/units/${detailUnit.id}/archive`, { method: 'POST' })).status === 403);
    check('team gets 403 on restore', (await team2Authed(`/api/units/${detailUnit.id}/restore`, { method: 'POST' })).status === 403);
    await authed(`/api/users/${team2.id}`, { method: 'DELETE' });
    // Restore: back in active list, counts, and customer view.
    const restRes = await authed(`/api/units/${detailUnit.id}/restore`, { method: 'POST' });
    check('admin can restore an archived unit', restRes.ok && (await restRes.json()).archived === false, 'status=' + restRes.status);
    const activeAgain = await (await authed('/api/units')).json();
    check('restored unit is back in active list', activeAgain.some(u => u.container_no === 'ARCH0000001'));
    const statsRestored = await (await authed('/api/stats')).json();
    check('restored unit is back in active total', statsRestored.total === statsBefore.total);
    // Excel export with archived=all includes the new columns + archived row.
    const archAgain = await authed(`/api/units/${detailUnit.id}/archive`, { method: 'POST' });
    check('re-archive for export check', archAgain.ok);
    const xlsxAll = await authed('/api/export.xlsx?archived=all');
    const bufAll = Buffer.from(await xlsxAll.arrayBuffer());
    fs.writeFileSync('/tmp/smoke-export-all.xlsx', bufAll);
    const pyAll = execSync(`python3 -c "
import zipfile
z = zipfile.ZipFile('/tmp/smoke-export-all.xlsx')
ss = z.read('xl/sharedStrings.xml').decode()
print('NEWHEADERS_OK' if all(t in ss for t in ['Load Type','Hazmat','Hazmat Details','Out of Gauge','Pieces','Weight (lbs)','Seal No.','Damage / Exceptions','Archived']) else 'NEWHEADERS_MISSING')
print('ARCHROW_OK' if 'ARCH0000001' in ss else 'ARCHROW_MISSING')
"`, { encoding: 'utf8' });
    check('Excel export (archived=all) has new columns + archived row', pyAll.includes('NEWHEADERS_OK') && pyAll.includes('ARCHROW_OK'), pyAll.trim().replace(/\n/g, ' '));
    try { fs.unlinkSync('/tmp/smoke-export-all.xlsx'); } catch {}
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
