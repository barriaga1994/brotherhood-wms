// BDX — Brotherhood Distribution Xpress — browser app. No build step.
const $ = id => document.getElementById(id);
const api = (path, opts = {}) => fetch(path, {
  ...opts,
  headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
}).then(async r => {
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || ('Request failed: ' + r.status));
  return data;
});
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = v => v || '—';

let clients = [], units = [], filterClient = null, filterStatus = null, editingId = null;
let showArchived = false;
let me = null; // { username, role } — role is 'admin' or 'team'
let teamUsers = [];
let custToken = sessionStorage.getItem('custToken') || '';
let custClient = JSON.parse(sessionStorage.getItem('custClient') || 'null');

function show(id) { ['loginView', 'opsView', 'customerView', 'customerPortal'].forEach(v => $(v).classList.toggle('hidden', v !== id)); }
function errBox(id, msg) { const el = $(id); el.textContent = msg; el.classList.remove('hidden'); }
const isAdmin = () => me && me.role === 'admin';

// ---------- Ops ----------
async function checkMe() {
  try {
    const data = await api('/api/auth/me');
    if (data.loggedIn) {
      me = { username: data.username, role: data.role || 'team' };
      $('whoami').textContent = 'Logged in as ' + me.username + ' (' + me.role + ')' + (isAdmin() ? ' — admin: full control' : ' — team: inventory only');
      $('tabTeam').classList.toggle('hidden', !isAdmin());
      $('btnAddClient').classList.toggle('hidden', !isAdmin());
      $('btnLogout').classList.remove('hidden'); $('btnExport').classList.remove('hidden'); await loadOps(); show('opsView');
    } else {
      me = null;
      $('btnLogout').classList.add('hidden'); $('btnExport').classList.add('hidden'); show('loginView');
    }
  } catch { show('loginView'); }
}
$('btnLogin').onclick = async () => {
  try {
    await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: $('loginUser').value, password: $('loginPass').value }) });
    $('loginError').classList.add('hidden'); checkMe();
  } catch (e) { errBox('loginError', e.message); }
};
$('btnLogout').onclick = async () => { await api('/api/auth/logout', { method: 'POST' }); checkMe(); };
$('btnExport').onclick = () => {
  // Export matches the view you're on: active by default, archived
  // only when you're looking at Archived. Use ?archived=all on the
  // API for active + archived together in one sheet.
  const q = new URLSearchParams();
  if (filterClient) q.set('client_id', filterClient);
  if (showArchived) q.set('archived', '1');
  const qs = q.toString();
  window.location.href = '/api/export.xlsx' + (qs ? '?' + qs : '');
};
$('btnArchived').onclick = () => {
  showArchived = !showArchived;
  $('btnArchived').textContent = showArchived ? '← Back to Active' : 'Archived';
  $('archivedBanner').classList.toggle('hidden', !showArchived);
  loadUnits();
};
$('btnCustomerView').onclick = () => {
  // Code-only login: no company list is shown, so a customer never
  // sees what other customers BDX works with.
  $('custError').classList.add('hidden'); show('customerView');
};
$('btnBackOps').onclick = () => checkMe();

async function loadOps() {
  const [stats, cls] = await Promise.all([api('/api/stats'), api('/api/clients')]);
  clients = cls;
  $('statOnHand').textContent = stats.on_hand;
  $('statTotal').textContent = stats.total + ' total • ' + stats.clients + ' clients';
  $('statReady').textContent = stats.ready;
  $('statStillOut').textContent = stats.empties_still_out;
  $('statReturned').textContent = stats.empties_returned + ' empties returned';
  $('statAging').textContent = stats.aging_7_plus;
  $('archCount').textContent = stats.archived || 0;
  if (!showArchived) $('btnArchived').innerHTML = 'Archived (<span id="archCount">' + (stats.archived || 0) + '</span>)';
  $('clientCount').textContent = clients.length;
  renderClientPills(stats.per_client);
  renderClientList();
  await loadUnits();
}
function renderClientPills(perClient) {
  const all = `<button class="pill ${!filterClient ? 'active' : ''}" data-id="">All Clients (${perClient.reduce((a, c) => a + (c.on_hand || 0), 0)} on hand)</button>`;
  $('clientPills').innerHTML = all + perClient.map(c =>
    `<button class="pill ${String(filterClient) === String(c.id) ? 'active' : ''}" data-id="${c.id}">${esc(c.name)} ${c.on_hand || 0} on hand${c.still_out ? ' • ' + c.still_out + ' still out' : ''}</button>`).join('');
  $('clientPills').querySelectorAll('.pill').forEach(b => b.onclick = () => { filterClient = b.dataset.id ? Number(b.dataset.id) : null; loadOps(); });
}
function renderClientList() {
  $('clientList').innerHTML = clients.map(c => `
    <div class="unit"><h3>${esc(c.name)}</h3>
      <p class="muted">${c.unit_count} unit(s) • ${c.on_hand || 0} on hand • ${c.still_out || 0} still out</p>
      ${isAdmin() ? `<p>Private code: <code>${esc(c.access_code)}</code>
      <button class="btn small" onclick="navigator.clipboard.writeText('${esc(c.access_code)}')">Copy code</button>
      <button class="btn small" onclick="regenCode(${c.id})">Regenerate Code</button></p>` : '<p class="muted">Customer code hidden — admin only.</p>'}
    </div>`).join('');
}
window.regenCode = async id => {
  if (!confirm('Regenerate this code? The old code will stop working immediately.')) return;
  await api('/api/clients/' + id + '/regenerate-code', { method: 'POST' });
  loadOps();
};
function showOpsPane(pane) {
  ['tabInventory', 'tabClients', 'tabTeam'].forEach(t => $(t).classList.toggle('active', t === 'tab' + pane));
  $('inventoryPane').classList.toggle('hidden', pane !== 'Inventory');
  $('clientsPane').classList.toggle('hidden', pane !== 'Clients');
  $('teamPane').classList.toggle('hidden', pane !== 'Team');
  if (pane === 'Team' && isAdmin()) loadTeam();
}
$('tabInventory').onclick = () => showOpsPane('Inventory');
$('tabClients').onclick = () => showOpsPane('Clients');
$('tabTeam').onclick = () => showOpsPane('Team');
$('btnAddClient').onclick = async () => {
  const name = prompt('New client name:');
  if (!name) return;
  await api('/api/clients', { method: 'POST', body: JSON.stringify({ name }) });
  loadOps();
};
$('btnChangePw').onclick = async () => {
  try {
    await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: $('pwCurrent').value, newPassword: $('pwNew').value }) });
    $('pwMsg').textContent = 'Password changed.';
  } catch (e) { $('pwMsg').textContent = e.message; }
};

// ---------- Team users (admin only; server enforces) ----------
async function loadTeam() {
  try {
    teamUsers = await api('/api/users');
    $('teamList').innerHTML = teamUsers.map(u => `
      <div class="unit"><h3>${esc(u.username)}</h3>
        <p class="muted">${esc(u.role)} • added ${esc(u.created_at || '')}</p>
        ${u.role === 'admin' ? '<p class="muted">Admin — full control. Cannot be removed or reset here.</p>' : `
        <div class="row" style="flex-wrap:wrap">
          <button class="btn small" onclick="resetTeamPassword(${u.id}, '${esc(u.username)}')">Reset Password</button>
          <button class="btn small" onclick="removeTeamUser(${u.id}, '${esc(u.username)}')">Remove</button>
        </div>`}
      </div>`).join('') || '<p class="muted">No team users yet.</p>';
  } catch (e) { $('teamList').innerHTML = '<p class="error">' + esc(e.message) + '</p>'; }
}
$('btnAddTeamUser').onclick = async () => {
  try {
    const u = await api('/api/users', { method: 'POST', body: JSON.stringify({ username: $('teamUser').value, password: $('teamPass').value }) });
    $('teamMsg').textContent = 'Added ' + u.username + ' (team). Tell them their username and password — login is slow, click once and wait.';
    $('teamUser').value = ''; $('teamPass').value = '';
    loadTeam();
  } catch (e) { $('teamMsg').textContent = e.message; }
};
window.removeTeamUser = async (id, username) => {
  if (!confirm('Remove team member ' + username + '? They will no longer be able to log in.')) return;
  try { await api('/api/users/' + id, { method: 'DELETE' }); loadTeam(); }
  catch (e) { alert(e.message); }
};
window.resetTeamPassword = async (id, username) => {
  const pw = prompt('New password for ' + username + ' (8+ characters):');
  if (!pw) return;
  try {
    await api('/api/users/' + id + '/reset-password', { method: 'POST', body: JSON.stringify({ newPassword: pw }) });
    alert('Password reset for ' + username + '.');
  } catch (e) { alert(e.message); }
};

const STATUSES = ['All Statuses', 'Received', 'In Warehouse', 'Ready for Pickup', 'On Hold', 'Picked Up'];
function renderStatusPills() {
  $('statusPills').innerHTML = STATUSES.map(s => `<button class="pill ${filterStatus === (s === 'All Statuses' ? null : s) ? 'active' : ''}" data-s="${s}">${s}</button>`).join('');
  $('statusPills').querySelectorAll('.pill').forEach(b => b.onclick = () => { filterStatus = b.dataset.s === 'All Statuses' ? null : b.dataset.s; loadUnits(); });
}
async function loadUnits() {
  renderStatusPills();
  const q = new URLSearchParams();
  if (showArchived) q.set('archived', '1');
  if (filterClient) q.set('client_id', filterClient);
  if (filterStatus) q.set('status', filterStatus);
  if ($('search').value.trim()) q.set('q', $('search').value.trim());
  units = await api('/api/units?' + q.toString());
  $('invCount').textContent = units.length;
  $('unitList').innerHTML = units.map(u => unitCard(u, true)).join('') || '<p class="muted">' + (showArchived ? 'No archived units.' : 'No units match.') + '</p>';
}
$('search').oninput = () => loadUnits();

function detailLine(u) {
  const parts = [];
  if (u.load_type) parts.push('Load: ' + u.load_type);
  if (u.hazmat) parts.push('Hazmat: Yes' + (u.hazmat_details ? ' (' + u.hazmat_details + ')' : ''));
  if (u.out_of_gauge) parts.push('Out of Gauge: Yes');
  if (u.piece_count != null) parts.push('Pieces: ' + u.piece_count);
  if (u.weight_lbs != null) parts.push('Weight: ' + Number(u.weight_lbs).toLocaleString() + ' lbs');
  if (u.seal_number) parts.push('Seal: ' + u.seal_number);
  return parts.length ? `<p class="muted">${parts.map(esc).join(' • ')}</p>` : '';
}
function unitCard(u, ops) {
  const dates = [
    ['Picked Up From Port', u.port_pickup_date], ['Received', u.received_date],
    ['Ready for Pickup', u.ready_date], ['Picked Up From WH', u.picked_up_date],
  ].map(([l, v]) => `<div class="datebox"><div class="label">${l}</div><b>${fmtDate(v)}</b></div>`).join('');
  const empty = `<div class="datebox stillout"><div class="label">Empty Returned To Port</div><b>${u.empty_return_date ? fmtDate(u.empty_return_date) : 'Still Out'}</b></div>`;
  const actions = ops ? `
    <div class="row" style="flex-wrap:wrap">
      ${u.archived ? `
        ${isAdmin() ? `<button class="btn small" onclick="restoreUnit(${u.id})">Restore</button>
        <button class="btn small" onclick="deleteUnit(${u.id})">Delete</button>` : ''}` : `
        <button class="btn small" onclick="unitAction(${u.id},'mark_ready')">Mark Ready</button>
        <button class="btn small" onclick="unitAction(${u.id},'mark_picked_up')">Mark Picked Up</button>
        <button class="btn small" onclick="unitAction(${u.id},'mark_empty_returned')">Mark Empty Returned</button>
        <button class="btn small" onclick="unitAction(${u.id},'hold')">Hold</button>
        <button class="btn small" onclick="editUnit(${u.id})">Edit</button>
        ${isAdmin() ? `<button class="btn small" onclick="archiveUnit(${u.id})">Archive</button>
        <button class="btn small" onclick="deleteUnit(${u.id})">Delete</button>` : ''}`}
    </div>` : '';
  return `<div class="unit">
    <div class="row between"><h3>${esc(u.container_no)}</h3>
      <span><span class="badge">${esc(u.status)}</span> <span class="badge ${u.empty_status === 'Still Out' ? 'orange' : 'green'}">Empty: ${esc(u.empty_status)}</span>${u.archived ? ' <span class="badge">Archived</span>' : ''}</span></div>
    <p class="muted">${esc(u.client)}${u.location ? ' • ' + esc(u.location) : ''}${u.description ? ' • ' + esc(u.description) : ''}</p>
    ${detailLine(u)}
    ${u.damage_notes ? `<p style="color:#b91c1c;font-size:14px">Damage / Exceptions: ${esc(u.damage_notes)}</p>` : ''}
    <div class="dates">${dates}${empty}</div>
    ${u.days_on_hand != null ? `<p class="muted">Days on hand: ${u.days_on_hand}</p>` : ''}
    ${ops && u.notes ? `<p class="muted">Notes (ops only): ${esc(u.notes)}</p>` : ''}
    ${ops && u.customer_notes && u.customer_notes.length ? `
      <div class="card" style="margin-top:8px"><b>Customer note${u.customer_notes.length > 1 ? 's' : ''}</b>
        ${u.customer_notes.map(n => `<p style="margin:6px 0">${esc(n.note)}<br><span class="muted">${esc(n.created_at || '')}</span></p>`).join('')}
      </div>` : ''}
    ${!ops ? `
      ${u.customer_notes && u.customer_notes.length ? `
        <div class="card" style="margin-top:8px"><b>Your notes</b>
          ${u.customer_notes.map(n => `<p style="margin:6px 0">${esc(n.note)}<br><span class="muted">${esc(n.created_at || '')}</span></p>`).join('')}
        </div>` : ''}
      <div style="margin-top:8px">
        <label style="display:block">Leave a special note for the warehouse team (pickup instructions, special handling, etc.)
          <textarea id="custNote-${u.id}" rows="2" maxlength="1000" placeholder="e.g. Driver will arrive Friday 9am, please have the seal ready"></textarea></label>
        <button class="btn small" onclick="addCustomerNote(${u.id})">Leave a note</button>
        <span id="custNoteMsg-${u.id}" class="muted"></span>
      </div>` : ''}
    ${actions}
  </div>`;
}
window.addCustomerNote = async id => {
  const box = $('custNote-' + id);
  const msg = $('custNoteMsg-' + id);
  const note = (box.value || '').trim();
  if (!note) { msg.textContent = 'Write a note first.'; return; }
  try {
    await fetch('/api/customer/units/' + id + '/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Customer-Token': custToken },
      body: JSON.stringify({ note }),
    }).then(async r => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || ('Request failed: ' + r.status));
      return d;
    });
    msg.textContent = 'Note saved.';
    loadCustomerPortal();
  } catch (e) { msg.textContent = e.message; }
};
window.archiveUnit = async id => { if (confirm('Archive this unit? It will leave the active list but stay saved — you can restore it later.')) { await api('/api/units/' + id + '/archive', { method: 'POST' }); loadOps(); } };
window.restoreUnit = async id => { await api('/api/units/' + id + '/restore', { method: 'POST' }); loadOps(); };
window.unitAction = async (id, action) => { await api('/api/units/' + id + '/action', { method: 'POST', body: JSON.stringify({ action }) }); loadOps(); };
window.deleteUnit = async id => { if (confirm('Delete this unit?')) { await api('/api/units/' + id, { method: 'DELETE' }); loadOps(); } };
function fillClientSelects() {
  const opts = clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('fClient').innerHTML = opts; $('bClient').innerHTML = opts;
}
$('btnAddUnit').onclick = () => {
  editingId = null; $('unitModalTitle').textContent = 'Add Unit'; fillClientSelects();
  $('fContainer').value = ''; $('fLocation').value = ''; $('fDescription').value = '';
  $('fPort').value = ''; $('fReceived').value = ''; $('fReady').value = ''; $('fPicked').value = ''; $('fEmpty').value = '';
  $('fLoadType').value = ''; $('fHazmat').checked = false; $('fHazmatDetails').value = '';
  $('fOutOfGauge').checked = false; $('fPieceCount').value = ''; $('fWeight').value = '';
  $('fSeal').value = ''; $('fDamage').value = ''; $('fNotes').value = '';
  $('unitModal').classList.remove('hidden');
};
window.editUnit = id => {
  const u = units.find(x => x.id === id); if (!u) return;
  editingId = id; $('unitModalTitle').textContent = 'Edit ' + u.container_no; fillClientSelects();
  $('fClient').value = u.client_id; $('fContainer').value = u.container_no; $('fStatus').value = u.status;
  $('fLocation').value = u.location || ''; $('fDescription').value = u.description || '';
  $('fPort').value = u.port_pickup_date || ''; $('fReceived').value = u.received_date || '';
  $('fReady').value = u.ready_date || ''; $('fPicked').value = u.picked_up_date || '';
  $('fEmpty').value = u.empty_return_date || ''; $('fNotes').value = u.notes || '';
  $('fLoadType').value = u.load_type || ''; $('fHazmat').checked = !!u.hazmat; $('fHazmatDetails').value = u.hazmat_details || '';
  $('fOutOfGauge').checked = !!u.out_of_gauge; $('fPieceCount').value = u.piece_count == null ? '' : u.piece_count;
  $('fWeight').value = u.weight_lbs == null ? '' : u.weight_lbs;
  $('fSeal').value = u.seal_number || ''; $('fDamage').value = u.damage_notes || '';
  $('unitModal').classList.remove('hidden');
};
$('btnCancelUnit').onclick = () => $('unitModal').classList.add('hidden');
$('btnSaveUnit').onclick = async () => {
  const body = {
    client_id: Number($('fClient').value), container_no: $('fContainer').value, status: $('fStatus').value,
    location: $('fLocation').value, description: $('fDescription').value, notes: $('fNotes').value,
    port_pickup_date: $('fPort').value, received_date: $('fReceived').value,
    ready_date: $('fReady').value, picked_up_date: $('fPicked').value, empty_return_date: $('fEmpty').value,
    load_type: $('fLoadType').value, hazmat: $('fHazmat').checked, hazmat_details: $('fHazmatDetails').value,
    out_of_gauge: $('fOutOfGauge').checked, piece_count: $('fPieceCount').value, weight_lbs: $('fWeight').value,
    seal_number: $('fSeal').value, damage_notes: $('fDamage').value,
  };
  try {
    if (editingId) await api('/api/units/' + editingId, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/api/units', { method: 'POST', body: JSON.stringify(body) });
    $('unitModal').classList.add('hidden'); loadOps();
  } catch (e) { errBox('unitError', e.message); }
};
$('btnBulk').onclick = () => { fillClientSelects(); $('bulkModal').classList.remove('hidden'); };
$('btnCancelBulk').onclick = () => $('bulkModal').classList.add('hidden');
$('btnSaveBulk').onclick = async () => {
  const r = await api('/api/units/bulk', { method: 'POST', body: JSON.stringify({ client_id: Number($('bClient').value), text: $('bText').value }) });
  $('bulkMsg').textContent = `Added ${r.added}, skipped ${r.skipped} (already there).`;
  loadOps();
};

// ---------- Customer portal ----------
$('btnCustLogin').onclick = async () => {
  try {
    const r = await api('/api/customer/login', { method: 'POST', body: JSON.stringify({ code: $('custCode').value }) });
    custToken = r.token; custClient = r.client;
    sessionStorage.setItem('custToken', custToken);
    sessionStorage.setItem('custClient', JSON.stringify(custClient));
    loadCustomerPortal();
  } catch (e) { errBox('custError', e.message); }
};
async function loadCustomerPortal() {
  if (!custToken || !custClient) return;
  const data = await fetch('/api/customer/units', { headers: { 'X-Customer-Token': custToken } }).then(async r => {
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'Session expired');
    return d;
  });
  $('custTitle').textContent = data.client.name + ' — My Inventory';
  $('cTotal').textContent = data.counts.total;
  $('cOnHand').textContent = data.counts.on_hand;
  $('cReady').textContent = data.counts.ready;
  $('cStillOut').textContent = data.counts.still_out;
  $('custList').innerHTML = data.units.map(u => unitCard(u, false)).join('') || '<p class="muted">No units yet.</p>';
  show('customerPortal');
}
$('btnCustLogout').onclick = async () => {
  try { await fetch('/api/customer/logout', { method: 'POST', headers: { 'X-Customer-Token': custToken } }); } catch {}
  custToken = ''; custClient = null;
  sessionStorage.removeItem('custToken'); sessionStorage.removeItem('custClient');
  checkMe();
};

// On load: if a customer session exists, restore it; otherwise check ops login.
if (custToken && custClient) loadCustomerPortal().catch(() => { custToken = ''; checkMe(); });
else checkMe();
