// =============================================================================
// relayz — wrapper API + helpers DOM
// =============================================================================

const TOKEN_KEY = 'relayz_token';

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}
export function setToken(t) {
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else   localStorage.removeItem(TOKEN_KEY);
}
export function clearToken() { setToken(''); }

// -----------------------------------------------------------------------------
// fetch wrapper — JSON in/out, Bearer token, erreurs lisibles.
// -----------------------------------------------------------------------------
export async function api(path, opts = {}) {
  const token = getToken();
  const res = await fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + token,
      ...(opts.headers || {}),
    },
    body: opts.body !== undefined
      ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
      : undefined,
  });

  let payload = null;
  try { payload = await res.json(); } catch { /* pas du JSON, on ignore */ }

  if (!res.ok) {
    const msg = (payload && (payload.error || payload.message))
      || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return payload;
}

// -----------------------------------------------------------------------------
// DOM helpers
// -----------------------------------------------------------------------------
export const $  = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k === 'class')          node.className = v;
    else if (k === 'dataset')   Object.assign(node.dataset, v);
    else if (k.startsWith('on'))node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html')      node.innerHTML = v;
    else                        node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// -----------------------------------------------------------------------------
// Formatage
// -----------------------------------------------------------------------------
export function fmtDate(iso) {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fr-FR', {
      day: '2-digit', month: '2-digit', year: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
  } catch { return iso; }
}

export function fmtPhone(numero) {
  // Affichage : groupe par 2 à partir de la fin (lecture humaine).
  const digits = String(numero || '').replace(/\D/g, '');
  if (digits.length < 8) return numero;
  return '+' + digits;
}

// -----------------------------------------------------------------------------
// Auth gate — affiche un écran de saisie token si absent ; bloque le rendu
// applicatif tant que le token n'est pas posé.
// -----------------------------------------------------------------------------
export function renderAuthGate(rootSel, onSuccess) {
  const root = $(rootSel);
  root.innerHTML = `
    <div class="auth-gate">
      <h1>relayz<span style="color:var(--accent)">.</span></h1>
      <p class="sub">Entre le token admin pour accéder au dashboard.</p>
      <div class="card">
        <label class="field">
          <span class="lbl">ADMIN_TOKEN</span>
          <input id="gate-token" type="password" autocomplete="off" autofocus>
        </label>
        <button id="gate-go">Se connecter</button>
        <p id="gate-err" class="error small" style="margin-top:12px;"></p>
      </div>
    </div>
  `;
  const submit = async () => {
    const v = $('#gate-token').value.trim();
    if (!v) return;
    setToken(v);
    try {
      // /api/health ne nécessite pas de token mais le test réel passe par
      // une route admin (sinon le token est juste mémorisé sans validation).
      await api('/tenants');
      onSuccess();
    } catch (err) {
      $('#gate-err').textContent = 'Token refusé.';
      clearToken();
    }
  };
  $('#gate-go').addEventListener('click', submit);
  $('#gate-token').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
}

// -----------------------------------------------------------------------------
// Indicateur de santé top-right (poll /api/health).
// -----------------------------------------------------------------------------
export function startHealthPing(selector, intervalMs = 15_000) {
  const node = $(selector);
  if (!node) return;
  const tick = async () => {
    try {
      const res = await fetch('/api/health');
      if (res.ok) { node.textContent = 'API OK'; node.className = 'health ok'; }
      else        { node.textContent = 'API ' + res.status; node.className = 'health err'; }
    } catch {
      node.textContent = 'API hors ligne';
      node.className = 'health err';
    }
  };
  tick();
  setInterval(tick, intervalMs);
}

// -----------------------------------------------------------------------------
// URL helpers
// -----------------------------------------------------------------------------
export function getQueryParam(name) {
  return new URL(window.location.href).searchParams.get(name);
}
