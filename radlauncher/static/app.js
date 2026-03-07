'use strict';

let APPS = {};
let STATUS = {};
let logPanelOpen = {};
let logCache = {};
let pollTimer = null;

// ─── Init ─────────────────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', async () => {
  APPS = await fetch('/api/apps').then(r => r.json());
  await refreshStatus();
  startPolling();
});

function startPolling() {
  pollTimer = setInterval(refreshStatus, 3000);
}

// ─── Status Refresh ───────────────────────────────────────────────────────────
async function refreshStatus() {
  try {
    STATUS = await fetch('/api/status').then(r => r.json());
  } catch {
    return;
  }
  renderGrid();
  renderSummary();
  updateGlobalCounts();

  // Refresh open log panels
  for (const id of Object.keys(logPanelOpen)) {
    if (logPanelOpen[id]) fetchLogs(id);
  }
}

// ─── Grid Render ──────────────────────────────────────────────────────────────
function renderGrid() {
  const grid = document.getElementById('appGrid');
  grid.innerHTML = Object.entries(APPS).map(([id, meta]) => buildCard(id, meta)).join('');
}

function buildCard(id, meta) {
  const s = STATUS[id] || {};
  const running = s.running;
  const managed = s.managed;
  const external = s.external;

  const statusDotClass = running ? (external ? 'dot-external' : 'dot-running') : 'dot-stopped';
  const statusTextClass = running ? (external ? 'external' : 'running') : 'stopped';
  const statusLabel = running
    ? (external ? 'Running (external process)' : 'Running')
    : 'Stopped';

  const startedAt = s.started_at ? new Date(s.started_at) : null;
  const uptime = startedAt ? formatUptime(startedAt) : '';

  const logsOpen = logPanelOpen[id] || false;

  return `
  <div class="app-card ${running ? 'running' : ''}" id="card-${id}">
    <div class="card-header-strip" style="background:${meta.color}"></div>
    <div class="card-body-inner">
      <div class="card-top">
        <div class="app-icon" style="background:${meta.color}22;color:${meta.color}">
          <i class="bi bi-${meta.icon}"></i>
        </div>
        <div class="app-meta">
          <div class="app-name">${meta.name}</div>
          <div class="app-desc">${meta.description}</div>
          <span class="cat-badge cat-${meta.category}">${meta.category}</span>
        </div>
      </div>

      <div class="status-row">
        <div class="status-dot ${statusDotClass}"></div>
        <div class="status-text ${statusTextClass}">${statusLabel}</div>
        <span class="port-tag">:${meta.port}</span>
        ${uptime ? `<span class="uptime-text">${uptime}</span>` : ''}
      </div>

      <div class="card-actions">
        ${!running
          ? `<button class="btn-start" onclick="startApp('${id}')" id="btn-start-${id}">
               <i class="bi bi-play-fill"></i> Start
             </button>`
          : `<button class="btn-stop" onclick="stopApp('${id}')" id="btn-stop-${id}">
               <i class="bi bi-stop-fill"></i> Stop
             </button>
             <a class="btn-open" href="http://localhost:${meta.port}" target="_blank">
               <i class="bi bi-box-arrow-up-right"></i> Open
             </a>`
        }
        ${meta.liveUrl ? `<a class="btn-live" href="${meta.liveUrl}" target="_blank">
          <i class="bi bi-globe"></i> Live
        </a>` : ''}
        <button class="btn-logs ${logsOpen ? 'active' : ''}" onclick="toggleLogs('${id}')">
          <i class="bi bi-terminal"></i> Logs
        </button>
      </div>
    </div>
    <div class="log-panel ${logsOpen ? 'open' : ''}" id="logs-${id}">
      <div class="log-toolbar">
        <span class="log-title"><i class="bi bi-terminal me-1"></i>OUTPUT — ${meta.name.toUpperCase()}</span>
        <button class="log-clear" onclick="clearLogs('${id}')">Clear</button>
      </div>
      <div class="log-output" id="log-output-${id}">${renderLogLines(logCache[id] || [])}</div>
    </div>
  </div>`;
}

function renderLogLines(lines) {
  if (!lines || !lines.length) return '<span style="color:#475569">No output yet — start the app to see logs.</span>';
  return lines.map(line => {
    const l = line.toLowerCase();
    let cls = '';
    if (l.includes('error') || l.includes('traceback') || l.includes('exception')) cls = 'log-line-error';
    else if (l.includes('warn')) cls = 'log-line-warn';
    else if (l.includes('started') || l.includes('running') || l.includes('uvicorn')) cls = 'log-line-ok';
    else if (l.includes('info') || l.startsWith('[')) cls = 'log-line-info';
    return `<span class="${cls}">${escHtml(line)}</span>`;
  }).join('\n');
}

function formatUptime(startedAt) {
  const secs = Math.floor((Date.now() - startedAt.getTime()) / 1000);
  if (secs < 60) return `${secs}s`;
  if (secs < 3600) return `${Math.floor(secs/60)}m ${secs%60}s`;
  return `${Math.floor(secs/3600)}h ${Math.floor((secs%3600)/60)}m`;
}

function escHtml(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ─── Summary Bar ──────────────────────────────────────────────────────────────
function renderSummary() {
  const categories = {};
  Object.entries(APPS).forEach(([id, meta]) => {
    const running = STATUS[id]?.running;
    if (!categories[meta.category]) categories[meta.category] = { total: 0, running: 0, color: meta.color };
    categories[meta.category].total++;
    if (running) categories[meta.category].running++;
  });

  document.getElementById('summaryBar').innerHTML = Object.entries(categories).map(([cat, data]) =>
    `<div class="summary-chip">
      <span style="width:8px;height:8px;border-radius:50%;background:${data.color};display:inline-block"></span>
      <strong>${cat}</strong>
      <span style="color:var(--muted)">${data.running}/${data.total} running</span>
    </div>`
  ).join('');
}

function updateGlobalCounts() {
  const total = Object.keys(STATUS).length;
  const running = Object.values(STATUS).filter(s => s.running).length;
  document.getElementById('runningCount').textContent = running;
  document.getElementById('stoppedCount').textContent = total - running;
}

// ─── Actions ──────────────────────────────────────────────────────────────────
async function startApp(id) {
  const btn = document.getElementById(`btn-start-${id}`);
  if (btn) { btn.disabled = true; btn.innerHTML = '<div class="spinner"></div> Starting...'; }

  const res = await fetch(`/api/start/${id}`, { method: 'POST' }).then(r => r.json());
  toast(res.message || (res.ok ? 'Started' : 'Error'), res.ok ? 'success' : 'error');

  // Short delay then refresh to pick up running state
  setTimeout(refreshStatus, 1500);
  // Also refresh logs after 2s
  setTimeout(() => { if (logPanelOpen[id]) fetchLogs(id); }, 2000);
}

async function stopApp(id) {
  const btn = document.getElementById(`btn-stop-${id}`);
  if (btn) { btn.disabled = true; btn.innerHTML = '<div class="spinner"></div> Stopping...'; }

  const res = await fetch(`/api/stop/${id}`, { method: 'POST' }).then(r => r.json());
  toast(res.message || (res.ok ? 'Stopped' : 'Error'), res.ok ? 'info' : 'error');
  setTimeout(refreshStatus, 800);
}

async function launchAll() {
  toast('Launching all apps...', 'info');
  await fetch('/api/start-all', { method: 'POST' });
  setTimeout(refreshStatus, 2000);
}

async function stopAll() {
  toast('Stopping all apps...', 'info');
  await fetch('/api/stop-all', { method: 'POST' });
  setTimeout(refreshStatus, 1000);
}

// ─── Logs ─────────────────────────────────────────────────────────────────────
function toggleLogs(id) {
  logPanelOpen[id] = !logPanelOpen[id];
  // Re-render just this card's log panel without full redraw
  const panel = document.getElementById(`logs-${id}`);
  const btn = document.querySelector(`#card-${id} .btn-logs`);
  if (panel) panel.classList.toggle('open', logPanelOpen[id]);
  if (btn) btn.classList.toggle('active', logPanelOpen[id]);
  if (logPanelOpen[id]) fetchLogs(id);
}

async function fetchLogs(id) {
  try {
    const data = await fetch(`/api/logs/${id}`).then(r => r.json());
    logCache[id] = data.logs || [];
    const el = document.getElementById(`log-output-${id}`);
    if (el) {
      el.innerHTML = renderLogLines(logCache[id]);
      el.scrollTop = el.scrollHeight;
    }
  } catch {}
}

function clearLogs(id) {
  logCache[id] = [];
  const el = document.getElementById(`log-output-${id}`);
  if (el) el.innerHTML = '<span style="color:#475569">Cleared.</span>';
}

// ─── Toast ─────────────────────────────────────────────────────────────────────
function toast(msg, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const icon = type === 'success' ? 'check-circle-fill' : type === 'error' ? 'exclamation-circle-fill' : 'info-circle-fill';
  const color = type === 'success' ? '#22c55e' : type === 'error' ? '#ef4444' : '#60a5fa';
  el.innerHTML = `<i class="bi bi-${icon}" style="color:${color};margin-right:8px"></i>${msg}`;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 300); }, 3000);
}
