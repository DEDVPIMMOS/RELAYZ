// =============================================================================
// relayz — page tenant détaillée (4 onglets : Connexion / Contacts / Campagnes / Stats)
// =============================================================================

import {
  api, $, $$, el, escapeHtml,
  getToken, clearToken, renderAuthGate,
  startHealthPing, getQueryParam, fmtDate, fmtPhone,
} from './api.js';

const TENANT_ID = getQueryParam('id');
const VALID_TABS = ['connexion', 'contacts', 'campagnes', 'stats'];

let state = {
  tenant: null,
  tab: 'connexion',
  pollTimer: null,
};

// -----------------------------------------------------------------------------
// Boot
// -----------------------------------------------------------------------------
function boot() {
  if (!TENANT_ID) {
    $('#root').innerHTML = `<p class="error">Paramètre <code>id</code> manquant dans l'URL.</p>`;
    return;
  }
  if (!getToken()) {
    renderAuthGate('#root', boot);
    return;
  }
  startHealthPing('#health');
  loadTenant();
}

async function loadTenant() {
  try {
    const tenants = await api('/tenants');
    state.tenant = tenants.find((t) => t.id === TENANT_ID);
    if (!state.tenant) {
      $('#root').innerHTML = `<p class="error">Client introuvable.</p>`;
      return;
    }
    state.tab = pickInitialTab();
    renderShell();
    renderActiveTab();
    bindPolling();
  } catch (err) {
    if (err.status === 401) { clearToken(); boot(); return; }
    $('#root').innerHTML = `<p class="error">Erreur : ${escapeHtml(err.message)}</p>`;
  }
}

function pickInitialTab() {
  const hash = (window.location.hash || '').replace('#', '');
  return VALID_TABS.includes(hash) ? hash : 'connexion';
}

// -----------------------------------------------------------------------------
// Shell : header tenant + tabs
// -----------------------------------------------------------------------------
function renderShell() {
  const t = state.tenant;
  $('#root').innerHTML = `
    <div class="page-title">
      <div>
        <h1>${escapeHtml(t.nom)}</h1>
        <p class="muted small" style="margin:4px 0 0;">
          ${escapeHtml(t.email)} · Forfait ${t.forfait} ·
          <span class="badge ${t.actif ? 'actif' : 'inactif'}">${t.actif ? 'actif' : 'inactif'}</span>
        </p>
      </div>
      <div class="row">
        <button class="secondary" id="toggle-actif">${t.actif ? 'Désactiver' : 'Réactiver'}</button>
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
    <div id="tab-stats"     class="tab-panel"></div>
  `;

  $$('.tabs .tab').forEach((node) => {
    node.addEventListener('click', () => setTab(node.dataset.tab));
  });

  $('#toggle-actif').onclick = onToggleActif;

  setTab(state.tab, /* skipRender */ true);
}

function setTab(tab, skipRender = false) {
  if (!VALID_TABS.includes(tab)) tab = 'connexion';
  state.tab = tab;
  window.location.hash = tab;

  $$('.tabs .tab').forEach((n) =>
    n.classList.toggle('active', n.dataset.tab === tab)
  );
  $$('.tab-panel').forEach((n) =>
    n.classList.toggle('active', n.id === 'tab-' + tab)
  );

  if (!skipRender) renderActiveTab();
}

function renderActiveTab() {
  if      (state.tab === 'connexion') renderConnexion();
  else if (state.tab === 'contacts')  renderContacts();
  else if (state.tab === 'campagnes') renderCampagnes();
  else if (state.tab === 'stats')     renderStats();
}

// -----------------------------------------------------------------------------
// Polling — quand la session attend un QR, on recharge plus souvent.
// -----------------------------------------------------------------------------
function bindPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (document.hidden) return;
    if (state.tab === 'connexion' || state.tab === 'stats') {
      renderActiveTab();
    }
  }, 5_000);
}

// -----------------------------------------------------------------------------
// Actions tenant
// -----------------------------------------------------------------------------
async function onToggleActif() {
  const next = !state.tenant.actif;
  const verb = next ? 'réactiver' : 'désactiver';
  if (!confirm(`Confirmer : ${verb} ce client ?`)) return;
  try {
    state.tenant = await api(`/tenants/${TENANT_ID}`, {
      method: 'PATCH',
      body: { actif: next },
    });
    renderShell();
    renderActiveTab();
  } catch (err) {
    alert('Erreur : ' + err.message);
  }
}

// =============================================================================
// Onglet 1 — Connexion WhatsApp (QR code)
// =============================================================================
async function renderConnexion() {
  const panel = $('#tab-connexion');
  if (!panel.innerHTML) panel.innerHTML = `<p class="muted">Chargement…</p>`;

  let qr;
  try {
    qr = await api(`/sessions/${TENANT_ID}/qr`);
  } catch (err) {
    panel.innerHTML = `
      <div class="card">
        <p class="error">Impossible de récupérer la session : ${escapeHtml(err.message)}</p>
      </div>`;
    return;
  }

  if (qr.status === 'connected') {
    panel.innerHTML = `
      <div class="card">
        <div class="connected-banner">
          <div class="icon">✓</div>
          <div>
            <strong>WhatsApp connecté</strong><br>
            <span class="muted small">La session reçoit et envoie des messages. Les campagnes peuvent être lancées.</span>
          </div>
        </div>
        <div class="row" style="margin-top:16px;">
          <button class="secondary" id="btn-refresh">Rafraîchir</button>
          <button class="danger"   id="btn-logout">Déconnecter</button>
        </div>
      </div>
      <div class="card">
        <h2>Comment ça marche</h2>
        <p class="hint">Si tu déconnectes la session, le client devra rescanner un nouveau QR depuis WhatsApp pour relier son numéro.</p>
      </div>
    `;
  } else if (qr.qr_data_url) {
    panel.innerHTML = `
      <div class="card">
        <h2>Scanner le QR depuis WhatsApp</h2>
        <div class="qr-wrap">
          <img src="${qr.qr_data_url}" alt="QR WhatsApp">
          <div class="qr-status">Statut : <span class="badge ${qr.status}">${qr.status}</span></div>
          <p class="qr-help">
            <strong>Étapes :</strong><br>
            1. Ouvre WhatsApp sur ton téléphone<br>
            2. Menu (⋮) → <em>Appareils liés</em> → <em>Lier un appareil</em><br>
            3. Pointe ton téléphone vers ce code
          </p>
        </div>
        <div class="row" style="margin-top:16px;justify-content:center;">
          <button class="secondary" id="btn-refresh">Rafraîchir le QR</button>
        </div>
      </div>
    `;
  } else {
    panel.innerHTML = `
      <div class="card">
        <p>Session en cours d'initialisation… <span class="badge ${qr.status}">${qr.status}</span></p>
        <div class="row" style="margin-top:12px;">
          <button class="secondary" id="btn-refresh">Rafraîchir</button>
        </div>
      </div>
    `;
  }

  const refreshBtn = $('#btn-refresh', panel);
  if (refreshBtn) refreshBtn.onclick = renderConnexion;
  const logoutBtn = $('#btn-logout', panel);
  if (logoutBtn) logoutBtn.onclick = async () => {
    if (!confirm('Déconnecter la session WhatsApp ? Le client devra rescanner un QR.')) return;
    try {
      await api(`/sessions/${TENANT_ID}/logout`, { method: 'POST' });
      renderConnexion();
    } catch (err) { alert('Erreur : ' + err.message); }
  };
}

// =============================================================================
// Onglet 2 — Contacts (import copier-coller + liste)
// =============================================================================
async function renderContacts() {
  const panel = $('#tab-contacts');
  panel.innerHTML = `
    <div class="card">
      <h2>Importer des contacts</h2>
      <p class="hint">
        Un contact par ligne, format flexible.<br>
        Exemples acceptés :
        <code>Karim 0612345678</code>,
        <code>Léa;+33687654321</code>,
        <code>Mehdi,33611223344</code>.
      </p>
      <label class="field">
        <span class="lbl">Coller la liste</span>
        <textarea id="import-raw" placeholder="Karim 0612345678
Léa +33687654321
Mehdi, 0788991122"></textarea>
      </label>
      <div class="row">
        <button id="import-go">Importer</button>
        <span id="import-msg" class="small muted"></span>
      </div>
      <div id="import-errors" style="margin-top:12px;"></div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline;">
        <h2 style="margin:0;">Contacts</h2>
        <span class="muted small" id="contacts-count"></span>
      </div>
      <div id="contacts-table-wrap" class="empty">Chargement…</div>
    </div>
  `;

  $('#import-go').onclick = onImport;
  await refreshContacts();
}

async function refreshContacts() {
  try {
    const rows = await api(`/tenants/${TENANT_ID}/contacts`);
    $('#contacts-count').textContent =
      `${rows.length} contact${rows.length > 1 ? 's' : ''} (1000 max affichés)`;

    const wrap = $('#contacts-table-wrap');
    if (rows.length === 0) {
      wrap.className = 'empty';
      wrap.textContent = 'Aucun contact pour le moment.';
      return;
    }
    wrap.className = '';

    const t = el('table', {});
    t.append(
      el('thead', {}, el('tr', {},
        el('th', {}, 'Prénom'),
        el('th', {}, 'Numéro'),
        el('th', {}, 'Statut'),
        el('th', {}, 'Ajouté le'),
        el('th', {}, 'Dernier envoi'),
      )),
      el('tbody', {}, ...rows.map((c) => el('tr', {},
        el('td', {}, c.prenom),
        el('td', { class: 'mono small' }, fmtPhone(c.numero)),
        el('td', {}, el('span', { class: `pill ${c.statut}` }, c.statut)),
        el('td', { class: 'muted small nowrap' }, fmtDate(c.date_ajout)),
        el('td', { class: 'muted small nowrap' }, c.date_dernier_envoi ? fmtDate(c.date_dernier_envoi) : '—'),
      ))),
    );
    wrap.innerHTML = '';
    wrap.append(t);
  } catch (err) {
    $('#contacts-table-wrap').innerHTML = `<p class="error small">Erreur : ${escapeHtml(err.message)}</p>`;
  }
}

async function onImport() {
  const raw = $('#import-raw').value;
  const msg = $('#import-msg');
  const errBox = $('#import-errors');
  const btn = $('#import-go');

  msg.textContent = '';
  errBox.innerHTML = '';

  if (!raw.trim()) {
    msg.textContent = 'Aucune ligne à importer.';
    msg.className = 'small error';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Import en cours…';

  try {
    const r = await api(`/tenants/${TENANT_ID}/contacts/import`, {
      method: 'POST',
      body: { raw },
    });
    msg.className = 'small success';
    msg.textContent = `✓ ${r.inserted} ajouté${r.inserted > 1 ? 's' : ''}, ${r.skipped} doublon${r.skipped > 1 ? 's' : ''} ignoré${r.skipped > 1 ? 's' : ''}.`;

    if (Array.isArray(r.parse_errors) && r.parse_errors.length) {
      errBox.innerHTML = `
        <p class="small muted"><strong>${r.parse_errors.length} ligne(s) ignorée(s) :</strong></p>
        <ul class="small muted">${r.parse_errors.slice(0, 20).map((e) =>
          `<li>${escapeHtml(e.line)} — <em>${escapeHtml(e.reason)}</em></li>`).join('')}</ul>
      `;
    }

    $('#import-raw').value = '';
    await refreshContacts();
  } catch (err) {
    msg.className = 'small error';
    msg.textContent = '⚠ ' + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Importer';
  }
}

// =============================================================================
// Onglet 3 — Campagnes (création templates + liste + actions)
// =============================================================================
async function renderCampagnes() {
  const panel = $('#tab-campagnes');
  panel.innerHTML = `
    <div class="card">
      <h2>Nouvelle campagne</h2>
      <p class="hint">Tu peux mettre plusieurs variantes du message — relayz fait tourner pour ne pas envoyer deux fois le même texte.</p>
      <label class="field">
        <span class="lbl">Nom de la campagne</span>
        <input id="camp-nom" type="text" placeholder="Ex. Drop Jordan 4 — mai" maxlength="200">
      </label>
      <label class="field">
        <span class="lbl">Templates — un par ligne. Variable disponible : <code>{{prenom}}</code></span>
        <textarea id="camp-templates" placeholder="Salut {{prenom}}, on vient de recevoir la Jordan 4 en 42, ça t'intéresse ?
Hello {{prenom}}, nouveau drop en stock, je te montre ?
Yo {{prenom}}, dispo sur Jordan 4 tout de suite si tu veux."></textarea>
      </label>
      <div class="row">
        <button id="camp-create">Créer la campagne</button>
        <span id="camp-msg" class="small muted"></span>
      </div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between;align-items:baseline;">
        <h2 style="margin:0;">Campagnes</h2>
        <span class="muted small" id="camp-count"></span>
      </div>
      <div id="camp-table-wrap" class="empty">Chargement…</div>
    </div>
  `;

  $('#camp-create').onclick = onCreateCampagne;
  await refreshCampagnes();
}

async function refreshCampagnes() {
  try {
    const rows = await api(`/tenants/${TENANT_ID}/campagnes`);
    $('#camp-count').textContent = `${rows.length} campagne${rows.length > 1 ? 's' : ''}`;

    const wrap = $('#camp-table-wrap');
    if (rows.length === 0) {
      wrap.className = 'empty';
      wrap.textContent = 'Aucune campagne pour le moment.';
      return;
    }
    wrap.className = '';

    const t = el('table', {});
    t.append(
      el('thead', {}, el('tr', {},
        el('th', {}, 'Nom'),
        el('th', {}, 'Statut'),
        el('th', { class: 'right' }, 'Envoyés'),
        el('th', { class: 'right' }, 'En file'),
        el('th', {}, 'Créée'),
        el('th', { class: 'right' }, ''),
      )),
      el('tbody', {}, ...rows.map((c) => {
        const lancerBtn = el('button', {
          onClick: () => lancerCampagne(c.id),
        }, 'Lancer');
        const pauseBtn = el('button', {
          class: 'secondary',
          onClick: () => pauseCampagne(c.id),
        }, 'Pause');
        return el('tr', {},
          el('td', {}, c.nom),
          el('td', {}, el('span', { class: `pill ${c.statut}` }, c.statut)),
          el('td', { class: 'right mono' }, String(c.envoyes ?? 0)),
          el('td', { class: 'right mono' }, String(c.en_attente ?? 0)),
          el('td', { class: 'muted small nowrap' }, fmtDate(c.date_creation)),
          el('td', { class: 'actions' }, lancerBtn, ' ', pauseBtn),
        );
      })),
    );
    wrap.innerHTML = '';
    wrap.append(t);
  } catch (err) {
    $('#camp-table-wrap').innerHTML = `<p class="error small">Erreur : ${escapeHtml(err.message)}</p>`;
  }
}

async function onCreateCampagne() {
  const nom = $('#camp-nom').value.trim();
  const templates = $('#camp-templates').value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const msg = $('#camp-msg');
  const btn = $('#camp-create');

  if (!nom || templates.length === 0) {
    msg.className = 'small error';
    msg.textContent = 'Nom et au moins un template requis.';
    return;
  }
  if (templates.length > 20) {
    msg.className = 'small error';
    msg.textContent = '20 templates max.';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Création…';
  msg.textContent = '';

  try {
    await api(`/tenants/${TENANT_ID}/campagnes`, {
      method: 'POST',
      body: { nom, templates },
    });
    msg.className = 'small success';
    msg.textContent = '✓ Campagne créée.';
    $('#camp-nom').value = '';
    $('#camp-templates').value = '';
    await refreshCampagnes();
  } catch (err) {
    msg.className = 'small error';
    msg.textContent = '⚠ ' + err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Créer la campagne';
  }
}

async function lancerCampagne(campId) {
  if (!confirm('Lancer la campagne sur tous les contacts au statut "nouveau" ?')) return;
  try {
    const r = await api(`/tenants/${TENANT_ID}/campagnes/${campId}/lancer`, {
      method: 'POST',
      body: {},
    });
    const first = r.firstAt ? fmtDate(r.firstAt) : '—';
    const last  = r.lastAt  ? fmtDate(r.lastAt)  : '—';
    alert(`${r.scheduled} message${r.scheduled > 1 ? 's' : ''} programmé${r.scheduled > 1 ? 's' : ''}.\n\nPremier envoi : ${first}\nDernier envoi : ${last}`);
    await refreshCampagnes();
  } catch (err) {
    alert('Erreur : ' + err.message);
  }
}

async function pauseCampagne(campId) {
  if (!confirm('Mettre cette campagne en pause ?')) return;
  try {
    await api(`/tenants/${TENANT_ID}/campagnes/${campId}/pause`, { method: 'POST' });
    await refreshCampagnes();
  } catch (err) {
    alert('Erreur : ' + err.message);
  }
}

// =============================================================================
// Onglet 4 — Stats live
// =============================================================================
async function renderStats() {
  const panel = $('#tab-stats');
  // Rendu paresseux : on garde le DOM si déjà rendu pour éviter le flash
  // de "Chargement…" à chaque tick de polling.
  const firstRender = !panel.innerHTML;
  if (firstRender) {
    panel.innerHTML = `
      <div class="card">
        <h2>Aujourd'hui</h2>
        <div class="stats-grid" id="stats-today"></div>
      </div>
      <div class="card">
        <h2>Répartition des contacts</h2>
        <div id="stats-statuts" class="empty">Chargement…</div>
      </div>
      <div class="card">
        <h2>File d'attente</h2>
        <div class="stats-grid" id="stats-queue"></div>
      </div>
      <p class="muted small">Rafraîchissement automatique toutes les 5 secondes.</p>
    `;
  }

  try {
    const s = await api(`/tenants/${TENANT_ID}/campagnes/stats`);
    const nouveaux = (s.contacts_par_statut.find((x) => x.statut === 'nouveau')?.n) || 0;
    const total    = s.contacts_par_statut.reduce((acc, x) => acc + x.n, 0);

    $('#stats-today').innerHTML = `
      <div class="stat-tile info"><div class="n">${s.envoyes_aujourdhui}</div><div class="l">Envoyés aujourd'hui</div></div>
      <div class="stat-tile accent"><div class="n">${s.reponses_aujourdhui}</div><div class="l">Réponses aujourd'hui</div></div>
      <div class="stat-tile"><div class="n">${nouveaux}</div><div class="l">À démarcher</div></div>
      <div class="stat-tile"><div class="n">${total}</div><div class="l">Contacts total</div></div>
    `;

    const statutsWrap = $('#stats-statuts');
    if (s.contacts_par_statut.length === 0) {
      statutsWrap.className = 'empty';
      statutsWrap.textContent = 'Aucun contact pour le moment.';
    } else {
      statutsWrap.className = '';
      const order = ['nouveau', 'envoye', 'repondu', 'pas_interesse', 'blacklist'];
      const sorted = [...s.contacts_par_statut].sort(
        (a, b) => order.indexOf(a.statut) - order.indexOf(b.statut)
      );
      statutsWrap.innerHTML = `
        <table>
          <thead><tr><th>Statut</th><th class="right">Nombre</th><th class="right">Part</th></tr></thead>
          <tbody>${sorted.map((row) => `
            <tr>
              <td><span class="pill ${row.statut}">${row.statut}</span></td>
              <td class="right mono">${row.n}</td>
              <td class="right mono muted">${total ? Math.round(row.n * 100 / total) : 0}%</td>
            </tr>`).join('')}
          </tbody>
        </table>
      `;
    }

    $('#stats-queue').innerHTML = `
      <div class="stat-tile"><div class="n">${s.file_en_attente}</div><div class="l">Messages en attente d'envoi</div></div>
    `;
  } catch (err) {
    if (firstRender) {
      panel.innerHTML = `<div class="card"><p class="error">Erreur : ${escapeHtml(err.message)}</p></div>`;
    }
  }
}

// -----------------------------------------------------------------------------
// Reload sur changement de hash (back/forward navigateur)
// -----------------------------------------------------------------------------
window.addEventListener('hashchange', () => {
  const next = (window.location.hash || '').replace('#', '');
  if (VALID_TABS.includes(next) && next !== state.tab) {
    setTab(next);
  }
});

boot();
