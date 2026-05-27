// =============================================================================
// relayz — page liste des tenants
// =============================================================================

import {
  api, $, el, escapeHtml, getToken, clearToken,
  renderAuthGate, startHealthPing, fmtDate,
} from './api.js';

const SESSION_STATUS_LABEL = {
  idle:       'inactif',
  connecting: 'connexion…',
  qr:         'QR à scanner',
  connected:  'connecté',
  closed:     'fermé',
};

// -----------------------------------------------------------------------------
// Boot
// -----------------------------------------------------------------------------
function boot() {
  if (!getToken()) {
    renderAuthGate('#root', boot);
    document.getElementById('logout').style.display = 'none';
    return;
  }
  document.getElementById('logout').style.display = '';
  startHealthPing('#health');
  $('#logout').onclick = () => { clearToken(); boot(); };

  renderPage();
}

// -----------------------------------------------------------------------------
// Page principale
// -----------------------------------------------------------------------------
async function renderPage() {
  $('#root').innerHTML = `
    <div class="page-title">
      <h1>Mes clients</h1>
      <span class="muted small" id="counter"></span>
    </div>

    <div class="card">
      <h2>Liste des clients</h2>
      <div id="list-wrap" class="empty">Chargement…</div>
    </div>

    <div class="card">
      <h2>Ajouter un client</h2>
      <p class="hint">Crée le compte, démarre la session WhatsApp, puis fait scanner le QR au revendeur depuis sa page.</p>
      <label class="field">
        <span class="lbl">Nom commercial</span>
        <input id="f-nom" type="text" placeholder="Ex. Karim Sneakers" maxlength="120">
      </label>
      <label class="field">
        <span class="lbl">Email</span>
        <input id="f-email" type="email" placeholder="karim@exemple.fr">
      </label>
      <label class="field">
        <span class="lbl">Forfait</span>
        <select id="f-forfait">
          <option value="1">Forfait 1 — 300 €/mois</option>
          <option value="2">Forfait 2 — 500 €/mois</option>
        </select>
      </label>
      <label class="field">
        <span class="lbl">Proxy SOCKS5 (optionnel)</span>
        <input id="f-proxy" type="url" placeholder="socks5://user:pass@host:port">
      </label>
      <div class="row">
        <button id="f-go">Créer le client</button>
        <span id="f-msg" class="small muted"></span>
      </div>
    </div>
  `;

  $('#f-go').onclick = onCreate;

  await refreshList();
}

// -----------------------------------------------------------------------------
// Liste des tenants (+ statut session par tenant)
// -----------------------------------------------------------------------------
async function refreshList() {
  try {
    const [tenants, sessions] = await Promise.all([
      api('/tenants'),
      api('/sessions'),
    ]);
    const sMap = Object.fromEntries(sessions.map((s) => [s.tenantId, s.status]));

    $('#counter').textContent = `${tenants.length} client${tenants.length > 1 ? 's' : ''}`;

    const wrap = $('#list-wrap');
    if (tenants.length === 0) {
      wrap.className = 'empty';
      wrap.textContent = 'Aucun client pour le moment.';
      return;
    }
    wrap.className = '';

    const table = el('table');
    const thead = el('thead', {}, el('tr', {},
      el('th', {}, 'Nom'),
      el('th', {}, 'Email'),
      el('th', {}, 'Forfait'),
      el('th', {}, 'WhatsApp'),
      el('th', {}, 'Statut'),
      el('th', {}, 'Créé'),
      el('th', { class: 'right' }, ''),
    ));
    const tbody = el('tbody', {});

    for (const t of tenants) {
      const status = sMap[t.id] || 'idle';
      const tr = el('tr', { class: 'row-tenant' },
        el('td', {}, t.nom),
        el('td', { class: 'muted small' }, t.email),
        el('td', {}, `F${t.forfait}`),
        el('td', {}, el('span', { class: `badge ${status}` }, SESSION_STATUS_LABEL[status] || status)),
        el('td', {}, el('span', { class: `badge ${t.actif ? 'actif' : 'inactif'}` }, t.actif ? 'actif' : 'inactif')),
        el('td', { class: 'muted small nowrap' }, fmtDate(t.date_creation)),
        el('td', { class: 'actions' },
          el('button', {
            onClick: () => { window.location.href = `/tenant.html?id=${encodeURIComponent(t.id)}`; },
          }, 'Ouvrir'),
        ),
      );
      // Le clic sur la ligne entière ouvre aussi le détail.
      tr.addEventListener('click', (e) => {
        if (e.target.tagName === 'BUTTON') return;
        window.location.href = `/tenant.html?id=${encodeURIComponent(t.id)}`;
      });
      tbody.append(tr);
    }
    table.append(thead, tbody);
    wrap.innerHTML = '';
    wrap.append(table);
  } catch (err) {
    $('#list-wrap').innerHTML = `<p class="error small">Erreur : ${escapeHtml(err.message)}</p>`;
    if (err.status === 401) { clearToken(); boot(); }
  }
}

// -----------------------------------------------------------------------------
// Création tenant
// -----------------------------------------------------------------------------
async function onCreate() {
  const nom     = $('#f-nom').value.trim();
  const email   = $('#f-email').value.trim();
  const forfait = Number($('#f-forfait').value);
  const proxy   = $('#f-proxy').value.trim() || null;
  const msg     = $('#f-msg');

  msg.textContent = '';
  msg.className   = 'small muted';

  if (!nom || !email) {
    msg.textContent = 'Nom et email obligatoires.';
    msg.className   = 'small error';
    return;
  }

  const btn = $('#f-go');
  btn.disabled = true;
  btn.textContent = 'Création…';

  try {
    const tenant = await api('/tenants', {
      method: 'POST',
      body: { nom, email, forfait, proxy_url: proxy },
    });
    msg.textContent = `✓ Client créé. Redirection…`;
    msg.className   = 'small success';
    setTimeout(() => {
      window.location.href = `/tenant.html?id=${encodeURIComponent(tenant.id)}`;
    }, 600);
  } catch (err) {
    msg.textContent = '⚠ ' + err.message;
    msg.className   = 'small error';
    btn.disabled = false;
    btn.textContent = 'Créer le client';
  }
}

boot();

// Refresh périodique de la liste pour voir le statut WhatsApp évoluer.
setInterval(() => { if (getToken() && $('#list-wrap')) refreshList(); }, 10_000);
