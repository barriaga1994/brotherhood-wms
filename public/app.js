// Brotherhood WMS — browser app. No build step.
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
let custToken = sessionStorage.getItem('custToken') || '';
let custClient = JSON.parse(sessionStorage.getItem('custClient') || 'null');

function show(id) { ['loginView', 'opsView', 'customerView', 'customerPortal'].forEach(v => $(v).classList.toggle('hidden', v !== id)); }
function errBox(id, msg) { const el = $(id); el.textContent = msg; el.classList.remove('hidden'); }

// ---------- Ops ----------
async function checkMe() {
  try {
    const me = await api('/api/auth/me');
    if (me.loggedIn) { $('btnLogout').classList.remove('hidden'); $('btnExport').classList.remove('hidden'); await loadOps(); show('opsView'); }
    else { $('btnLogout').classList.add('hidden'); $('btnExport').classList.add('hidden'); show('loginView'); }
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
  const url = '/api/export.xlsx' + (filterClient ? '?client_id=' + filterClient : '');
  window.location.href = url;
};
$('btnCustomerView').onclick = async () => {
  const dir = await api('/api/customer/directory');
  $('custClient').innerHTML = dir.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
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
      <p>Private code: <code>${esc(c.access_code)}</code>
      <button class="btn small" onclick="navigator.clipboard.writeText('${esc(c.access_code)}')">Copy code</button>
      <button class="btn small" onclick="regenCode(${c.id})">Regenerate Code</button></p>
    </div>`).join('');
}
window.regenCode = async id => {
  if (!confirm('Regenerate this code? The old code will stop working immediately.')) return;
  await api('/api/clients/' + id + '/regenerate-code', { method: 'POST' });
  loadOps();
};
$('tabInventory').onclick = () => { $('tabInventory').classList.add('active'); $('tabClients').classList.remove('active'); $('inventoryPane').classList.remove('hidden'); $('clientsPane').classList.add('hidden'); };
$('tabClients').onclick = () => { $('tabClients').classList.add('active'); $('tabInventory').classList.remove('active'); $('clientsPane').classList.remove('hidden'); $('inventoryPane').classList.add('hidden'); };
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

const STATUSES = ['All Statuses', 'Received', 'In Warehouse', 'Ready for Pickup', 'On Hold', 'Picked Up'];
function renderStatusPills() {
  $('statusPills').innerHTML = STATUSES.map(s => `<button class="pill ${filterStatus === (s === 'All Statuses' ? null : s) ? 'active' : ''}" data-s="${s}">${s}</button>`).join('');
  $('statusPills').querySelectorAll('.pill').forEach(b => b.onclick = () => { filterStatus = b.dataset.s === 'All Statuses' ? null : b.dataset.s; loadUnits(); });
}
async function loadUnits() {
  renderStatusPills();
  const q = new URLSearchParams();
  if (filterClient) q.set('client_id', filterClient);
  if (filterStatus) q.set('status', filterStatus);
  if ($('search').value.trim()) q.set('q', $('search').value.trim());
  units = await api('/api/units?' + q.toString());
  $('invCount').textContent = units.length;
  $('unitList').innerHTML = units.map(u => unitCard(u, true)).join('') || '<p class="muted">No units match.</p>';
}
$('search').oninput = () => loadUnits();

function unitCard(u, ops) {
  const dates = [
    ['Picked Up From Port', u.port_pickup_date], ['Received', u.received_date],
    ['Ready for Pickup', u.ready_date], ['Picked Up From WH', u.picked_up_date],
  ].map(([l, v]) => `<div class="datebox"><div class="label">${l}</div><b>${fmtDate(v)}</b></div>`).join('');
  const empty = `<div class="datebox stillout"><div class="label">Empty Returned To Port</div><b>${u.empty_return_date ? fmtDate(u.empty_return_date) : 'Still Out'}</b></div>`;
  const actions = ops ? `
    <div class="row" style="flex-wrap:wrap">
      <button class="btn small" onclick="unitAction(${u.id},'mark_ready')">Mark Ready</button>
      <button class="btn small" onclick="unitAction(${u.id},'mark_picked_up')">Mark Picked Up</button>
      <button class="btn small" onclick="unitAction(${u.id},'mark_empty_returned')">Mark Empty Returned</button>
      <button class="btn small" onclick="unitAction(${u.id},'hold')">Hold</button>
      <button class="btn small" onclick="editUnit(${u.id})">Edit</button>
      <button class="btn small" onclick="deleteUnit(${u.id})">Delete</button>
    </div>` : '';
  return `<div class="unit">
    <div class="row between"><h3>${esc(u.container_no)}</h3>
      <span><span class="badge">${esc(u.status)}</span> <span class="badge ${u.empty_status === 'Still Out' ? 'orange' : 'green'}">Empty: ${esc(u.empty_status)}</span></span></div>
    <p class="muted">${esc(u.client)}${u.location ? ' • ' + esc(u.location) : ''}${u.description ? ' • ' + esc(u.description) : ''}</p>
    <div class="dates">${dates}${empty}</div>
    ${u.days_on_hand != null ? `<p class="muted">Days on hand: ${u.days_on_hand}</p>` : ''}
    ${ops && u.notes ? `<p class="muted">Notes (ops only): ${esc(u.notes)}</p>` : ''}
    ${actions}
  </div>`;
}
window.unitAction = async (id, action) => { await api('/api/units/' + id + '/action', { method: 'POST', body: JSON.stringify({ action }) }); loadOps(); };
window.deleteUnit = async id => { if (confirm('Delete this unit?')) { await api('/api/units/' + id, { method: 'DELETE' }); loadOps(); } };
function fillClientSelects() {
  const opts = clients.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('fClient').innerHTML = opts; $('bClient').innerHTML = opts;
}
$('btnAddUnit').onclick = () => { editingId = null; $('unitModalTitle').textContent = 'Add Unit'; fillClientSelects(); $('unitModal').classList.remove('hidden'); };
window.editUnit = id => {
  const u = units.find(x => x.id === id); if (!u) return;
  editingId = id; $('unitModalTitle').textContent = 'Edit ' + u.container_no; fillClientSelects();
  $('fClient').value = u.client_id; $('fContainer').value = u.container_no; $('fStatus').value = u.status;
  $('fLocation').value = u.location || ''; $('fDescription').value = u.description || '';
  $('fPort').value = u.port_pickup_date || ''; $('fReceived').value = u.received_date || '';
  $('fReady').value = u.ready_date || ''; $('fPicked').value = u.picked_up_date || '';
  $('fEmpty').value = u.empty_return_date || ''; $('fNotes').value = u.notes || '';
  $('unitModal').classList.remove('hidden');
};
$('btnCancelUnit').onclick = () => $('unitModal').classList.add('hidden');
$('btnSaveUnit').onclick = async () => {
  const body = {
    client_id: Number($('fClient').value), container_no: $('fContainer').value, status: $('fStatus').value,
    location: $('fLocation').value, description: $('fDescription').value, notes: $('fNotes').value,
    port_pickup_date: $('fPort').value, received_date: $('fReceived').value,
    ready_date: $('fReady').value, picked_up_date: $('fPicked').value, empty_return_date: $('fEmpty').value,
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
    const r = await api('/api/customer/login', { method: 'POST', body: JSON.stringify({ client_id: Number($('custClient').value), code: $('custCode').value }) });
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
