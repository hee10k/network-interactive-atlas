(function(){
'use strict';
const { $, esc, state, data, viewsById, labsByView } = window.NA;

function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function md(s) {
  return String(s || '').split(/\n\s*\n/).map(p => {
    p = p.trim();
    if (!p) return '';
    if (p.startsWith('#### ')) {
      const [h, ...b] = p.split('\n');
      return `<h3>${esc(h.slice(5))}</h3>` + (b.length ? `<p>${inline(b.join('\n'))}</p>` : '');
    }
    return `<p>${inline(p).replace(/\n/g, '<br>')}</p>`;
  }).join('');
}

function codeBlock(content) {
  return `<div class="code-wrap"><button type="button" class="copy-btn" data-copy-pre>복사</button><pre tabindex="0"><code>${esc(content)}</code></pre></div>`;
}

function relatedHtml(ids) {
  const uniq = [...new Set((ids || []).filter(id => viewsById[id] && id !== state.view.id))].slice(0, 6);
  if (!uniq.length) return '';
  return '<h3>이어서 볼 도식</h3><div class="related">' +
    uniq.map(id => `<button type="button" data-go="${id}">${id} · ${esc(viewsById[id].title)}</button>`).join('') +
    '</div>';
}

function termsHtml(text) {
  const lower = String(text || '').toLowerCase();
  const matched = data.glossary.terms.filter(([k]) => lower.includes(k.toLowerCase())).slice(0, 8);
  if (!matched.length) return '';
  return `<details class="guide-box"><summary>이 페이지의 핵심 용어 (${matched.length}개)</summary><dl class="faq-list">` +
    matched.map(([k, d]) => `<dt><span>${esc(k)}</span><button type="button" data-term-modal="${esc(k)}">용어 보기 →</button></dt><dd>${esc(d)}</dd>`).join('') +
    '</dl></details>';
}

function labPanel(viewId) {
  const lab = labsByView[viewId];
  if (!lab) return '';
  const simHtml = lab.sim
    ? `<div class="sim-mini-box" data-mini-sim="${viewId}"><p>모의 판단 실습 · ${esc(lab.sim.prompt)}</p><pre tabindex="0"><code>${esc(lab.sim.broken)}</code></pre>` +
      lab.sim.fields.map((f, i) =>
        `<label class="mini-sim-row"><span>${esc(f.label)}</span><select data-mini-field="${i}">${f.options.map(o => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select></label>`
      ).join('') +
      `<button type="button" data-run-mini-sim="${viewId}">실행 검증 (모의)</button><pre class="mini-sim-out" hidden><code></code></pre></div>`
    : '';
  const quizHtml = lab.quiz
    ? `<div class="quiz-box" data-lab-quiz-box="${viewId}"><p>확인 질문 · ${esc(lab.quiz.question)}</p><div class="quiz-choices">` +
      lab.quiz.choices.map((c, i) => `<button type="button" data-lab-quiz="${viewId}:${i}">${esc(c)}</button>`).join('') +
      '</div><div class="quiz-why" hidden></div></div>'
    : '';
  return `<details class="guide-box lab-card"><summary>실습 (${esc(lab.env)}) · ${esc(lab.title)}</summary>` +
    `<h3>시작 상태</h3><p>${esc(lab.start)}</p>` +
    `<h3>과제</h3><p>${esc(lab.task)}</p>` +
    `<h3>성공 조건</h3><p>${esc(lab.success)}</p>` +
    `<details><summary>실행 명령과 해설</summary>${codeBlock(lab.commands)}<p>${esc(lab.answer)}</p></details>` +
    quizHtml + simHtml +
    `<p><a href="${esc(lab.docs)}" target="_blank" rel="noopener noreferrer">공식 참고 문서 ↗</a></p>` +
    `<label class="lab-check"><input type="checkbox" data-lab-complete="${viewId}" ${state.completedLabs.has(viewId) ? 'checked' : ''}> 성공 조건을 직접 확인함</label>` +
    '</details>';
}

function conceptCheckHtml(v) {
  const ck = v.conceptCheck;
  if (!ck) return '';
  return `<div class="quiz-box" data-check-box="${v.id}"><p>10초 핵심 확인 · ${esc(ck.q)}</p><div class="quiz-choices">` +
    ck.c.map((opt, i) => `<button type="button" data-concept-check="${v.id}:${i}">${esc(opt)}</button>`).join('') +
    '</div><div class="quiz-why" hidden></div></div>';
}

function faqHtml(v) {
  if (!v.faq?.length) return '';
  return `<details class="guide-box"><summary>자주 묻는 핵심 질문 (${v.faq.length}개)</summary><dl class="faq-list">` +
    v.faq.map(([q, a, act, target, btn]) =>
      `<dt><span>${esc(q)}</span>${act === 'sim' ? `<button type="button" data-open-sim="${esc(target)}">${esc(btn)} ↗</button>` : act === 'go' ? `<button type="button" data-go="${esc(target)}">${esc(btn)} →</button>` : ''}</dt><dd>${esc(a)}</dd>`
    ).join('') +
    '</dl></details>';
}

function referencesHtml(v) {
  const refs = (v.refs || '').split(/\s+/).filter(k => data.references[k]);
  if (!refs.length) return '';
  return '<details class="guide-box"><summary>공식 참고 자료 (' + refs.length + '건)</summary>' +
    refs.map(k => `<p class="source-note"><a href="${esc(data.references[k][1])}" target="_blank" rel="noopener noreferrer">${esc(data.references[k][0])} ↗</a></p>`).join('') +
    '</details>';
}

function pagerHtml(id) {
  const idx = data.order.indexOf(id);
  if (idx < 0) return '';
  const prev = idx > 0 ? data.order[idx - 1] : null;
  const next = idx < data.order.length - 1 ? data.order[idx + 1] : null;
  return `<nav class="pager" aria-label="순차 학습 이동"><div class="pager-pos">순차 학습 · ${idx + 1} / ${data.order.length} · ${esc(viewsById[id].part)} (단축키: [ 이전 / ] 다음)</div><div class="pager-btns">` +
    (prev ? `<button type="button" data-seq-go="${prev}">← 이전 · ${esc(viewsById[prev].title)}</button>` : '') +
    (next ? `<button type="button" class="primary" data-seq-go="${next}">다음 (${idx + 2}/${data.order.length}) · ${esc(viewsById[next].title)} →</button>` : '<button type="button" class="primary" data-open-sim="web-standard">라이브 패킷 시뮬레이터로 직접 실습하기 ↗</button>') +
    '</div></nav>';
}

function overviewHtml(v) {
  const simBtn = v.simPreset
    ? `<button type="button" class="primary" data-open-sim="${esc(v.simPreset)}">이 시나리오를 라이브 패킷 시뮬레이터에서 실행 ↗</button>`
    : '';
  const stepBtn = v.typ === 'sequence'
    ? `<button type="button" class="primary" data-start-steps>1단계부터 단계별 동작 해설 보기 (${v.steps.length}단계) ▶</button>`
    : '';
  const kwBox = v.docsKeyword
    ? `<div class="info-box"><b>공식 문서·표준 검색어</b><code>${esc(v.docsKeyword)}</code></div>`
    : '';
  return simBtn + stepBtn + md(v.chapter) + kwBox + conceptCheckHtml(v) + faqHtml(v) + termsHtml(v.chapter) + referencesHtml(v);
}

function renderDetail() {
  const v = state.view;
  const d = state.selected;
  let h = '';
  if (!d) {
    h = `<span class="pill">${esc(v.id)} · ${esc(v.scope)}</span><h2>${esc(v.title)}</h2>` +
      labPanel(v.id) + overviewHtml(v) + relatedHtml(v.related);
  } else if (d.type === 'node') {
    const el = data.elements[d.key];
    const drillId = data.nav[d.key];
    h = `<span class="pill">${esc(el.kind)}</span><h2>${esc(el.name)}</h2>` +
      `<p>${esc(el.explanation)}</p>` +
      `<div class="info-box"><b>실행 위치 / 소속</b>${esc(el.location)}</div>` +
      `<div class="info-box"><b>핵심 동작 세부</b>${esc(el.detail)}</div>` +
      `<div class="info-box"><b>혼동하기 쉬운 구분</b>${esc(el.contrast)}</div>` +
      (drillId && drillId !== v.id ? `<button type="button" class="primary" data-drill="${drillId}">내부·상세 도식 탐색 ↗</button>` : '') +
      relatedHtml(el.related);
  } else if (d.type === 'edge' || d.type === 'step') {
    const r = data.relationships[v.id]?.[+d.key];
    if (r) {
      const fromName = d.type === 'edge' ? (data.elements[r.source]?.name || r.source) : v.participants[+r.source];
      const toName = d.type === 'edge' ? (data.elements[r.target]?.name || r.target) : v.participants[+r.target];
      h = `<span class="pill">${d.type === 'step' ? `동작 ${+d.key + 1} / ${v.steps.length}` : esc(r.kind)}</span>` +
        `<h2>${esc(r.labelKo)}</h2>` +
        `<div class="info-box"><b>전달 방향</b>${esc(fromName)} → ${esc(toName)}</div>` +
        `<p>${esc(r.explanation)}</p>` +
        `<p class="source-note">원본 표기: <code>${esc(r.label)}</code></p>` +
        relatedHtml(v.related);
    }
  } else if (d.type === 'actor') {
    const name = v.participants[+d.key] || d.key;
    h = `<span class="pill">동작 참여자</span><h2>${esc(name)}</h2><p>${esc(name)}가 주고받는 단계 화살표를 클릭하면 각 시점의 패킷과 프로토콜 변화를 확인할 수 있습니다.</p>` + relatedHtml(v.related);
  } else if (d.type === 'deploy') {
    const [zi, ii] = d.key.split(':').map(Number);
    const row = v.layout[zi];
    const title = ii < 0 ? row[0] : row[1][ii];
    h = `<span class="pill">배치 · ${esc(row[0])}</span><h2>${esc(title)}</h2>` +
      `<p>${ii < 0 ? '보안 경계와 서브넷 주소 대역으로 분리된 네트워크 구간입니다. 내부 항목을 클릭하거나 시뮬레이터에서 실제 패킷 흐름을 확인하세요.' : esc(title) + ' 구성 요소가 이 구간에서 패킷 전달·변환·보안 통제를 수행합니다.'}</p>` +
      (v.simPreset ? `<button type="button" class="primary" data-open-sim="${esc(v.simPreset)}">라이브 시뮬레이터에서 이 장비 클릭해 보기 ↗</button>` : '') +
      relatedHtml(v.related);
  } else if (d.type === 'route') {
    h = `<span class="pill">구간 경계 경로</span><h2>네트워크 구간 연결</h2><p>${esc(v.extra || v.summary)}</p>` + relatedHtml(v.related);
  } else if (d.type === 'field') {
    const [li, fid] = d.key.split(':');
    const layer = v.layers?.[+li];
    const field = layer?.fields?.find(f => f.id === fid);
    if (layer && field) {
      h = `<span class="pill">${esc(layer.code)} 헤더 필드 · ${esc(field.size)}</span>` +
        `<h2>${esc(field.name)}</h2>` +
        `<div class="info-box"><b>예시 값</b><code>${esc(field.sample)}</code></div>` +
        `<p>${esc(field.ko)}</p>` +
        (v.simPreset ? `<button type="button" class="primary" data-open-sim="${esc(v.simPreset)}">라이브 시뮬레이터 Hex 덤프에서 바이트 확인 ↗</button>` : '') +
        relatedHtml(v.related);
    }
  }
  $('detail-content').innerHTML = h + (d ? labPanel(v.id) : '') + pagerHtml(v.id);
}

window.NA.renderDetail = renderDetail;
window.NA.codeBlock = codeBlock;
})();
