// =============================================================================
// relayz — dashboard revendeur, page unique (index.html)
// 4 vues en onglets : Connexion WhatsApp · Contacts · Campagnes · Stats.
// Vanilla, sans dépendance. La logique est ici (et pas inline) car la CSP
// helmet interdit les <script> inline.
// =============================================================================

const TOKEN_KEY  = 'relayz_token';
const TENANT_KEY = 'relayz_tenant';
const VALID_TABS = ['connexion', 'contacts', 'campagnes', 'stats'];

const state = { token: '', tenants: [], tenantId: null, tab: 'connexion', poll: null };

// ----- helpers ---------------------------------------------------------------
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class')            n.className = v;
    else if (k === 'html')        n.innerHTML = v;
    else if (k.startsWith('on'))  n.addEventListener(k.slice(2).toLowerCase(), v);
    else                          n.setAttribute(k, v);
  }
  for (const c of kids.flat()) {
    if (c == null || c === false) continue;
    n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return n;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit', month: '2-digit', year: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
  } catch { return iso; }
}

function fmtPhone(num) {
  const d = String(num || '').replace(/\D/g, '');
  return d.length < 8 ? num : '+' + d;
}

async function api(path, opts = {}) {
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + state.token,
      ...(opts.headers || {}),
    },
    body: opts.body !== undefined
      ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
      : undefined,
  });
  let payload = null;
  try { payload = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = new Error((payload && (payload.error || payload.message)) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return payload;
}

// ----- health ping -----------------------------------------------------------
function startHealthPing() {
  const node = $('#health');
  const tick = async () => {
    try {
      const r = await fetch('/api/health');
      node.textContent = r.ok ? 'API OK' : 'API ' + r.status;
      node.className = 'health ' + (r.ok ? 'ok' : 'err');
    } catch {
      node.textContent = 'API hors ligne';
      node.className = 'health err';
    }
  };
  tick();
  setInterval(tick, 15_000);
}

// =============================================================================
// Boot + auth
// =============================================================================
function boot() {
  state.token = localStorage.getItem(TOKEN_KEY) || '';
  if (!state.token) return renderAuthGate();

  $('#logout').style.display = '';
  $('#logout').onclick = () => {
    localStorage.removeItem(TOKEN_KEY);
    location.reload();
  };
  startHealthPing();
  loadTenants();
}

function renderAuthGate() {
  $('#logout').style.display = 'none';
  $('#tenant-select').style.display = 'none';
  $('#root').innerHTML = `
    <div class="auth-gate">
      <h1>relayz<span style="color:var(--accent)">.</span></h1>
      <p class="sub">Connecte-toi pour accéder à ton tableau de bord.</p>
      <div class="card">
        <label class="field">
          <span class="lbl">Code d'accès</span>
          <input id="gate-token" type="password" autocomplete="off" placeholder="••••••••••••" autofocus>
        </label>
        <button id="gate-go">Se connecter</button>
        <p id="gate-err" class="error small" style="margin-top:12px;"></p>
      </div>
    </div>`;
  const submit = async () => {
    const v = $('#gate-token').value.trim();
    if (!v) return;
    state.token = v;
    try {
      await api('/tenants');                 // valide réellement le token
      localStorage.setItem(TOKEN_KEY, v);
      boot();
    } catch {
      state.token = '';
      $('#gate-err').textContent = 'Code refusé.';
    }
  };
  $('#gate-go').onclick = submit;
  $('#gate-token').onkeydown = (e) => { if (e.key === 'Enter') submit(); };
}

// =============================================================================
// Sélection du compte (tenant)
// =============================================================================
async function loadTenants() {
  try {
    state.tenants = await api('/tenants');
  } catch (err) {
    if (err.status === 401) { localStorage.removeItem(TOKEN_KEY); return boot(); }
    $('#root').innerHTML = `<div class="card"><p class="error">Erreur : ${escapeHtml(err.message)}</p></div>`;
    return;
  }

  const sel = $('#tenant-select');
  if (state.tenants.length === 0) {
    sel.style.display = 'none';
    return renderNoTenant();
  }

  // Restaure la sélection si toujours valide, sinon prend le premier.
  const saved = localStorage.getItem(TENANT_KEY);
  state.tenantId = state.tenants.some((t) => t.id === saved) ? saved : state.tenants[0].id;
  localStorage.setItem(TENANT_KEY, state.tenantId);

  // Le sélecteur n'apparaît que s'il y a plusieurs comptes (revendeur = 1 compte).
  if (state.tenants.length > 1) {
    sel.style.display = '';
    sel.innerHTML = state.tenants
      .map((t) => `<option value="${t.id}" ${t.id === state.tenantId ? 'selected' : ''}>${escapeHtml(t.nom)}</option>`)
      .join('');
    sel.onchange = () => {
      state.tenantId = sel.value;
      localStorage.setItem(TENANT_KEY, state.tenantId);
      renderDashboard();
    };
  } else {
    sel.style.display = 'none';
  }

  renderDashboard();
}

function currentTenant() {
  return state.tenants.find((t) => t.id === state.tenantId);
}

// Aucun compte encore créé → on permet d'en créer un directement.
function renderNoTenant() {
  $('#root').innerHTML = `
    <div class="page-title"><h1>Bienvenue sur relayz</h1></div>
    <div class="card">
      <h2>Créer ton premier compte</h2>
      <p class="hint">Un compte = un numéro WhatsApp connecté. Tu pourras scanner le QR juste après.</p>
      <label class="field"><span class="lbl">Nom commercial</span>
        <input id="nt-nom" type="text" placeholder="Ex. Karim Sneakers" maxlength="120"></label>
      <label class="field"><span class="lbl">Email</span>
        <input id="nt-email" type="email" placeholder="karim@exemple.fr"></label>
      <label class="field"><span class="lbl">Forfait</span>
        <select id="nt-forfait">
          <option value="1">Forfait 1 — 300 €/mois</option>
          <option value="2">Forfait 2 — 500 €/mois</option>
        </select></label>
      <div class="row"><button id="nt-go">Créer le compte</button>
        <span id="nt-msg" class="small muted"></span></div>
    </div>`;
  $('#nt-go').onclick = async () => {
    const nom = $('#nt-nom').value.trim();
    const email = $('#nt-email').value.trim();
    const forfait = Number($('#nt-forfait').value);
    const msg = $('#nt-msg');
    if (!nom || !email) { msg.className = 'small error'; msg.textContent = 'Nom et email requis.'; return; }
    const btn = $('#nt-go'); btn.disabled = true; btn.textContent = 'Création…';
    try {
      await api('/tenants', { method: 'POST', body: { nom, email, forfait } });
      await loadTenants();
    } catch (err) {
      msg.className = 'small error'; msg.textContent = '⚠ ' + err.message;
      btn.disabled = false; btn.textContent = 'Créer le compte';
    }
  };
}

// =============================================================================
// Shell dashboard + onglets
// =============================================================================
function renderDashboard() {
  const t = currentTenant();
  const hash = (location.hash || '').replace('#', '');
  state.tab = VALID_TABS.includes(hash) ? hash : 'connexion';

  $('#root').innerHTML = `
    <div class="page-title">
      <div>
        <h1>${escapeHtml(t.nom)}</h1>
        <p class="muted small" style="margin:4px 0 0;">
          Forfait ${t.forfait} ·
          <span class="badge ${t.actif ? 'actif' : 'inactif'}">${t.actif ? 'actif' : 'inactif'}</span>
        </p>
      </div>
    </div>
    <div class="tabs">
      <div class="tab" data-tab="connexion">Connexion WhatsApp</div>
      <div class="tab" data-tab="contacts">Contacts</div>
      <div class="tab" data-tab="campagnes">Campagnes</div>
      <div class="tab" data-tab="stats">Stats</div>
    </div>
    <div id="tab-connexion" class="tab-panel"></div>
    <div id="tab-contacts"  class="tab-panel"></div>
    <div id="tab-campagnes" class="tab-panel"></div>
    <div id="tab-stats"     class="tab-panel"></div>`;

  $$('.tabs .tab').forEach((n) => n.onclick = () => setTab(n.dataset.tab));
  setTab(state.tab, true);
  startPolling();
}

function setTab(tab, skipRender = false) {
  if (!VALID_TABS.includes(tab)) tab = 'connexion';
  state.tab = tab;
  location.hash = tab;
  $$('.tabs .tab').forEach((n) => n.classList.toggle('active', n.dataset.tab === tab));
  $$('.tab-panel').forEach((n) => n.classList.toggle('active', n.id === 'tab-' + tab));
  if (!skipRender) renderActiveTab();
}

function renderActiveTab() {
  if      (state.tab === 'connexion') renderConnexion();
  else if (state.tab === 'contacts')  renderContacts();
  else if (state.tab === 'campagnes') renderCampagnes();
  else if (state.tab === 'stats')     renderStats();
}

// Polling léger : QR et stats se rafraîchissent seuls.
function startPolling() {
  if (state.poll) clearInterval(state.poll);
  state.poll = setInterval(() => {
    if (document.hidden) return;
    if (state.tab === 'connexion' || state.tab === 'stats') renderActiveTab();
  }, 5_000);
}

// =============================================================================
// Onglet 1 — Connexion WhatsApp (QR)
// =============================================================================
async function renderConnexion() {
  const panel = $('#tab-connexion');
  if (!panel.innerHTML) panel.innerHTML = `<p class="muted">Chargement…</p>`;

  let qr;
  try {
    qr = await api(`/sessions/${state.tenantId}/qr`);
  } catch (err) {
    panel.innerHTML = `<div class="card"><p class="error">Session indisponible : ${escapeHtml(err.message)}</p></div>`;
    return;
  }

  if (qr.status === 'connected') {
    panel.innerHTML = `
      <div class="card">
        <div class="connected-banner">
          <div class="icon">✓</div>
          <div><strong>WhatsApp connecté</strong><br>
            <span class="muted small">Ton numéro est relié. Tu peux lancer tes campagnes.</span></div>
        </div>
        <div class="row" style="margin-top:16px;">
          <button class="secondary" id="cx-refresh">Rafraîchir</button>
          <button class="danger" id="cx-logout">Déconnecter</button>
        </div>
      </div>`;
  } else if (qr.qr_data_url) {
    panel.innerHTML = `
      <div class="card">
        <h2>Connecter WhatsApp</h2>
        <div class="qr-wrap">
          <img src="${qr.qr_data_url}" alt="QR WhatsApp">
          <div class="qr-status">Statut : <span class="badge ${qr.status}">${qr.status}</span></div>
          <div class="qr-help">
            <strong>3 étapes :</strong><br>
            1. Ouvre WhatsApp sur ton téléphone<br>
            2. Menu (⋮) → <em>Appareils liés</em> → <em>Lier un appareil</em><br>
            3. Scanne ce QR code
          </div>
        </div>
        <div class="row" style="margin-top:14px;justify-content:center;">
          <button class="secondary" id="cx-refresh">Rafraîchir le QR</button>
        </div>
      </div>`;
  } else {
    panel.innerHTML = `
      <div class="card">
        <p>Initialisation de la session… <span class="badge ${qr.status}">${qr.status}</span></p>
        <div class="row" style="margin-top:12px;"><button class="secondary" id="cx-refresh">Rafraîchir</button></div>
      </div>`;
  }

  const r = $('#cx-refresh', panel); if (r) r.onclick = renderConnexion;
  const lo = $('#cx-logout', panel);
  if (lo) lo.onclick = async () => {
    if (!confirm('Déconnecter WhatsApp ? Il faudra rescanner un QR.')) return;
    try { await api(`/sessions/${state.tenantId}/logout`, { method: 'POST' }); renderConnexion(); }
    catch (err) { alert('Erreur : ' + err.message); }
  };
}

// =============================================================================
// Onglet 2 — Contacts (import copier-coller)
// =============================================================================
async function renderContacts() {
  const panel = $('#tab-contacts');
  panel.innerHTML = `
    <div class="card">
      <h2>Importer des contacts</h2>
      <p class="hint">Un contact par ligne. Formats acceptés :
        <code>Karim 0612345678</code>, <code>Léa;+33687654321</code>, <code>Mehdi,33611223344</code>.</p>
      <label class="field"><span class="lbl">Coller la liste</span>
        <textarea id="imp-raw" placeholder="Karim 0612345678&#10;Léa +33687654321&#10;Mehdi, 0788991122"></textarea></label>
      <div class="row"><button id="imp-go">Importer</button><span id="imp-msg" class="small muted"></span></div>
      <div id="imp-err" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline;">
        <h2 style="margin:0;">Contacts</h2><span class="muted small" id="ct-count"></span></div>
      <div id="ct-wrap" class="empty">Chargement…</div>
    </div>`;
  $('#imp-go').onclick = onImport;
  await refreshContacts();
}

async function refreshContacts() {
  try {
    const rows = await api(`/tenants/${state.tenantId}/contacts`);
    $('#ct-count').textContent = `${rows.length} contact${rows.length > 1 ? 's' : ''} (1000 max affichés)`;
    const wrap = $('#ct-wrap');
    if (rows.length === 0) { wrap.className = 'empty'; wrap.textContent = 'Aucun contact pour le moment.'; return; }
    wrap.className = '';
    const tbl = el('table', {},
      el('thead', {}, el('tr', {},
        el('th', {}, 'Prénom'), el('th', {}, 'Numéro'), el('th', {}, 'Statut'),
        el('th', {}, 'Ajouté'), el('th', {}, 'Dernier envoi'))),
      el('tbody', {}, ...rows.map((c) => el('tr', {},
        el('td', {}, c.prenom),
        el('td', { class: 'mono small' }, fmtPhone(c.numero)),
        el('td', {}, el('span', { class: `pill ${c.statut}` }, c.statut)),
        el('td', { class: 'muted small nowrap' }, fmtDate(c.date_ajout)),
        el('td', { class: 'muted small nowrap' }, c.date_dernier_envoi ? fmtDate(c.date_dernier_envoi) : '—')))));
    wrap.innerHTML = ''; wrap.append(tbl);
  } catch (err) {
    $('#ct-wrap').innerHTML = `<p class="error small">Erreur : ${escapeHtml(err.message)}</p>`;
  }
}

async function onImport() {
  const raw = $('#imp-raw').value;
  const msg = $('#imp-msg'), errBox = $('#imp-err'), btn = $('#imp-go');
  msg.textContent = ''; errBox.innerHTML = '';
  if (!raw.trim()) { msg.className = 'small error'; msg.textContent = 'Aucune ligne à importer.'; return; }
  btn.disabled = true; btn.textContent = 'Import…';
  try {
    const r = await api(`/tenants/${state.tenantId}/contacts/import`, { method: 'POST', body: { raw } });
    msg.className = 'small success';
    msg.textContent = `✓ ${r.inserted} ajouté(s), ${r.skipped} doublon(s) ignoré(s).`;
    if (Array.isArray(r.parse_errors) && r.parse_errors.length) {
      errBox.innerHTML = `<p class="small muted"><strong>${r.parse_errors.length} ligne(s) ignorée(s) :</strong></p>
        <ul class="small muted">${r.parse_errors.slice(0, 20).map((e) =>
          `<li>${escapeHtml(e.line)} — <em>${escapeHtml(e.reason)}</em></li>`).join('')}</ul>`;
    }
    $('#imp-raw').value = '';
    await refreshContacts();
  } catch (err) { msg.className = 'small error'; msg.textContent = '⚠ ' + err.message; }
  finally { btn.disabled = false; btn.textContent = 'Importer'; }
}

// =============================================================================
// Onglet 3 — Campagnes (templates + lancer/pause)
// =============================================================================
async function renderCampagnes() {
  const panel = $('#tab-campagnes');
  panel.innerHTML = `
    <div class="card">
      <h2>Nouvelle campagne</h2>
      <p class="hint">Mets plusieurs variantes : relayz fait tourner pour ne jamais envoyer deux fois le même texte.</p>
      <label class="field"><span class="lbl">Nom de la campagne</span>
        <input id="cp-nom" type="text" placeholder="Ex. Drop Jordan 4 — mai" maxlength="200"></label>
      <label class="field"><span class="lbl">Messages — un par ligne. Variable : <code>{{prenom}}</code></span>
        <textarea id="cp-tpl" placeholder="Salut {{prenom}}, on vient de recevoir la Jordan 4 en 42, ça t'intéresse ?&#10;Hello {{prenom}}, nouveau drop en stock, je te montre ?&#10;Yo {{prenom}}, dispo sur Jordan 4 maintenant si tu veux."></textarea></label>
      <div class="row"><button id="cp-create">Créer la campagne</button><span id="cp-msg" class="small muted"></span></div>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline;">
        <h2 style="margin:0;">Campagnes</h2><span class="muted small" id="cp-count"></span></div>
      <div id="cp-wrap" class="empty">Chargement…</div>
    </div>`;
  $('#cp-create').onclick = onCreateCampagne;
  await refreshCampagnes();
}

async function refreshCampagnes() {
  try {
    const rows = await api(`/tenants/${state.tenantId}/campagnes`);
    $('#cp-count').textContent = `${rows.length} campagne${rows.length > 1 ? 's' : ''}`;
    const wrap = $('#cp-wrap');
    if (rows.length === 0) { wrap.className = 'empty'; wrap.textContent = 'Aucune campagne pour le moment.'; return; }
    wrap.className = '';
    const tbl = el('table', {},
      el('thead', {}, el('tr', {},
        el('th', {}, 'Nom'), el('th', {}, 'Statut'),
        el('th', { class: 'right' }, 'Envoyés'), el('th', { class: 'right' }, 'En file'),
        el('th', {}, 'Créée'), el('th', { class: 'right' }, ''))),
      el('tbody', {}, ...rows.map((c) => el('tr', {},
        el('td', {}, c.nom),
        el('td', {}, el('span', { class: `pill ${c.statut}` }, c.statut)),
        el('td', { class: 'right mono' }, String(c.envoyes ?? 0)),
        el('td', { class: 'right mono' }, String(c.en_attente ?? 0)),
        el('td', { class: 'muted small nowrap' }, fmtDate(c.date_creation)),
        el('td', { class: 'actions' },
          el('button', { onClick: () => lancerCampagne(c.id) }, 'Lancer'), ' ',
          el('button', { class: 'secondary', onClick: () => pauseCampagne(c.id) }, 'Pause'))))));
    wrap.innerHTML = ''; wrap.append(tbl);
  } catch (err) {
    $('#cp-wrap').innerHTML = `<p class="error small">Erreur : ${escapeHtml(err.message)}</p>`;
  }
}

async function onCreateCampagne() {
  const nom = $('#cp-nom').value.trim();
  const templates = $('#cp-tpl').value.split('\n').map((s) => s.trim()).filter(Boolean);
  const msg = $('#cp-msg'), btn = $('#cp-create');
  if (!nom || templates.length === 0) { msg.className = 'small error'; msg.textContent = 'Nom et au moins un message requis.'; return; }
  if (templates.length > 20) { msg.className = 'small error'; msg.textContent = '20 messages max.'; return; }
  btn.disabled = true; btn.textContent = 'Création…'; msg.textContent = '';
  try {
    await api(`/tenants/${state.tenantId}/campagnes`, { method: 'POST', body: { nom, templates } });
    msg.className = 'small success'; msg.textContent = '✓ Campagne créée.';
    $('#cp-nom').value = ''; $('#cp-tpl').value = '';
    await refreshCampagnes();
  } catch (err) { msg.className = 'small error'; msg.textContent = '⚠ ' + err.message; }
  finally { btn.disabled = false; btn.textContent = 'Créer la campagne'; }
}

async function lancerCampagne(id) {
  if (!confirm('Lancer la campagne sur tous les contacts au statut "nouveau" ?')) return;
  try {
    const r = await api(`/tenants/${state.tenantId}/campagnes/${id}/lancer`, { method: 'POST', body: {} });
    alert(`${r.scheduled} message(s) programmé(s).\n\nPremier envoi : ${r.firstAt ? fmtDate(r.firstAt) : '—'}\nDernier envoi : ${r.lastAt ? fmtDate(r.lastAt) : '—'}`);
    await refreshCampagnes();
  } catch (err) { alert('Erreur : ' + err.message); }
}

async function pauseCampagne(id) {
  if (!confirm('Mettre cette campagne en pause ?')) return;
  try { await api(`/tenants/${state.tenantId}/campagnes/${id}/pause`, { method: 'POST' }); await refreshCampagnes(); }
  catch (err) { alert('Erreur : ' + err.message); }
}

// =============================================================================
// Onglet 4 — Stats live
// =============================================================================
async function renderStats() {
  const panel = $('#tab-stats');
  const first = !panel.innerHTML;
  if (first) {
    panel.innerHTML = `
      <div class="card"><h2>Aujourd'hui</h2><div class="stats-grid" id="st-today"></div></div>
      <div class="card"><h2>Répartition des contacts</h2><div id="st-rep" class="empty">Chargement…</div></div>
      <div class="card"><h2>File d'attente</h2><div class="stats-grid" id="st-queue"></div></div>
      <p class="muted small">Rafraîchissement automatique toutes les 5 secondes.</p>`;
  }
  try {
    const s = await api(`/tenants/${state.tenantId}/campagnes/stats`);
    const nouveaux = (s.contacts_par_statut.find((x) => x.statut === 'nouveau')?.n) || 0;
    const total = s.contacts_par_statut.reduce((a, x) => a + x.n, 0);

    $('#st-today').innerHTML = `
      <div class="stat-tile info"><div class="n">${s.envoyes_aujourdhui}</div><div class="l">Envoyés aujourd'hui</div></div>
      <div class="stat-tile accent"><div class="n">${s.reponses_aujourdhui}</div><div class="l">Réponses aujourd'hui</div></div>
      <div class="stat-tile"><div class="n">${nouveaux}</div><div class="l">À démarcher</div></div>
      <div class="stat-tile"><div class="n">${total}</div><div class="l">Contacts total</div></div>`;

    const rep = $('#st-rep');
    if (s.contacts_par_statut.length === 0) {
      rep.className = 'empty'; rep.textContent = 'Aucun contact pour le moment.';
    } else {
      rep.className = '';
      const order = ['nouveau', 'envoye', 'repondu', 'pas_interesse', 'blacklist'];
      const sorted = [...s.contacts_par_statut].sort((a, b) => order.indexOf(a.statut) - order.indexOf(b.statut));
      rep.innerHTML = `<table><thead><tr><th>Statut</th><th class="right">Nombre</th><th class="right">Part</th></tr></thead>
        <tbody>${sorted.map((r) => `<tr>
          <td><span class="pill ${r.statut}">${r.statut}</span></td>
          <td class="right mono">${r.n}</td>
          <td class="right mono muted">${total ? Math.round(r.n * 100 / total) : 0}%</td></tr>`).join('')}</tbody></table>`;
    }
    $('#st-queue').innerHTML = `<div class="stat-tile"><div class="n">${s.file_en_attente}</div><div class="l">Messages en attente d'envoi</div></div>`;
  } catch (err) {
    if (first) panel.innerHTML = `<div class="card"><p class="error">Erreur : ${escapeHtml(err.message)}</p></div>`;
  }
}

// ----- navigation back/forward -----------------------------------------------
window.addEventListener('hashchange', () => {
  const next = (location.hash || '').replace('#', '');
  if (VALID_TABS.includes(next) && next !== state.tab && currentTenant()) setTab(next);
});

boot();
