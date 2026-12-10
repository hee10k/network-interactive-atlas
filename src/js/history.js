(function(){
'use strict';
const { $, state, viewsById, data } = window.NA;

function buildHash() {
  if (state.mode === 'sim') {
    const s = state.simState;
    const params = new URLSearchParams();
    if (s.faultId && s.faultId !== 'normal') params.set('fault', s.faultId);
    if (s.consoleTab && s.consoleTab !== 'browser') params.set('tab', s.consoleTab);
    if (Number.isInteger(s.hop) && s.hop > 0) params.set('hop', String(s.hop));
    const qs = params.toString();
    return '#sim/' + encodeURIComponent(s.topologyId) + (qs ? '?' + qs : '');
  }
  const v = state.view;
  const d = state.selected;
  return '#atlas/' + v.id + (d ? '/' + d.type + '/' + encodeURIComponent(d.key) : '');
}

function parseHash(hash = location.hash) {
  const clean = (hash || '').replace(/^#/, '');
  if (!clean) return null;
  if (clean.startsWith('sim/') || clean === 'sim') {
    const [pathPart, qs] = clean.split('?');
    const topoId = decodeURIComponent(pathPart.split('/')[1] || data.topologies.defaultTopology);
    const params = new URLSearchParams(qs || '');
    return {
      mode: 'sim',
      topologyId: topoId || data.topologies.defaultTopology,
      faultId: params.get('fault') || 'normal',
      consoleTab: params.get('tab') === 'rest' ? 'rest' : 'browser',
      hop: Math.max(0, parseInt(params.get('hop') || '0', 10) || 0)
    };
  }
  const rest = clean.startsWith('atlas/') ? clean.slice(6) : clean;
  const [id, type, key] = rest.split('/');
  if (!viewsById[id]) return null;
  let d = null;
  if (type && key !== undefined) {
    try {
      d = { type, key: decodeURIComponent(key) };
    } catch {}
  }
  return { mode: 'atlas', id, selected: d };
}

function updateTitle() {
  if (state.mode === 'sim') {
    const topo = data.topologies.topologies.find(t => t.id === state.simState.topologyId);
    const fault = data.topologies.faultPresets.find(f => f.id === state.simState.faultId);
    const extra = fault && fault.id !== 'normal' ? ' · ' + fault.name : '';
    document.title = '라이브 패킷 시뮬레이터 (' + (topo?.shortName || state.simState.topologyId) + extra + ') · Network Atlas';
    return;
  }
  const v = state.view;
  let sel = '';
  if (state.selected?.type === 'node') sel = ' · ' + (data.elements[state.selected.key]?.name || state.selected.key);
  else if (state.selected?.type === 'step') sel = ' · ' + (state.step + 1) + '단계';
  document.title = v.title + sel + ' (' + v.id + ') · Network Atlas';
}

function snapshot() {
  return {
    na: true,
    mode: state.mode,
    id: state.view.id,
    selected: state.selected ? { ...state.selected } : null,
    step: state.step,
    trail: [...state.trail],
    histIndex: state.cursor,
    navIndex: state.navIndex,
    simState: { ...state.simState }
  };
}

function syncHistoryButtons() {
  const b = $('back');
  const f = $('forward');
  if (b) b.disabled = !(state.navIndex > 0 || state.cursor > 0);
  if (f) f.disabled = !(state.navIndex < state.navMax || state.cursor < state.hist.length - 1);
}

function syncUrl(push = false) {
  updateTitle();
  const hash = buildHash();
  try {
    if (push && hash !== location.hash) {
      state.navIndex += 1;
      state.navMax = state.navIndex;
      history.pushState(snapshot(), '', hash);
    } else {
      history.replaceState(snapshot(), '', hash);
    }
  } catch {}
  syncHistoryButtons();
}

function restoreFromBrowser(st) {
  if (st?.na) {
    if (Number.isInteger(st.navIndex)) {
      state.navIndex = st.navIndex;
      if (state.navIndex > state.navMax) state.navMax = state.navIndex;
    }
    if (st.mode === 'sim') {
      window.NA.setMode('sim', { fromPopstate: true, simState: st.simState });
      syncHistoryButtons();
      return;
    }
    if (Number.isInteger(st.histIndex) && state.hist[st.histIndex]?.id === st.id) {
      state.cursor = st.histIndex;
    }
    if (state.mode !== 'atlas') {
      window.NA.setMode('atlas', { fromPopstate: true, silent: true });
    }
    if (st.id === state.view.id) {
      if (state.view.typ === 'sequence') {
        window.NA.setStep(st.step || 0, false, { deferHash: true });
        if (!st.selected) { state.selected = null; window.NA.applySelection(); window.NA.renderDetail(); }
      } else {
        window.NA.select(st.selected || null, Boolean(st.selected), { fromPopstate: true });
        if (!st.selected && innerWidth <= 720) {
          $('atlas-view').classList.add('hide-detail');
          window.NA.syncPanelAria();
        }
      }
      updateTitle();
      window.NA.renderHeader();
      syncHistoryButtons();
      return;
    }
    const savedPos = state.hist[state.cursor]?.id === st.id ? state.hist[state.cursor].pos : undefined;
    window.NA.go(st.id, {
      history: true,
      fromPopstate: true,
      selected: st.selected || null,
      step: st.step || 0,
      trail: st.trail || [],
      pos: savedPos
    });
    syncHistoryButtons();
    return;
  }

  const parsed = parseHash(location.hash);
  if (!parsed) return;
  if (parsed.mode === 'sim') {
    window.NA.setMode('sim', { fromPopstate: true, simState: parsed });
  } else {
    if (state.mode !== 'atlas') window.NA.setMode('atlas', { fromPopstate: true, silent: true });
    window.NA.go(parsed.id, { history: true, fromPopstate: true, selected: parsed.selected });
  }
  syncHistoryButtons();
}

window.addEventListener('popstate', e => restoreFromBrowser(e.state));
window.addEventListener('hashchange', () => {
  if (location.hash && location.hash !== buildHash()) restoreFromBrowser(history.state);
});

Object.assign(window.NA, {
  buildHash,
  parseHash,
  updateTitle,
  syncUrl,
  syncHistoryButtons
});
})();
