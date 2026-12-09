(function(){
'use strict';
const { $, state, data, syncPanelAria, syncUrl, updateTitle } = window.NA;
const attrs = ['node', 'edge', 'step', 'actor', 'deploy', 'route', 'field'];
const selector = attrs.map(a => '[data-' + a + ']').join(',');
let mini = null;
let lastTransition = 0;
let wheelIntent = { key: null, n: 0 };
let pendingResize = null;
const pointers = new Map();
let moved = false;
let startPick = null;
let lastTap = { t: 0, key: '' };

function getPick(target) {
  const g = target?.closest?.(selector);
  const world = $('world');
  if (!g || !world.contains(g)) return null;
  const type = attrs.find(k => g.hasAttribute('data-' + k));
  return { type, key: g.dataset[type] };
}

function transform() {
  const world = $('world');
  const canvas = $('canvas');
  world.style.transform = `translate(${state.pos.x}px,${state.pos.y}px) scale(${state.pos.z})`;
  $('zoom-value').textContent = Math.round((state.pos.z / state.fitScale) * 100) + '%';
  if (mini) {
    const r = $('minimap').getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = Math.min(r.width / state.size.w, r.height / state.size.h);
    const ox = (r.width - state.size.w * s) / 2;
    const oy = (r.height - state.size.h * s) / 2;
    const l = Math.max(0, Math.min(state.size.w, -state.pos.x / state.pos.z));
    const t = Math.max(0, Math.min(state.size.h, -state.pos.y / state.pos.z));
    const rr = Math.max(l, Math.min(state.size.w, (canvas.clientWidth - state.pos.x) / state.pos.z));
    const bb = Math.max(t, Math.min(state.size.h, (canvas.clientHeight - state.pos.y) / state.pos.z));
    Object.assign(mini.style, {
      left: ox + l * s + 'px',
      top: oy + t * s + 'px',
      width: (rr - l) * s + 'px',
      height: (bb - t) * s + 'px'
    });
  }
}

function fit() {
  const canvas = $('canvas');
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  state.lastCanvasSize = { w, h };
  state.fitScale = Math.min(Math.max(80, w - 36) / state.size.w, Math.max(80, h - 76) / state.size.h, 1.45);
  state.pos.z = state.fitScale;
  state.pos.x = (w - state.size.w * state.pos.z) / 2;
  state.pos.y = (h - state.size.h * state.pos.z) / 2;
  transform();
}

function zoom(factor, cx, cy) {
  const canvas = $('canvas');
  const x = cx ?? canvas.clientWidth / 2;
  const y = cy ?? canvas.clientHeight / 2;
  const z = Math.min(state.fitScale * 8, Math.max(state.fitScale * 0.35, state.pos.z * factor));
  const r = z / state.pos.z;
  state.pos.x = x - (x - state.pos.x) * r;
  state.pos.y = y - (y - state.pos.y) * r;
  state.pos.z = z;
  transform();
}

function renderDiagram() {
  const world = $('world');
  const v = state.view;
  world.innerHTML = v.svg;
  const svg = world.querySelector('svg');
  const vb = svg.viewBox.baseVal;
  state.size = { w: vb.width || 960, h: vb.height || 540 };
  svg.setAttribute('width', state.size.w);
  svg.setAttribute('height', state.size.h);

  const copy = svg.cloneNode(true);
  copy.removeAttribute('width');
  copy.removeAttribute('height');
  copy.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
  copy.querySelectorAll('.hit').forEach(n => n.remove());
  copy.querySelectorAll('[tabindex]').forEach(n => n.removeAttribute('tabindex'));
  $('minimap').innerHTML = '';
  $('minimap').append(copy);
  mini = document.createElement('div');
  mini.className = 'window';
  $('minimap').append(mini);
  fit();

  const legend = $('legend');
  if (legend) {
    legend.textContent = v.typ === 'graph'
      ? '실선: 데이터·통신  점선: 조회·논리  선 선택: 상세 해설'
      : v.typ === 'sequence'
        ? '번호 순서: 프로토콜 시간축 흐름 (하단 재생기로 단계 탐색)'
        : v.typ === 'packet'
          ? '바깥 헤더(L2) → 안쪽 페이로드(L7) · 각 필드 클릭'
          : '구간 헤더·장비·연결 화살표를 선택해 주소 변환 확인';
  }
}

function applySelection() {
  const world = $('world');
  const d = state.selected;
  const v = state.view;
  const activeNodes = new Set();
  if (d?.type === 'node' && v.typ === 'graph') {
    activeNodes.add(d.key);
    (v.edges || []).forEach(([a, b]) => {
      if (a === d.key || b === d.key) { activeNodes.add(a); activeNodes.add(b); }
    });
  } else if (d?.type === 'edge' && v.typ === 'graph') {
    (v.edges[+d.key] || []).slice(0, 2).forEach(k => activeNodes.add(k));
  }
  for (const g of world.querySelectorAll(selector)) {
    const type = attrs.find(k => g.hasAttribute('data-' + k));
    const key = g.dataset[type];
    const same = d?.type === type && d?.key === key;
    let dim = false;
    if (d && v.typ === 'graph') {
      if (type === 'node') dim = !activeNodes.has(key);
      if (type === 'edge') {
        const [a, b] = v.edges[+key];
        dim = d.type === 'node' ? a !== d.key && b !== d.key : d.type === 'edge' && !same;
      }
    }
    if (v.typ === 'sequence' && type === 'step' && d?.type === 'step') dim = +key !== state.step;
    g.classList.toggle('selected', same || (v.typ === 'sequence' && type === 'step' && d?.type === 'step' && +key === state.step));
    g.classList.toggle('dim', dim);
  }
}

function renderStateStrip() {
  const strip = $('state-strip');
  const v = state.view;
  strip.hidden = v.typ !== 'sequence';
  if (v.typ !== 'sequence') return;
  const row = v.stateRows?.[state.step];
  const rel = data.relationships[v.id]?.[state.step];
  strip.innerHTML = '<b>현재 단계 상태</b> <span>' + window.NA.esc(row || rel?.labelKo || '') + '</span>';
}

function stop() {
  if (state.playing) clearInterval(state.playing);
  state.playing = null;
  const btn = $('play');
  if (btn) btn.textContent = '▶ 재생';
}

function setStep(n, show = true, opts = {}) {
  const v = state.view;
  if (v.typ !== 'sequence') return;
  state.step = Math.max(0, Math.min(v.steps.length - 1, n));
  const [a, b, l] = v.steps[state.step];
  const rel = data.relationships[v.id]?.[state.step];
  $('player').hidden = false;
  $('step-label').textContent = `${state.step + 1} / ${v.steps.length}`;
  $('scrub').max = String(v.steps.length - 1);
  $('scrub').value = String(state.step);
  $('prevstep').disabled = state.step === 0;
  $('nextstep').disabled = state.step === v.steps.length - 1;
  $('step-desc').textContent = `${v.participants[a]} → ${v.participants[b]} · ${rel?.labelKo || l}`;
  state.selected = { type: 'step', key: String(state.step) };
  if (state.cursor >= 0 && state.hist[state.cursor]?.id === v.id) state.hist[state.cursor].step = state.step;
  applySelection();
  renderStateStrip();
  if (show) {
    window.NA.renderDetail();
    $('detail-content').scrollTop = 0;
    $('atlas-view').classList.remove('hide-detail', 'maximized');
    if (innerWidth <= 720) $('atlas-view').classList.add('hide-side');
    syncPanelAria();
  }
  if (!opts.deferHash) syncUrl(false);
}

function play() {
  const v = state.view;
  if (v.typ !== 'sequence') return;
  if (state.playing) { stop(); return; }
  if (state.step === v.steps.length - 1) setStep(0);
  $('play').textContent = 'Ⅱ 일시정지';
  state.playing = setInterval(() => {
    if (state.step >= v.steps.length - 1) { stop(); return; }
    setStep(state.step + 1);
  }, 3600 / Number($('speed').value));
}

function drill(d) {
  const id = d?.type === 'node' ? data.nav[d.key] : null;
  if (id && id !== state.view.id && window.NA.viewsById[id]) {
    lastTransition = Date.now();
    window.NA.go(id, { drill: true });
    return true;
  }
  return false;
}

function select(d, show = true, opts = {}) {
  state.selected = d;
  applySelection();
  window.NA.renderDetail();
  $('detail-content').scrollTop = 0;
  if (show) {
    $('atlas-view').classList.remove('hide-detail', 'maximized');
    if (innerWidth <= 720) $('atlas-view').classList.add('hide-side');
  }
  syncPanelAria();
  if (state.cursor >= 0 && state.hist[state.cursor]?.id === state.view.id) {
    state.hist[state.cursor].selected = d ? { ...d } : null;
  }
  if (!opts.fromPopstate) syncUrl(Boolean(show && d && !opts.replace));
  else updateTitle();
}

function initCanvasEvents() {
  const canvas = $('canvas');
  const world = $('world');
  const dist = () => {
    const p = [...pointers.values()];
    return Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
  };

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const d = getPick(e.target);
    const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.045 : 0.0025));
    const k = d?.type === 'node' && data.nav[d.key] && data.nav[d.key] !== state.view.id ? d.key : null;
    if (e.deltaY < 0 && k) {
      if (wheelIntent.key === k) wheelIntent.n++;
      else wheelIntent = { key: k, n: 1 };
    } else {
      wheelIntent = { key: null, n: 0 };
    }
    if ($('semantic').checked && Date.now() - lastTransition > 700) {
      if (e.deltaY < 0 && k && state.pos.z / state.fitScale > 1.65 && wheelIntent.n >= 2) {
        wheelIntent = { key: null, n: 0 };
        if (drill(d)) return;
      }
      if (e.deltaY > 0 && state.pos.z / state.fitScale < 0.5 && (state.trail.length || data.parentMap[state.view.id])) {
        lastTransition = Date.now();
        window.NA.goParent();
        return;
      }
    }
    zoom(f, e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });

  canvas.addEventListener('pointerdown', e => {
    if (e.target.closest('#zoom-controls,#minimap')) return;
    const r = canvas.getBoundingClientRect();
    pointers.set(e.pointerId, { x: e.clientX - r.left, y: e.clientY - r.top });
    if (pointers.size === 1) { moved = false; startPick = getPick(e.target); }
    else moved = true;
    canvas.setPointerCapture(e.pointerId);
  });

  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    const r = canvas.getBoundingClientRect();
    const old = pointers.get(e.pointerId);
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    const before = pointers.size === 2 ? dist() : 0;
    pointers.set(e.pointerId, p);
    if (pointers.size === 2) {
      const a = [...pointers.values()];
      const f = dist() / Math.max(1, before);
      const cx = (a[0].x + a[1].x) / 2;
      const cy = (a[0].y + a[1].y) / 2;
      zoom(f, cx, cy);
      moved = true;
      return;
    }
    const dx = p.x - old.x;
    const dy = p.y - old.y;
    if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
    if (moved) {
      state.pos.x += dx;
      state.pos.y += dy;
      canvas.classList.add('dragging');
      transform();
    }
  });

  function pointerEnd(e) {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size) return;
    canvas.classList.remove('dragging');
    if (!moved && e.type === 'pointerup') {
      if (startPick) {
        const d = startPick;
        const k = d.type + ':' + d.key;
        const now = Date.now();
        if (now - lastTap.t < 360 && lastTap.key === k && drill(d)) {
          lastTap = { t: 0, key: '' };
          return;
        }
        lastTap = { t: now, key: k };
        if (d.type === 'step') setStep(+d.key);
        else select(d);
      } else {
        select(null, false);
      }
    }
  }
  canvas.addEventListener('pointerup', pointerEnd);
  canvas.addEventListener('pointercancel', pointerEnd);

  world.addEventListener('keydown', e => {
    const d = getPick(e.target);
    if (!d) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey && drill(d)) return;
      d.type === 'step' ? setStep(+d.key) : select(d);
    } else if (e.key === ' ') {
      e.preventDefault();
    }
  });
  world.addEventListener('keyup', e => {
    const d = getPick(e.target);
    if (d && e.key === ' ') {
      e.preventDefault();
      if (e.shiftKey && drill(d)) return;
      d.type === 'step' ? setStep(+d.key) : select(d);
    }
  });

  $('minimap').addEventListener('click', e => {
    const r = $('minimap').getBoundingClientRect();
    const s = Math.min(r.width / state.size.w, r.height / state.size.h);
    const x = (e.clientX - r.left - (r.width - state.size.w * s) / 2) / s;
    const y = (e.clientY - r.top - (r.height - state.size.h * s) / 2) / s;
    state.pos.x = canvas.clientWidth / 2 - x * state.pos.z;
    state.pos.y = canvas.clientHeight / 2 - y * state.pos.z;
    transform();
  });

  new ResizeObserver(() => {
    clearTimeout(pendingResize);
    pendingResize = setTimeout(() => {
      if (state.mode !== 'atlas') return;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      if (!state.lastCanvasSize) { fit(); return; }
      if (w === state.lastCanvasSize.w && h === state.lastCanvasSize.h) return;
      state.pos.x += (w - state.lastCanvasSize.w) / 2;
      state.pos.y += (h - state.lastCanvasSize.h) / 2;
      state.lastCanvasSize = { w, h };
      state.fitScale = Math.min(Math.max(80, w - 36) / state.size.w, Math.max(80, h - 76) / state.size.h, 1.45);
      transform();
    }, 60);
  }).observe(canvas);
}

Object.assign(window.NA, {
  renderDiagram,
  applySelection,
  renderStateStrip,
  fit,
  zoom,
  transform,
  stop,
  setStep,
  play,
  drill,
  select,
  initCanvasEvents
});
})();
