(function(){
'use strict';
const raw = JSON.parse(document.getElementById('atlas-data').textContent);
const viewsById = Object.fromEntries(raw.views.map(v => [v.id, v]));
const labsByView = Object.fromEntries(raw.labs.map(l => [l.view, l]));
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readStore = (k, d) => { try { return JSON.parse(localStorage.getItem('net-atlas-' + k)) ?? d; } catch { return d; } };
const saveStore = (k, v) => { try { localStorage.setItem('net-atlas-' + k, JSON.stringify(v)); } catch {} };

const state = {
  mode: 'atlas', // 'atlas' | 'sim'
  view: viewsById[raw.order[0]],
  selected: null, // { type, key } | null
  step: 0,
  trail: [],
  drillStack: [],
  hist: [],
  cursor: -1,
  navIndex: 0,
  navMax: 0,
  pos: { x: 0, y: 0, z: 1 },
  size: { w: 1, h: 1 },
  fitScale: 1,
  lastCanvasSize: null,
  playing: null,
  navFilter: 'all',
  read: new Set(readStore('read', [])),
  marks: new Set(readStore('marks', [])),
  completedLabs: new Set(readStore('labs', [])),
  dark: readStore('dark', false),
  lastModalTrigger: null,
  simState: {
    topologyId: raw.topologies.defaultTopology || 'web-standard',
    faultId: 'normal',
    consoleTab: 'browser',
    hop: 0
  }
};

function setStatus(msg) {
  const el = $('status');
  if (el) el.textContent = msg;
}

function syncPanelAria() {
  const shell = $('atlas-view');
  if (!shell) return;
  const mob = innerWidth <= 720;
  const max = shell.classList.contains('maximized');
  const sideOpen = !max && !shell.classList.contains('hide-side');
  const detOpen = !max && !shell.classList.contains('hide-detail');
  const inAtlas = state.mode === 'atlas';
  const menuBtn = $('menu');
  if (menuBtn) {
    menuBtn.hidden = !inAtlas;
    menuBtn.setAttribute('aria-expanded', String(inAtlas && sideOpen));
  }
  $('detail-toggle')?.setAttribute('aria-expanded', String(detOpen));
  $('maximize')?.setAttribute('aria-pressed', String(max));
  const scrim = $('mobile-scrim');
  if (scrim) scrim.hidden = !(inAtlas && mob && sideOpen);
}

window.NA = {
  data: raw,
  viewsById,
  labsByView,
  state,
  $,
  esc,
  readStore,
  saveStore,
  setStatus,
  syncPanelAria,
  initialHash: location.hash
};
})();
