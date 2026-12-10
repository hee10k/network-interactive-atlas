(function(){
'use strict';
const { $, esc, state, data, viewsById, labsByView, saveStore, setStatus, syncPanelAria, syncUrl, parseHash, updateTitle } = window.NA;

function modal(title, html) {
  const dlg = $('modal');
  if (!dlg.open && document.activeElement instanceof HTMLElement && !dlg.contains(document.activeElement)) {
    state.lastModalTrigger = document.activeElement;
  }
  $('modal-title').textContent = title;
  $('modal-body').innerHTML = html;
  if (!dlg.open) dlg.showModal();
}

function renderNav() {
  const ids = state.navFilter === 'lab'
    ? data.order.filter(id => Boolean(labsByView[id]))
    : data.order;
  const groups = {};
  for (const id of ids) {
    const v = viewsById[id];
    (groups[v.part] ??= []).push(v);
  }
  $('nav').innerHTML = Object.entries(groups).map(([part, vs]) => {
    const doneInPart = vs.filter(v => state.read.has(v.id)).length;
    return `<details open><summary>${esc(part)} · ${doneInPart}/${vs.length}</summary>` +
      vs.map(v =>
        `<button type="button" class="navitem ${v.id === state.view.id ? 'active' : ''}" data-go="${v.id}" ${v.id === state.view.id ? 'aria-current="page"' : ''}>` +
        `<span class="id">${v.id}</span><span>${esc(v.title)}</span>` +
        (labsByView[v.id] ? `<span class="lab-tag">${state.completedLabs.has(v.id) ? '실습✓' : '실습'}</span>` : '') +
        (state.read.has(v.id) ? '<span class="done" title="도식 읽음" aria-label="읽음">✓</span>' : '') +
        '</button>'
      ).join('') +
      '</details>';
  }).join('');
  const labTotal = data.labs.length;
  const labDone = data.labs.filter(l => state.completedLabs.has(l.view)).length;
  $('progress').textContent = `${data.order.filter(id => state.read.has(id)).length}/${data.order.length} · 실습 ${labDone}/${labTotal}`;
  $('readmark').textContent = state.read.has(state.view.id) ? '✓ 학습 완료됨' : '✓ 학습 완료';
  $('readmark').setAttribute('aria-pressed', String(state.read.has(state.view.id)));
  $('star').textContent = state.marks.has(state.view.id) ? '★' : '☆';
  $('star').setAttribute('aria-pressed', String(state.marks.has(state.view.id)));
  $('star').setAttribute('aria-label', state.marks.has(state.view.id) ? '북마크 해제' : '현재 도식 북마크');
}

function ancestors(id) {
  const a = [];
  let cur = id;
  while (data.parentMap[cur] && !a.includes(data.parentMap[cur])) {
    cur = data.parentMap[cur];
    a.unshift(cur);
  }
  return a;
}

function renderHeader() {
  const v = state.view;
  const seqIdx = data.order.indexOf(v.id);
  $('title').textContent = v.title;
  $('scope').textContent = `${seqIdx + 1} / ${data.order.length} · ${v.scope} · ${v.id}`;
  const c = state.trail.length ? state.trail : ancestors(v.id);
  $('crumb').innerHTML = c.filter(id => id !== v.id).map(id => `<button type="button" data-go="${id}">${esc(viewsById[id].title)}</button> › `).join('') + `<strong>${esc(v.title)}</strong>`;
  $('parent').disabled = !(state.trail.length || data.parentMap[v.id]);
  const typeLabel = { graph: '구조·관계 도식', sequence: '시간축 동작 흐름', topology: '물리·논리 구간 배치', packet: '패킷 헤더·캡슐화' }[v.typ] || v.typ;
  $('view-type-badge').textContent = typeLabel;
  const simBtn = $('open-in-sim');
  if (simBtn) {
    simBtn.hidden = !v.simPreset;
    if (v.simPreset) simBtn.dataset.openSim = v.simPreset;
  }
  $('stats').textContent = v.typ === 'graph'
    ? `${v.nodes.length} 요소 · ${v.edges.length} 관계`
    : v.typ === 'sequence'
      ? `${v.participants.length} 참여자 · ${v.steps.length} 단계`
      : v.typ === 'packet'
        ? `${v.layers.length} 계층 · ${v.layers.reduce((n, l) => n + l.fields.length, 0)} 필드`
        : `${v.layout.length} 네트워크 구간`;
  window.NA.syncHistoryButtons();
}

function record() {
  if (state.cursor >= 0) {
    state.hist[state.cursor] = {
      id: state.view.id,
      trail: [...state.trail],
      pos: { ...state.pos },
      selected: state.selected ? { ...state.selected } : null,
      step: state.step
    };
  }
}

function go(id, opts = {}) {
  if (!viewsById[id]) return;
  if (state.mode !== 'atlas' && !opts.silentMode) {
    setMode('atlas', { silent: true, fromPopstate: opts.fromPopstate });
  }
  if (opts.drill) {
    state.drillStack.push({ id: state.view.id, trail: [...state.trail], pos: { ...state.pos }, selected: state.selected, step: state.step });
  } else if (!opts.history && !opts.parentRestore) {
    state.drillStack = [];
  }
  if (!opts.history && !(state.hist[state.cursor]?.id === id && !opts.selected && !state.selected && !opts.drill)) {
    record();
    state.hist = state.hist.slice(0, state.cursor + 1);
    state.hist.push({ id });
    state.cursor = state.hist.length - 1;
  }
  window.NA.stop();
  const prevId = state.view.id;
  state.view = viewsById[id];
  state.trail = opts.trail ?? (opts.drill ? [...state.trail, prevId] : []);
  state.selected = opts.selected || null;
  state.step = 0;

  renderHeader();
  renderNav();
  window.NA.renderDiagram();
  if (opts.pos) { state.pos = { ...opts.pos }; window.NA.transform(); }
  if (state.view.typ === 'sequence') {
    window.NA.setStep(opts.step || 0, false, { deferHash: true });
    if (!opts.selected && !(opts.step > 0)) {
      state.selected = null;
      window.NA.applySelection();
    }
  } else {
    $('player').hidden = true;
    $('state-strip').hidden = true;
  }
  window.NA.applySelection();
  window.NA.renderDetail();
  $('detail-content').scrollTop = 0;
  if (innerWidth <= 720) $('atlas-view').classList.add('hide-side');
  syncPanelAria();
  if (!opts.fromPopstate) syncUrl(!opts.history && !opts.replace);
  else updateTitle();
  setStatus('');
}

function back(delta) {
  if (state.cursor + delta < 0 || state.cursor + delta >= state.hist.length) return;
  record();
  state.cursor += delta;
  const h = state.hist[state.cursor];
  go(h.id, { history: true, trail: h.trail || [], pos: h.pos, selected: h.selected, step: h.step });
}

function goParent() {
  const p = state.drillStack.pop();
  if (p && p.id === state.trail.at(-1)) {
    go(p.id, { ...p, parentRestore: true });
    return;
  }
  if (state.trail.length) {
    const old = state.trail.slice();
    const id = old.pop();
    go(id, { trail: old });
  } else if (data.parentMap[state.view.id]) {
    go(data.parentMap[state.view.id]);
  }
}

function setMode(targetMode, opts = {}) {
  const m = targetMode === 'sim' ? 'sim' : 'atlas';
  const changed = state.mode !== m;
  state.mode = m;
  $('atlas-view').hidden = m !== 'atlas';
  $('sim-view').hidden = m !== 'sim';
  $('mode-atlas').classList.toggle('active', m === 'atlas');
  $('mode-sim').classList.toggle('active', m === 'sim');
  $('mode-atlas').setAttribute('aria-selected', String(m === 'atlas'));
  $('mode-sim').setAttribute('aria-selected', String(m === 'sim'));
  syncPanelAria();

  if (m === 'sim') {
    window.NA.stop();
    if (opts.simState) Object.assign(state.simState, opts.simState);
    if (opts.preset) {
      const faultMatch = data.topologies.faultPresets.find(f => f.id === opts.preset);
      const topoMatch = data.topologies.topologies.find(t => t.id === opts.preset);
      if (faultMatch) {
        state.simState.faultId = faultMatch.id;
        if (faultMatch.topology) state.simState.topologyId = faultMatch.topology;
      } else if (topoMatch) {
        state.simState.topologyId = topoMatch.id;
        state.simState.faultId = 'normal';
      }
    }
    window.NA.simUI?.activate(opts);
  } else if (!opts.silent) {
    requestAnimationFrame(() => window.NA.fit());
  }

  if (!opts.silent) {
    if (!opts.fromPopstate) syncUrl(Boolean(changed || opts.preset) && !opts.replace);
    else updateTitle();
  }
}

function openDiagGuide() {
  const tablesHtml = data.diagnostics.tables.map(t =>
    `<h3>${esc(t.title)}</h3><div class="table-wrapper" tabindex="0" role="region" aria-label="${esc(t.title)}"><table class="diag-table"><thead><tr>` +
    t.cols.map(c => `<th scope="col">${esc(c)}</th>`).join('') +
    '</tr></thead><tbody>' +
    t.rows.map(r => '<tr>' + r.map(c => `<td>${esc(c)}</td>`).join('') + '</tr>').join('') +
    '</tbody></table></div>'
  ).join('');
  const drills = data.diagnostics.mixedDrills.map((m, i) =>
    `<div class="quiz-box" data-mixed-idx="${i}"><p>실전 판단 ${i + 1} · ${esc(m.q)}</p><div class="quiz-choices">` +
    m.c.map((opt, j) => `<button type="button" data-mixed-quiz="${i}:${j}">${esc(opt)}</button>`).join('') +
    '</div><div class="quiz-why" hidden></div></div>'
  ).join('');
  modal(
    '네트워크 트러블슈팅 진단 표 & CLI 치트시트',
    '<p class="source-note">명령 비교, 증상별 원인 표, 실전 판단 퀴즈, 즉시 복사 가능한 진단 치트시트를 모았습니다.</p>' +
    tablesHtml +
    '<h3>혼합 트러블슈팅 실전 판단</h3>' + drills +
    '<h3>실무 진단 CLI 치트시트</h3>' + window.NA.codeBlock(data.diagnostics.cheatsheet)
  );
}

function openTermModal(key) {
  const found = data.glossary.terms.find(([k]) => k === key);
  if (!found) return;
  const [k, d] = found;
  modal('네트워크 핵심 용어 · ' + k, `<p>${esc(d)}</p>`);
}

function openSearch() {
  modal(
    '통합 검색',
    '<label for="query" class="visually-hidden">도식, 구성요소, 용어, 장애 시나리오 검색</label>' +
    '<input type="search" id="query" placeholder="예: NAT, DNS, TLS, 방화벽, CORS, TTL" autocomplete="off">' +
    '<p id="search-count" class="visually-hidden" role="status" aria-live="polite"></p>' +
    '<div id="results"></div>'
  );
  const q = $('query');
  const renderResults = val => {
    let s = val.toLowerCase().trim();
    if (!s) {
      $('results').innerHTML =
        '<h3>추천 시작점</h3>' +
        '<button type="button" class="result" data-open-sim="web-standard"><b>라이브 패킷 시뮬레이터 바로 열기</b><small>브라우저·REST 요청을 직접 보내 L2~L7 바이트와 Hex 덤프 확인</small></button>' +
        '<button type="button" class="result" data-open-sim="cors-block"><b>장애 실습: CORS 정책 차단 시뮬레이션</b><small>브라우저 교차 출처 차단과 해결 헤더 비교</small></button>' +
        data.order.slice(0, 6).map(id => `<button type="button" class="result" data-go="${id}"><b>${id} · ${esc(viewsById[id].title)}</b><small>${esc(viewsById[id].summary)}</small></button>`).join('');
      $('search-count').textContent = '추천 항목 표시됨';
      return;
    }
    s = (data.glossary.aliases[s] || s).toLowerCase();
    const out = [];
    for (const f of data.topologies.faultPresets) {
      if ((f.name + ' ' + f.summary).toLowerCase().includes(s)) {
        out.push({ score: 88, html: `<button type="button" class="result" data-open-sim="${esc(f.id)}"><b>시뮬레이터 · ${esc(f.name)}</b><small>${esc(f.summary)}</small></button>` });
      }
    }
    for (const [k, d] of data.glossary.terms) {
      const kl = k.toLowerCase();
      const score = kl === s ? 95 : kl.includes(s) ? 70 : d.toLowerCase().includes(s) ? 25 : 0;
      if (score) out.push({ score, html: `<button type="button" class="result" data-term-modal="${esc(k)}"><b>용어 · ${esc(k)}</b><small>${esc(d)}</small></button>` });
    }
    for (const [k, el] of Object.entries(data.elements)) {
      const score = el.name.toLowerCase().includes(s) ? 80 : (el.summary + ' ' + el.explanation).toLowerCase().includes(s) ? 30 : 0;
      if (score) {
        const vid = data.views.find(v => (v.nodes || []).includes(k))?.id;
        if (vid) out.push({ score, html: `<button type="button" class="result" data-find="${vid}|${esc(k)}"><b>${esc(el.name)}</b><small>${esc(el.summary)} · ${vid}</small></button>` });
      }
    }
    for (const v of data.views) {
      const score = v.id.toLowerCase() === s ? 100 : (v.title + ' ' + v.summary).toLowerCase().includes(s) ? 65 : v.chapter.toLowerCase().includes(s) ? 15 : 0;
      if (score) out.push({ score, html: `<button type="button" class="result" data-go="${v.id}"><b>${v.id} · ${esc(v.title)}</b><small>${esc(v.summary)}</small></button>` });
    }
    out.sort((a, b) => b.score - a.score);
    const shown = out.slice(0, 50);
    $('results').innerHTML = shown.map(x => x.html).join('') || '<p>일치하는 항목이 없습니다.</p>';
    $('search-count').textContent = shown.length ? `검색 결과 ${shown.length}건` : '일치하는 검색 결과가 없습니다.';
  };
  q.addEventListener('input', () => renderResults(q.value));
  renderResults('');
  q.focus();
}

function init() {
  window.NA.initCanvasEvents();

  // Modal accessibility: restore trigger focus & Safari closedby fallback
  const dlg = $('modal');
  dlg.addEventListener('close', () => {
    if (state.lastModalTrigger && document.contains(state.lastModalTrigger) && (document.activeElement === document.body || !document.activeElement || dlg.contains(document.activeElement))) {
      state.lastModalTrigger.focus();
    }
    state.lastModalTrigger = null;
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });
  }
  $('modal-close').onclick = () => dlg.close();

  // Header & mode controls
  $('mode-atlas').onclick = () => setMode('atlas');
  $('mode-sim').onclick = () => setMode('sim');
  $('diag-open').onclick = openDiagGuide;
  $('search-open').onclick = openSearch;
  $('theme').onclick = () => {
    state.dark = !state.dark;
    document.body.classList.toggle('dark', state.dark);
    $('theme').setAttribute('aria-pressed', String(state.dark));
    saveStore('dark', state.dark);
    window.NA.simUI?.refreshTheme?.();
  };
  $('help').onclick = () => modal(
    'Network Atlas 사용법',
    '<p><b>아틀라스 지도 모드</b>: 휠·핀치 확대, 드래그 이동, 항목·연결선·패킷 필드 클릭으로 해설을 봅니다. 키보드 <code>[</code> / <code>]</code>로 이전·다음 도식을 넘기고, <code>/</code>로 검색합니다.</p>' +
    '<p><b>라이브 패킷 시뮬레이터 모드</b>: 브라우저 주소창 또는 REST API 클라이언트에서 요청을 보내면 ARP→DNS→TCP→TLS→HTTP→DB→FIN 전 과정이 홉별 Diff와 실제 Hex/ASCII 바이트 덤프로 시각화됩니다. 키보드 <code>←</code> / <code>→</code>(이전·다음 홉), <code>Space</code>(자동 재생), <code>Esc</code>(우측 장비 패널 닫기)와 <code>⬇ .pcap 저장</code>(Wireshark 열기)을 지원합니다.</p>'
  );

  // Panel & toolbar buttons
  const shell = $('atlas-view');
  $('menu').onclick = () => { shell.classList.remove('maximized'); shell.classList.toggle('hide-side'); if (innerWidth <= 720) shell.classList.add('hide-detail'); syncPanelAria(); };
  $('detail-toggle').onclick = () => { shell.classList.remove('maximized'); shell.classList.toggle('hide-detail'); if (innerWidth <= 720) shell.classList.add('hide-side'); syncPanelAria(); };
  $('close-detail').onclick = () => { shell.classList.add('hide-detail'); syncPanelAria(); $('detail-toggle')?.focus(); };
  $('mobile-scrim').onclick = () => { shell.classList.add('hide-side'); syncPanelAria(); $('menu')?.focus(); };
  $('maximize').onclick = () => { shell.classList.toggle('maximized'); if (innerWidth <= 720) shell.classList.add('hide-side', 'hide-detail'); syncPanelAria(); };
  $('fit').onclick = () => window.NA.fit();
  $('zoomin').onclick = () => window.NA.zoom(1.3);
  $('zoomout').onclick = () => window.NA.zoom(1 / 1.3);
  $('parent').onclick = goParent;
  $('back').onclick = () => { if (state.navIndex > 0) history.back(); else back(-1); };
  $('forward').onclick = () => { if (state.navIndex < state.navMax) history.forward(); else back(1); };
  $('readmark').onclick = () => { state.read.has(state.view.id) ? state.read.delete(state.view.id) : state.read.add(state.view.id); saveStore('read', [...state.read]); renderNav(); };
  $('star').onclick = () => { state.marks.has(state.view.id) ? state.marks.delete(state.view.id) : state.marks.add(state.view.id); saveStore('marks', [...state.marks]); renderNav(); };
  $('bookmarks').onclick = () => modal('북마크', [...state.marks].map(id => `<button type="button" class="result" data-go="${id}">${id} · ${esc(viewsById[id]?.title)}</button>`).join('') || '<p>도식 제목 옆 별(☆) 버튼을 눌러 저장하세요.</p>');
  $('lab-reset').onclick = () => { state.completedLabs.clear(); saveStore('labs', []); renderNav(); window.NA.renderDetail(); setStatus('실습 완료 기록을 초기화했습니다.'); };
  $('rewind').onclick = () => { window.NA.stop(); window.NA.setStep(0); };
  $('prevstep').onclick = () => { window.NA.stop(); window.NA.setStep(state.step - 1); };
  $('nextstep').onclick = () => { window.NA.stop(); window.NA.setStep(state.step + 1); };
  $('play').onclick = () => window.NA.play();
  $('scrub').oninput = () => { window.NA.stop(); window.NA.setStep(+$('scrub').value); };
  $('speed').onchange = () => { if (state.playing) { window.NA.stop(); window.NA.play(); } };

  // Global click delegation
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.go) { dlg.close(); go(d.go); return; }
    if (d.seqGo) { state.read.add(state.view.id); saveStore('read', [...state.read]); go(d.seqGo); return; }
    if (d.drill) { go(d.drill, { drill: true }); return; }
    if (d.openSim) { dlg.close(); setMode('sim', { preset: d.openSim, autoRun: true }); return; }
    if (d.find) {
      const [vid, k] = d.find.split('|');
      dlg.close();
      if (state.mode === 'atlas' && vid === state.view.id) window.NA.select({ type: 'node', key: k });
      else { go(vid, { selected: { type: 'node', key: k } }); shell.classList.remove('hide-detail', 'maximized'); syncPanelAria(); }
      return;
    }
    if (d.termModal) { openTermModal(d.termModal); return; }
    if (d.navFilter) {
      state.navFilter = d.navFilter;
      document.querySelectorAll('.filter-group button').forEach(btn => {
        const on = btn.dataset.navFilter === state.navFilter;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      renderNav();
      return;
    }
    if ('startSteps' in d) { window.NA.setStep(0, true); return; }
    if ('copyPre' in d) {
      const text = b.parentElement?.querySelector('code')?.textContent || '';
      navigator.clipboard?.writeText?.(text).catch(() => {});
      b.textContent = '복사됨';
      setStatus('명령어를 클립보드에 복사했습니다.');
      setTimeout(() => { b.textContent = '복사'; }, 1400);
      return;
    }
    if (d.conceptCheck) {
      const [vid, idx] = d.conceptCheck.split(':');
      const ck = viewsById[vid]?.conceptCheck;
      if (!ck) return;
      const box = b.closest('.quiz-box');
      box.querySelectorAll('button[data-concept-check]').forEach((btn, i) => {
        btn.classList.toggle('ok', i === ck.a);
        btn.classList.toggle('no', i === +idx && i !== ck.a);
      });
      const why = box.querySelector('.quiz-why');
      why.hidden = false;
      why.innerHTML = '<b>' + (+idx === ck.a ? '정답입니다. ' : '핵심을 다시 확인해 보세요. ') + '</b>' + esc(ck.why);
      return;
    }
    if (d.labQuiz) {
      const [vid, idx] = d.labQuiz.split(':');
      const quiz = labsByView[vid]?.quiz;
      if (!quiz) return;
      const box = b.closest('.quiz-box');
      box.querySelectorAll('button[data-lab-quiz]').forEach((btn, i) => {
        btn.classList.toggle('ok', i === quiz.answer);
        btn.classList.toggle('no', i === +idx && i !== quiz.answer);
      });
      const why = box.querySelector('.quiz-why');
      why.hidden = false;
      why.innerHTML = '<b>' + (+idx === quiz.answer ? '정답입니다. ' : '다시 생각해 보세요. ') + '</b>' + esc(quiz.why);
      return;
    }
    if (d.mixedQuiz) {
      const [mi, idx] = d.mixedQuiz.split(':');
      const m = data.diagnostics.mixedDrills[+mi];
      if (!m) return;
      const box = b.closest('.quiz-box');
      box.querySelectorAll('button[data-mixed-quiz]').forEach((btn, i) => {
        btn.classList.toggle('ok', i === m.a);
        btn.classList.toggle('no', i === +idx && i !== m.a);
      });
      const why = box.querySelector('.quiz-why');
      why.hidden = false;
      why.innerHTML = '<b>' + (+idx === m.a ? '정답입니다. ' : '다시 확인해 보세요. ') + '</b>' + esc(m.why);
      return;
    }
    if (d.runMiniSim) {
      const sim = labsByView[d.runMiniSim]?.sim;
      if (!sim) return;
      const box = b.closest('.sim-mini-box');
      const vals = [...box.querySelectorAll('select[data-mini-field]')].map(el => el.value);
      const ok = sim.fields.every((f, i) => vals[i] === f.correct);
      const out = box.querySelector('.mini-sim-out');
      out.hidden = false;
      out.className = 'mini-sim-out ' + (ok ? 'ok' : 'bad');
      out.querySelector('code').textContent = ok ? sim.outputs.ok : sim.outputs.bad;
    }
  });

  document.addEventListener('change', e => {
    const id = e.target?.dataset?.labComplete;
    if (!id || !labsByView[id]) return;
    if (e.target.checked) state.completedLabs.add(id);
    else state.completedLabs.delete(id);
    saveStore('labs', [...state.completedLabs]);
    renderNav();
  });

  document.addEventListener('keydown', e => {
    const isEditable = e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || (e.target.tagName === 'INPUT' && !['checkbox', 'radio'].includes(e.target.type));
    if (dlg.open || isEditable || e.metaKey || e.ctrlKey) return;
    if (e.key === '/') { e.preventDefault(); openSearch(); return; }
    if (state.mode === 'sim') {
      if (e.key === 'ArrowLeft') { e.preventDefault(); window.NA.simUI?.stepHop?.(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); window.NA.simUI?.stepHop?.(1); }
      else if (e.key === ' ' && e.target.tagName !== 'BUTTON' && e.target.tagName !== 'INPUT') { e.preventDefault(); window.NA.simUI?.togglePlay?.(); }
      else if (e.key === 'Escape' && window.NA.simUI?.state?.drawerOpen) { e.preventDefault(); window.NA.simUI?.setDrawerOpen?.(false); }
      return;
    }
    if (state.mode !== 'atlas') return;
    if (e.key === 'Escape') {
      if (innerWidth <= 720 && !shell.classList.contains('hide-side')) { shell.classList.add('hide-side'); syncPanelAria(); $('menu')?.focus(); }
      else if (innerWidth <= 720 && !shell.classList.contains('hide-detail') && !state.selected) { shell.classList.add('hide-detail'); syncPanelAria(); $('detail-toggle')?.focus(); }
      else window.NA.select(null, false);
    } else if (e.key === '+' || e.key === '=') window.NA.zoom(1.2);
    else if (e.key === '-') window.NA.zoom(1 / 1.2);
    else if (e.key === '0') window.NA.fit();
    else if (e.key === '[' || e.key === ']') {
      const idx = data.order.indexOf(state.view.id);
      if (e.key === '[' && idx > 0) { e.preventDefault(); go(data.order[idx - 1]); }
      if (e.key === ']' && idx < data.order.length - 1) { e.preventDefault(); state.read.add(state.view.id); saveStore('read', [...state.read]); go(data.order[idx + 1]); }
    }
  });

  // Initial theme & responsive panel defaults
  document.body.classList.toggle('dark', state.dark);
  $('theme').setAttribute('aria-pressed', String(state.dark));
  if (innerWidth <= 720) shell.classList.add('hide-side', 'hide-detail');
  else if (innerWidth <= 960) shell.classList.add('hide-side');
  window.addEventListener('resize', syncPanelAria);

  // Initialize simulator UI before route restoration
  window.NA.simUI?.init();

  // Restore initial URL hash (default landing: Atlas first view L0-01 per Q13-B)
  const initRoute = parseHash(window.NA.initialHash);
  if (initRoute?.mode === 'sim') {
    go(data.order[0], { replace: true, silentMode: true });
    setMode('sim', { simState: initRoute, replace: true, autoRun: true });
  } else if (initRoute?.mode === 'atlas') {
    go(initRoute.id, { selected: initRoute.selected, replace: true });
  } else {
    go(data.order[0], { replace: true });
  }
  syncPanelAria();
}

Object.assign(window.NA, { modal, renderNav, renderHeader, go, back, goParent, setMode, openDiagGuide, openSearch });
window.addEventListener('DOMContentLoaded', init);
})();
