(function(){
'use strict';
const { $, esc, state, data, syncUrl } = window.NA;

const sim = {
  topology: null,
  faultId: 'normal',
  manualOverrides: {},
  trace: null,
  hopIndex: 0,
  selectedRangeId: null,
  selectedDeviceId: null,
  drawerOpen: true,
  followHop: false,
  diffOnly: false,
  topoZoom: 1,
  decryptTls: false,
  playTimer: null,
  mobileTab: 'layers', // 'layers' | 'hex' | 'device'
  initialized: false
};

function isKeyHop(h, idx, len) {
  return idx === 0 || idx === len - 1 || h.status !== 'pass' || (h.ranges || []).some(r => r.changed);
}

function visibleHopIndices() {
  const hops = sim.trace?.hops || [];
  if (!sim.diffOnly) return hops.map((_, i) => i);
  const out = [];
  for (let i = 0; i < hops.length; i++) {
    if (isKeyHop(hops[i], i, hops.length)) out.push(i);
  }
  return out;
}

function applyTopoZoom() {
  const wrap = $('sim-topology-svg');
  const svg = wrap?.querySelector('svg');
  const lbl = $('sim-zoom-val');
  if (lbl) lbl.textContent = Math.round(sim.topoZoom * 100) + '%';
  if (!wrap || !svg) return;
  const zoomed = sim.topoZoom > 1.01;
  wrap.classList.toggle('zoomed', zoomed);
  if (zoomed) {
    const baseW = Math.max(wrap.clientWidth - 8, 640);
    svg.style.width = Math.round(baseW * sim.topoZoom) + 'px';
    svg.style.height = 'auto';
  } else {
    svg.style.width = '';
    svg.style.height = '';
  }
}

function defaultDeviceId(topo) {
  const preferred = topo?.devices?.find(d => d.id === 'fw' || d.id === 'nacl' || d.id === 'acc_sw');
  return preferred ? preferred.id : (topo?.devices?.[0]?.id || null);
}

function setDrawerOpen(open, deviceId) {
  sim.drawerOpen = Boolean(open);
  if (deviceId) sim.selectedDeviceId = deviceId;
  if (sim.drawerOpen && (!sim.selectedDeviceId || !sim.topology?.devices?.some(d => d.id === sim.selectedDeviceId))) {
    sim.selectedDeviceId = defaultDeviceId(sim.topology);
  }
  const view = $('sim-view');
  const drawer = $('sim-device-drawer');
  const toggleBtn = $('sim-drawer-toggle');
  if (view) view.classList.toggle('drawer-closed', !sim.drawerOpen);
  if (drawer) drawer.hidden = !sim.drawerOpen;
  if (toggleBtn) {
    toggleBtn.textContent = sim.drawerOpen ? '장비 패널 닫기' : '장비 패널 열기';
    toggleBtn.setAttribute('aria-expanded', String(sim.drawerOpen));
  }
  if (sim.drawerOpen) renderDeviceDrawer();
  renderTopologySvg();
}

const TONE_FILL_LIGHT = {
  blue: ['#eef5ff', '#8fb3e8', '#1e56b5'],
  slate: ['#f3f6fa', '#b4c3d4', '#334155'],
  green: ['#edf9f4', '#7ec4ad', '#0f7061']
};
const TONE_FILL_DARK = {
  blue: ['#122238', '#355c94', '#7db2ff'],
  slate: ['#141f2f', '#364b68', '#9eb4cf'],
  green: ['#0e2926', '#2a7568', '#5eead4']
};
const LAYER_BADGE_BG = { L2: '#475569', L3: '#b45309', L4: '#1e56b5', L6: '#6d28d9', L7: '#0f7061' };

function getTopology(id) {
  return data.topologies.topologies.find(t => t.id === id) || data.topologies.topologies[0];
}
function getFault(id) {
  return data.topologies.faultPresets.find(f => f.id === id) || data.topologies.faultPresets[0];
}

function stopPlay() {
  if (sim.playTimer) clearInterval(sim.playTimer);
  sim.playTimer = null;
  const btn = $('sim-hop-play');
  if (btn) btn.textContent = '▶ 자동 재생';
}

function currentHop() {
  return sim.trace?.hops?.[sim.hopIndex] || null;
}

function activeHopData(hop) {
  if (!hop) return { bytes: new Uint8Array(0), ranges: [] };
  if (sim.decryptTls && hop.decryptedBytes && hop.decryptedRanges) {
    return { bytes: hop.decryptedBytes, ranges: hop.decryptedRanges };
  }
  return { bytes: hop.bytes, ranges: hop.ranges };
}

function linkGeometry(a, b, allDevices) {
  const x1 = a.x + a.w / 2, y1 = a.y + a.h / 2;
  const x2 = b.x + b.w / 2, y2 = b.y + b.h / 2;
  // Detect vertical same-column link blocked by an intermediate device box (e.g. api1 <-> db bypassing api2)
  const sameCol = Math.abs(x1 - x2) < 20;
  const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
  const blocked = sameCol && allDevices.some(d => d.id !== a.id && d.id !== b.id && Math.abs((d.x + d.w / 2) - x1) < 40 && (d.y + d.h / 2) > minY && (d.y + d.h / 2) < maxY);
  if (blocked) {
    const rx = Math.max(a.x + a.w, b.x + b.w);
    const sx = rx - 2, sy = y1;
    const ex = rx - 2, ey = y2;
    const cx = rx + 26;
    const cy = (sy + ey) / 2;
    return {
      isCurve: true,
      pathD: `M${sx} ${sy} Q${cx} ${cy} ${ex} ${ey}`,
      mx: (sx + 2 * cx + ex) / 4,
      my: cy,
      lx: cx - 6,
      ly: cy - 30
    };
  }
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const ly = Math.abs(y1 - y2) < 18 ? (a.y + a.h + 15) : (my - 7);
  return { isCurve: false, x1, y1, x2, y2, mx, my, lx: mx, ly };
}

function renderTopologySvg() {
  const topo = sim.topology;
  if (!topo) return;
  const hop = currentHop();
  const devs = sim.trace?.deviceTablesAfter || window.NA.simEngine.buildDeviceState(topo, getFault(sim.faultId), sim.manualOverrides);
  const [W, H] = topo.viewBox;
  const dark = Boolean(state.dark);
  const tones = dark ? TONE_FILL_DARK : TONE_FILL_LIGHT;
  const pal = dark
    ? { bg: '#0d1624', link: '#4c6588', pillBg: '#162438', pillStroke: '#334b6b', pillTxt: '#cbd5e1', cardBg: '#152236', cardFaultBg: '#361720', cardStroke: '#4c6588', cardSel: '#60a5fa', title: '#e6edf6', sub: '#a9bdd6', role: '#7d95b5' }
    : { bg: '#ffffff', link: '#94a3b8', pillBg: '#ffffff', pillStroke: '#cbd5e1', pillTxt: '#475569', cardBg: '#ffffff', cardFaultBg: '#fff5f5', cardStroke: '#64748b', cardSel: '#1e56b5', title: '#14283c', sub: '#475569', role: '#64748b' };
  const devById = Object.fromEntries(topo.devices.map(d => [d.id, d]));
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">`,
    '<defs><marker id="sim-arr" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0.5 L7.5 4 L0 7.5 Z" fill="context-stroke"/></marker></defs>',
    `<rect width="${W}" height="${H}" fill="${pal.bg}"/>`
  ];

  // Zones
  for (const z of topo.zones) {
    const [fill, stroke, col] = tones[z.tone] || tones.slate;
    out.push(
      `<rect x="${z.x}" y="${z.y}" width="${z.w}" height="${z.h}" rx="10" fill="${fill}" stroke="${stroke}" stroke-width="1.3"/>`,
      `<text x="${z.x + 12}" y="${z.y + 20}" font-size="12.5" font-weight="700" fill="${col}">${esc(z.label)}</text>`
    );
  }

  // Links (draw lines under devices, labels on top with crisp pill badges)
  const linkLabels = [];
  for (const l of topo.links) {
    const a = devById[l.from];
    const b = devById[l.to];
    if (!a || !b) continue;
    const g = linkGeometry(a, b, topo.devices);
    const isActive = hop && ((hop.fromDevice === l.from && hop.toDevice === l.to) || (hop.fromDevice === l.to && hop.toDevice === l.from));
    const isErr = isActive && (hop.status === 'drop' || hop.status === 'reject');
    const cls = isErr ? 'sim-link-error' : isActive ? 'sim-link-active' : '';
    if (g.isCurve) {
      out.push(`<path d="${g.pathD}" fill="none" stroke="${pal.link}" stroke-width="2" class="${cls}"/>`);
    } else {
      out.push(`<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="${pal.link}" stroke-width="2" class="${cls}"/>`);
    }
    if (!isActive && l.label) {
      const pw = Math.min(132, l.label.length * 6.2 + 12);
      const lx = Math.min(W - pw / 2 - 4, Math.max(pw / 2 + 4, g.lx));
      linkLabels.push(
        `<g pointer-events="none">` +
        `<rect x="${(lx - pw / 2).toFixed(1)}" y="${(g.ly - 10).toFixed(1)}" width="${pw.toFixed(1)}" height="15" rx="4" fill="${pal.pillBg}" fill-opacity="0.94" stroke="${pal.pillStroke}" stroke-width="0.8"/>` +
        `<text x="${lx.toFixed(1)}" y="${(g.ly + 1).toFixed(1)}" font-size="9.5" font-weight="600" text-anchor="middle" fill="${pal.pillTxt}">${esc(l.label)}</text></g>`
      );
    }
  }

  // Active hop overlay line (behind device boxes) + animated packet pill (on top)
  let pktOverlay = '';
  if (hop && devById[hop.fromDevice] && devById[hop.toDevice]) {
    const a = devById[hop.fromDevice];
    const b = devById[hop.toDevice];
    const g = linkGeometry(a, b, topo.devices);
    const err = hop.status === 'drop' || hop.status === 'reject';
    const col = err ? '#dc2626' : hop.direction === 'res' ? '#0f7061' : '#2563eb';
    if (g.isCurve) {
      out.push(`<path d="${g.pathD}" fill="none" stroke="${col}" stroke-width="3.2" stroke-dasharray="${err ? '6 4' : ''}" marker-end="url(#sim-arr)" pointer-events="none"/>`);
    } else {
      out.push(`<line x1="${g.x1}" y1="${g.y1}" x2="${g.x2}" y2="${g.y2}" stroke="${col}" stroke-width="3.2" stroke-dasharray="${err ? '6 4' : ''}" marker-end="url(#sim-arr)" pointer-events="none"/>`);
    }
    const tag = `${hop.phase}${err ? ' ✕' : hop.direction === 'res' ? ' ◀' : ' ▶'}`;
    const px = Math.min(W - 40, Math.max(40, g.mx));
    pktOverlay =
      `<g class="sim-pkt-dot" transform="translate(${px},${g.my})" pointer-events="none">` +
      `<rect x="-36" y="-12" width="72" height="24" rx="12" fill="${col}" stroke="#fff" stroke-width="2"/>` +
      `<text x="0" y="4" font-size="10.5" font-weight="700" text-anchor="middle" fill="#fff">${esc(tag)}</text></g>`;
  }

  // Devices
  for (const d of topo.devices) {
    const st = devs[d.id]?.cfg || {};
    const isFault = (d.id === 'fw' && !st.allow443) || (d.id === 'proxy' && st.tlsValid === false) ||
      ((d.id === 'api1' || d.id === 'api2' || d.id === 'db' || d.id === 'vpc_api' || d.id === 'rds' || d.id === 'dmz_srv') && st.healthy === false) ||
      (d.id === 'nat' && st.arpRespond === false) || (d.id === 'pc' && Number(st.initialTtl) <= 1) ||
      (d.id === 'inet' && (Number(st.linkMtu) < 1500 && st.allowIcmpFragNeeded === false || st.dropOnce === true)) ||
      (d.id === 'dns' && !st.records?.['shop.example.test']) ||
      (d.id === 'nacl' && (!st.allowInbound443 || !st.allowEphemeralOutbound)) ||
      (d.id === 'alb' && (!st.sgAllow443 || !st.tlsValid)) ||
      (d.id === 'vpc_api' && st.sgAllowAlb8080 === false) ||
      (d.id === 'natgw' && st.enabled === false) ||
      (d.id === 'acc_sw' && st.trunkAllowVlan10 === false) ||
      (d.id === 'core_l3' && st.interVlanEnabled === false) ||
      (d.id === 'dmz_fw' && st.allow443 === false);
    const isActive = hop && (hop.fromDevice === d.id || hop.toDevice === d.id);
    const isSelected = sim.selectedDeviceId === d.id;
    const badgeBg = LAYER_BADGE_BG[d.layer] || '#334155';
    const cls = `sim-dev-node${isActive || isSelected ? ' active-dev' : ''}${isFault ? ' fault-dev' : ''}`;
    out.push(
      `<g class="${cls}" data-sim-device="${esc(d.id)}" tabindex="0" role="button" aria-label="${esc(d.name)} (${d.layer}) · 클릭하여 규칙 편집">` +
      `<rect class="dev-box" x="${d.x}" y="${d.y}" width="${d.w}" height="${d.h}" rx="8" fill="${isFault ? pal.cardFaultBg : pal.cardBg}" stroke="${isSelected ? pal.cardSel : pal.cardStroke}" stroke-width="1.6"/>` +
      `<rect x="${d.x + 8}" y="${d.y + 7}" width="28" height="17" rx="4" fill="${badgeBg}"/>` +
      `<text x="${d.x + 22}" y="${d.y + 19}" font-size="10" font-weight="700" text-anchor="middle" fill="#ffffff">${esc(d.layer)}</text>` +
      `<circle cx="${d.x + d.w - 12}" cy="${d.y + 15}" r="5" fill="${isFault ? '#dc2626' : '#16a34a'}"/>` +
      `<text x="${d.x + 8}" y="${d.y + 41}" font-size="12" font-weight="700" fill="${pal.title}">${esc(d.name)}</text>` +
      `<text x="${d.x + 8}" y="${d.y + 57}" font-size="10" fill="${pal.sub}">${esc(d.ip || d.role)}</text>` +
      `<text x="${d.x + 8}" y="${d.y + 72}" font-size="9.5" fill="${pal.role}">${esc(d.role)}</text>` +
      '</g>'
    );
  }
  out.push(...linkLabels, pktOverlay, '</svg>');
  $('sim-topology-svg').innerHTML = out.join('');
  applyTopoZoom();
}

function renderBrowserCard() {
  const card = $('sim-browser-card');
  const res = sim.trace?.responseSummary;
  if (!res) { card.hidden = true; return; }
  card.hidden = false;
  const badgeCls = res.provenance === 'live-fetch' ? 'live' : res.provenance === 'cors-blocked' ? 'err' : res.ok ? 'model' : 'err';
  const badgeText = res.provenance === 'live-fetch' ? '실제 HTTP 응답' : res.provenance === 'cors-blocked' ? 'CORS 차단' : res.ok ? '모의 응답 정상' : '오류·차단';
  const statusStr = res.status !== null ? `HTTP ${res.status} ${res.statusText}` : res.statusText;
  const preview = sim.trace.mode === 'browser' && res.browserPreview
    ? `<div><b>${esc(res.browserPreview.title)}</b>${res.browserPreview.html}` +
      `<div class="mini-meta">${res.browserPreview.cookies?.length ? `<span>Set-Cookie: <code>${esc(res.browserPreview.cookies[0])}</code></span>` : ''}<span>Cache: ${esc(res.browserPreview.cache || '-')}</span></div></div>`
    : `<pre tabindex="0"><code>${esc(res.body || '(본문 없음)')}</code></pre>`;
  card.innerHTML =
    `<div class="sim-browser-head"><span>${sim.trace.mode === 'browser' ? '미니 브라우저 결과' : 'API 응답 결과'}</span>` +
    `<span class="sim-badge ${badgeCls}">${badgeText}</span></div>` +
    `<div class="sim-browser-body"><div><strong>${esc(statusStr)}</strong> · <span style="color:var(--muted)">${res.rttMs}ms</span></div>${preview}</div>`;
}

function renderTimeline() {
  const hops = sim.trace?.hops || [];
  const vis = visibleHopIndices();
  $('sim-hop-counter').textContent = hops.length
    ? (sim.diffOnly ? `${sim.hopIndex + 1} / ${hops.length} (핵심 ${vis.length})` : `${sim.hopIndex + 1} / ${hops.length}`)
    : '0 / 0';
  $('sim-hop-first').disabled = sim.hopIndex <= 0;
  $('sim-hop-prev').disabled = sim.hopIndex <= 0;
  $('sim-hop-next').disabled = sim.hopIndex >= hops.length - 1;

  // Quick phase jump chips
  const curPhase = hops[sim.hopIndex]?.phase || '';
  const firstByPhase = [];
  const seen = new Set();
  for (let i = 0; i < hops.length; i++) {
    const ph = hops[i].phase;
    if (!seen.has(ph)) { seen.add(ph); firstByPhase.push([ph, i]); }
  }
  $('sim-phase-jumps').innerHTML = firstByPhase.map(([ph, idx]) =>
    `<button type="button" class="phase-jump-btn${ph === curPhase ? ' active' : ''}" data-hop-idx="${idx}" title="${esc(ph)} 단계 첫 홉으로 이동">${esc(ph)}</button>`
  ).join('');

  $('sim-timeline-strip').innerHTML = vis.map(i => {
    const h = hops[i];
    return `<button type="button" role="listitem" class="hop-pill${i === sim.hopIndex ? ' active' : ''}" data-hop-idx="${i}" data-phase="${esc(h.phase)}" data-status="${esc(h.status)}">` +
      `#${i + 1} ${esc(h.phase)} ${h.fromDevice}→${h.toDevice}</button>`;
  }).join('');
  const strip = $('sim-timeline-strip');
  const activeBtn = strip.querySelector('.hop-pill.active');
  if (activeBtn) {
    const targetLeft = activeBtn.offsetLeft - strip.clientWidth / 2 + activeBtn.offsetWidth / 2;
    strip.scrollLeft = Math.max(0, targetLeft);
  }
}

function renderHexDump() {
  const hop = currentHop();
  const dumpEl = $('sim-hex-dump');
  const metaEl = $('sim-hex-meta');
  const expEl = $('sim-hex-explain');
  if (!hop) {
    dumpEl.innerHTML = '<p>상단에서 요청을 보내면 실제 프로토콜 바이트 덤프가 표시됩니다.</p>';
    metaEl.textContent = '';
    expEl.textContent = '계층 필드 또는 아래 바이트를 클릭하면 해당 구간이 양방향으로 강조됩니다.';
    return;
  }
  const { bytes, ranges } = activeHopData(hop);
  const selected = ranges.find(r => r.id === sim.selectedRangeId) || ranges[0] || null;
  if (selected && !sim.selectedRangeId) sim.selectedRangeId = selected.id;

  metaEl.textContent = `${bytes.length} bytes · ${sim.decryptTls && hop.decryptedBytes ? 'TLS 복호화 평문' : '회선 원시 바이트'}`;
  if (selected) {
    expEl.innerHTML = `<b>[${esc(selected.layer)}] ${esc(selected.name)}</b> (Offset ${selected.start}..${selected.end}, ${selected.end - selected.start}B): <code>${esc(selected.value)}</code> — ${esc(selected.ko)}`;
  } else {
    expEl.textContent = '필드나 바이트를 클릭해 세부 구조를 확인하세요.';
  }

  // Map each byte index to its most specific range
  const owner = new Array(bytes.length).fill(null);
  for (const r of ranges) {
    for (let i = r.start; i < r.end && i < bytes.length; i++) owner[i] = r;
  }

  const rows = [];
  for (let off = 0; off < bytes.length; off += 16) {
    const hexCells = [];
    const ascCells = [];
    for (let j = 0; j < 16; j++) {
      const idx = off + j;
      if (idx >= bytes.length) {
        hexCells.push('<span class="hb">&nbsp;&nbsp;</span>');
        ascCells.push('<span class="ha">&nbsp;</span>');
        continue;
      }
      const b = bytes[idx];
      const r = owner[idx];
      const hl = selected && idx >= selected.start && idx < selected.end ? ' hl' : '';
      const attrs = r ? ` data-range-id="${esc(r.id)}" data-layer="${esc(r.layer)}"` : '';
      const ch = (b >= 32 && b <= 126) ? esc(String.fromCharCode(b)) : '.';
      hexCells.push(`<span class="hb${hl}"${attrs}>${b.toString(16).padStart(2, '0')}</span>`);
      ascCells.push(`<span class="ha${hl}"${attrs}>${ch}</span>`);
    }
    rows.push(`<div class="hex-row"><span class="hex-off">${off.toString(16).padStart(4, '0')}</span><span class="hex-bytes">${hexCells.join('')}</span><span class="hex-ascii">${ascCells.join('')}</span></div>`);
  }
  dumpEl.innerHTML = rows.join('');
}

function renderLayerTree() {
  const hop = currentHop();
  const badgesEl = $('sim-hop-badges');
  const decWrap = $('sim-decrypt-wrap');
  const sumEl = $('sim-hop-summary');
  const treeEl = $('sim-layer-tree');
  if (!hop) {
    badgesEl.innerHTML = '';
    decWrap.hidden = true;
    sumEl.innerHTML = '';
    treeEl.innerHTML = '';
    return;
  }
  const prov = hop.provenance || { l2to6: 'model', l7: 'simulated' };
  const l7Badge = prov.l7 === 'live-fetch'
    ? '<span class="sim-badge live">L7: 실제 HTTP 응답</span>'
    : prov.l7 === 'cors-blocked'
      ? '<span class="sim-badge err">L7: 브라우저 CORS 차단</span>'
      : '<span class="sim-badge model">L7: 내장 모의 서버</span>';
  badgesEl.innerHTML = `<span class="sim-badge model">L2~L6: 프로토콜 모델 합성</span>${l7Badge}<span class="sim-badge ${hop.status === 'drop' || hop.status === 'reject' ? 'err' : hop.status === 'modify' ? 'warn' : 'live'}">${esc(hop.phase)} · ${hop.fromDevice} → ${hop.toDevice}</span>`;

  decWrap.hidden = !hop.decryptedBytes;
  $('sim-opt-decrypt').checked = sim.decryptTls;

  sumEl.innerHTML = `<p>${esc(hop.summaryKo)}</p>` +
    (hop.actionLog?.length ? `<ul class="sim-hop-log">${hop.actionLog.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '');

  const { ranges } = activeHopData(hop);
  const byLayer = {};
  for (const r of ranges) (byLayer[r.layer] ??= []).push(r);
  const layerNames = {
    L2: 'L2 · 데이터 링크 (Ethernet / ARP / VLAN)',
    L3: 'L3 · 네트워크 (IPv4 / TTL / ICMP)',
    L4: 'L4 · 전송 (TCP / UDP / 포트)',
    L6: 'L6 · 암호화 (TLS 1.3 Record)',
    L7: 'L7 · 응용 (HTTP / DNS / SQL)'
  };
  treeEl.innerHTML = ['L2', 'L3', 'L4', 'L6', 'L7'].filter(l => byLayer[l]?.length).map(l => {
    const items = byLayer[l];
    const diffCount = items.filter(r => r.changed).length;
    return `<details class="layer-group" data-layer="${l}" open><summary>${esc(layerNames[l])}${diffCount ? ` · <span class="diff-tag">변경 ${diffCount}</span>` : ''}</summary>` +
      items.map(r =>
        `<button type="button" class="field-row${r.id === sim.selectedRangeId ? ' active' : ''}" data-range-id="${esc(r.id)}">` +
        `<div class="field-row-top"><strong>${esc(r.name)}</strong><code>${esc(r.value)}</code>` +
        `${r.changed ? '<span class="diff-tag">DIFF</span>' : ''}` +
        `<span class="field-off">[${r.start}..${r.end}] ${r.end - r.start}B</span></div>` +
        `${r.changed ? `<div class="field-diff-note">이전 홉: ${esc(r.changed.prev)} → ${esc(r.changed.reason)}</div>` : ''}` +
        `<div class="field-ko">${esc(r.ko)}</div></button>`
      ).join('') +
      '</details>';
  }).join('');
}

function renderDeviceDrawer() {
  const drawer = $('sim-device-drawer');
  const body = $('sim-device-body');
  if (!sim.drawerOpen) { drawer.hidden = true; return; }
  if (!sim.selectedDeviceId || !sim.topology?.devices?.some(d => d.id === sim.selectedDeviceId)) {
    sim.selectedDeviceId = defaultDeviceId(sim.topology);
  }
  const devs = window.NA.simEngine.buildDeviceState(sim.topology, getFault(sim.faultId), sim.manualOverrides);
  const dev = devs[sim.selectedDeviceId];
  if (!dev) { drawer.hidden = true; return; }
  drawer.hidden = false;

  const rt = sim.trace?.runtimeTables || {};
  let controls = '';
  let liveTable = '';

  if (dev.id === 'pc') {
    controls = `<div class="dev-ctrl"><label for="cfg-pc-ttl">초기 IPv4 TTL (1이면 첫 라우터에서 만료)</label><input id="cfg-pc-ttl" type="number" min="1" max="128" value="${dev.cfg.initialTtl}" data-dev-cfg="pc.initialTtl"></div>`;
  } else if (dev.id === 'sw') {
    const macs = rt.macTable || dev.cfg.macTable || {};
    const rows = Object.entries(macs).map(([m, p]) => `<tr><td><code>${esc(m)}</code></td><td>${esc(p)}</td></tr>`).join('');
    liveTable = `<h3>실시간 MAC 주소 학습 테이블</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>MAC 주소</th><th>연결 포트</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  } else if (dev.id === 'nat') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.arpRespond ? 'checked' : ''} data-dev-cfg="nat.arpRespond"> 게이트웨이 ARP 요청 응답 허용</label></div>`;
    const natRows = (rt.natTable || []).map(x => `<tr><td>${esc(x.proto)}</td><td><code>${esc(x.lan)}</code></td><td><code>${esc(x.wan)}</code></td></tr>`).join('');
    liveTable =
      `<h3>라우팅 테이블</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>대상 CIDR</th><th>Next Hop</th><th>Iface</th></tr></thead><tbody>` +
      (dev.cfg.routes || []).map(r => `<tr><td><code>${esc(r.cidr)}</code></td><td>${esc(r.nextHop)}</td><td>${esc(r.iface)}</td></tr>`).join('') + '</tbody></table></div>' +
      (natRows ? `<h3>실시간 NAPT 변환 테이블</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th style="width:46px">유형</th><th>사설 LAN</th><th>공인 WAN</th></tr></thead><tbody>${natRows}</tbody></table></div>` : '');
  } else if (dev.id === 'inet') {
    controls = `<div class="dev-ctrl"><label for="cfg-inet-mtu">ISP 터널 링크 MTU (1400이면 PMTUD 테스트)</label><input id="cfg-inet-mtu" type="number" min="576" max="1500" step="100" value="${dev.cfg.linkMtu ?? 1500}" data-dev-cfg="inet.linkMtu"></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allowIcmpFragNeeded !== false ? 'checked' : ''} data-dev-cfg="inet.allowIcmpFragNeeded"> ICMP Fragmentation Needed(Type 3 Code 4) 허용 (끄면 MTU Black Hole)</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.dropOnce ? 'checked' : ''} data-dev-cfg="inet.dropOnce"> ISP 혼잡 패킷 1회 유실 (TCP Fast Retransmit 체험)</label></div>`;
    liveTable = `<h3>ISP 백본 라우팅 테이블</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>대상 CIDR</th><th>Next Hop</th><th>Iface</th></tr></thead><tbody>` +
      (dev.cfg.routes || []).map(r => `<tr><td><code>${esc(r.cidr)}</code></td><td>${esc(r.nextHop)}</td><td>${esc(r.iface)}</td></tr>`).join('') + '</tbody></table></div>';
  } else if (dev.id === 'dns') {
    const curIp = dev.cfg.records?.['shop.example.test'] || '';
    controls = `<div class="dev-ctrl"><label for="cfg-dns-a">shop.example.test A 레코드 (비우면 NXDOMAIN)</label><input id="cfg-dns-a" type="text" value="${esc(curIp)}" placeholder="203.0.113.10" data-dev-cfg="dns.recordShop"></div>`;
    const recRows = Object.entries(dev.cfg.records || {}).map(([h, ip]) => `<tr><td><code>${esc(h)}</code></td><td><code>${esc(ip)}</code></td></tr>`).join('');
    liveTable = `<h3>등록된 DNS A 레코드</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>도메인</th><th>IPv4 주소</th></tr></thead><tbody>${recRows || '<tr><td colspan="2">등록된 A 레코드 없음 (NXDOMAIN)</td></tr>'}</tbody></table></div>`;
  } else if (dev.id === 'fw') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allow443 ? 'checked' : ''} data-dev-cfg="fw.allow443"> 인바운드 TCP 443 (HTTPS) 허용</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allow80 ? 'checked' : ''} data-dev-cfg="fw.allow80"> 인바운드 TCP 80 (HTTP) 허용</label></div>` +
      `<div class="dev-ctrl"><label for="cfg-fw-act">차단 시 응답 방식</label><select id="cfg-fw-act" data-dev-cfg="fw.blockAction"><option value="DROP" ${dev.cfg.blockAction === 'DROP' ? 'selected' : ''}>DROP (무응답 타임아웃)</option><option value="REJECT" ${dev.cfg.blockAction === 'REJECT' ? 'selected' : ''}>REJECT (즉시 TCP RST 반환)</option></select></div>`;
    const ctRows = (rt.conntrack || []).map(c => {
      const dstFormatted = esc(c.dst).replace(' → ', '<br>→ ');
      return `<tr><td><code>${esc(c.src)}</code></td><td><code>${dstFormatted}</code></td><td>${esc(c.state)}</td></tr>`;
    }).join('');
    if (ctRows) liveTable = `<h3>실시간 방화벽 conntrack 세션</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>출발지</th><th>목적지 (DNAT)</th><th style="width:82px">상태</th></tr></thead><tbody>${ctRows}</tbody></table></div>`;
  } else if (dev.id === 'proxy') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.tlsValid ? 'checked' : ''} data-dev-cfg="proxy.tlsValid"> TLS 인증서 유효 (끄면 만료 Alert 발생)</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.internalMtls ? 'checked' : ''} data-dev-cfg="proxy.internalMtls"> 내부 Proxy→API 구간도 mTLS 재암호화</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.addXff ? 'checked' : ''} data-dev-cfg="proxy.addXff"> X-Forwarded-For 원본 IP 헤더 추가</label></div>`;
  } else if (dev.id === 'api1' || dev.id === 'api2') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.healthy ? 'checked' : ''} data-dev-cfg="${dev.id}.healthy"> 서버 정상 (LB 헬스체크 통과)</label></div>` +
      `<div class="dev-ctrl"><label for="cfg-api-cors">CORS Access-Control-Allow-Origin (비우면 차단)</label><input id="cfg-api-cors" type="text" value="${esc(dev.cfg.corsAllowOrigin || '')}" placeholder="*" data-dev-cfg="${dev.id}.corsAllowOrigin"></div>`;
  } else if (dev.id === 'db' || dev.id === 'rds') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.healthy ? 'checked' : ''} data-dev-cfg="${dev.id}.healthy"> PostgreSQL/RDS 서비스 정상 (:5432, 끄면 HTTP 500)</label></div>`;
  } else if (dev.id === 'nacl') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allowInbound443 ? 'checked' : ''} data-dev-cfg="nacl.allowInbound443"> NACL 인바운드 허용 (TCP 443/80)</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allowEphemeralOutbound ? 'checked' : ''} data-dev-cfg="nacl.allowEphemeralOutbound"> NACL 아웃바운드 임시포트(1024-65535) 허용 (Stateless 필수)</label></div>`;
    const nRows = (rt.naclRules || []).map(r => `<tr><td>${esc(r.dir)}</td><td><code>${esc(r.proto)}</code></td><td><strong>${esc(r.action)}</strong></td></tr>`).join('');
    if (nRows) liveTable = `<h3>Stateless NACL 평가 규칙표</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>방향/규칙</th><th>포트</th><th style="width:58px">판정</th></tr></thead><tbody>${nRows}</tbody></table></div>`;
  } else if (dev.id === 'alb') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.sgAllow443 ? 'checked' : ''} data-dev-cfg="alb.sgAllow443"> ALB Security Group(Stateful) 인바운드 허용</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.tlsValid ? 'checked' : ''} data-dev-cfg="alb.tlsValid"> ACM TLS 인증서 유효</label></div>`;
    const ctRows = (rt.conntrack || []).map(c => `<tr><td><code>${esc(c.src)}</code></td><td>${esc(c.state)}</td></tr>`).join('');
    if (ctRows) liveTable = `<h3>ALB Stateful SG 세션</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>클라이언트</th><th>상태</th></tr></thead><tbody>${ctRows}</tbody></table></div>`;
  } else if (dev.id === 'vpc_api') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.sgAllowAlb8080 ? 'checked' : ''} data-dev-cfg="vpc_api.sgAllowAlb8080"> Private SG: ALB 출처 TCP 8080 허용</label></div>` +
      `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.healthy ? 'checked' : ''} data-dev-cfg="vpc_api.healthy"> Private API 타깃 헬스 정상</label></div>`;
  } else if (dev.id === 'natgw') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.enabled !== false ? 'checked' : ''} data-dev-cfg="natgw.enabled"> NAT Gateway 활성화 (POST /api/orders 외부 결제 아웃바운드 SNAT)</label></div>`;
    const natRows = (rt.natTable || []).map(x => `<tr><td>${esc(x.proto)}</td><td><code>${esc(x.lan)}</code></td><td><code>${esc(x.wan)}</code></td></tr>`).join('');
    liveTable = `<h3>실시간 NAT Gateway SNAT 테이블</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th style="width:46px">유형</th><th>Private IP</th><th>Elastic IP</th></tr></thead><tbody>${natRows || '<tr><td colspan="3">REST 탭에서 POST /api/orders 실행 시 아웃바운드 SNAT 기록 표시</td></tr>'}</tbody></table></div>`;
  } else if (dev.id === 'acc_sw') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.trunkAllowVlan10 ? 'checked' : ''} data-dev-cfg="acc_sw.trunkAllowVlan10"> Trunk 포트 802.1Q VLAN 10 허용</label></div>`;
  } else if (dev.id === 'core_l3') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.interVlanEnabled ? 'checked' : ''} data-dev-cfg="core_l3.interVlanEnabled"> L3 SVI Inter-VLAN 라우팅 (VLAN 10 ↔ 20) 활성화</label></div>`;
  } else if (dev.id === 'dmz_fw') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.allow443 ? 'checked' : ''} data-dev-cfg="dmz_fw.allow443"> DMZ 방화벽 VLAN 10→20 허용</label></div>`;
  } else if (dev.id === 'dmz_srv') {
    controls = `<div class="dev-ctrl"><label><input type="checkbox" ${dev.cfg.healthy ? 'checked' : ''} data-dev-cfg="dmz_srv.healthy"> 사내 DMZ API 서버 정상 (끄면 TCP RST)</label></div>`;
  }
  if ((dev.id === 'acc_sw' || dev.id === 'core_l3') && rt.vlanTable?.length) {
    liveTable = `<h3>802.1Q VLAN 포트·SVI 구성표</h3><div class="dev-table-wrap"><table class="dev-kv-table"><thead><tr><th>포트/구간</th><th>모드</th><th>허용 VLAN</th></tr></thead><tbody>` +
      rt.vlanTable.map(v => `<tr><td>${esc(v.port)}</td><td>${esc(v.mode)}</td><td>${esc(v.vlans)}</td></tr>`).join('') + '</tbody></table></div>';
  }

  const devOpts = sim.topology.devices.map(d => `<option value="${esc(d.id)}" ${d.id === dev.id ? 'selected' : ''}>[${esc(d.layer)}] ${esc(d.name)}${d.ip ? ' · ' + esc(d.ip) : ''}</option>`).join('');

  body.innerHTML =
    `<label class="visually-hidden" for="sim-dev-switcher">점검할 장비 전환</label>` +
    `<select id="sim-dev-switcher" class="dev-switcher" aria-label="점검할 장비 전환">${devOpts}</select>` +
    `<span class="pill">${esc(dev.layer)} · ${esc(dev.role)}</span>` +
    `<h2 style="margin:6px 0">${esc(dev.name)}</h2>` +
    `<p style="margin:4px 0 8px;color:var(--muted)">${esc(dev.desc)}</p>` +
    `<div class="info-box"><b>주소 정보</b>IP: <code>${esc(dev.ip || '없음 (L2 전용)')}</code>${dev.wanIp ? ` · WAN: <code>${esc(dev.wanIp)}</code>` : ''}<br>MAC: <code>${esc(dev.mac)}</code></div>` +
    (controls ? `<h3>실시간 규칙·상태 편집</h3>${controls}` : '') +
    `<button type="button" class="primary" id="sim-apply-rerun">변경 적용 후 요청 다시 보내기 ▶</button>` +
    liveTable +
    (dev.atlasView ? `<button type="button" style="width:100%;margin-top:10px" data-go="${esc(dev.atlasView)}">관련 개념 도식 보기 (${esc(dev.atlasView)}) ↗</button>` : '');

  $('sim-apply-rerun').onclick = () => executeRequest();
  $('sim-dev-switcher').onchange = e => {
    sim.selectedDeviceId = e.target.value;
    renderDeviceDrawer();
    renderTopologySvg();
  };
}

function renderAllSim() {
  renderTopologySvg();
  renderTimeline();
  renderLayerTree();
  renderHexDump();
  renderBrowserCard();
  if (sim.drawerOpen) renderDeviceDrawer();
}

function setHop(idx, syncHash = true) {
  const hops = sim.trace?.hops || [];
  if (!hops.length) return;
  sim.hopIndex = Math.max(0, Math.min(hops.length - 1, idx));
  state.simState.hop = sim.hopIndex;
  sim.selectedRangeId = null;
  const h = hops[sim.hopIndex];
  if (sim.followHop && h) {
    const targetDev = (h.status === 'drop' || h.status === 'reject') ? h.toDevice : h.fromDevice;
    if (sim.topology?.devices?.some(d => d.id === targetDev)) sim.selectedDeviceId = targetDev;
  }
  renderAllSim();
  if (syncHash && state.mode === 'sim') syncUrl(false);
}

function stepHop(delta) {
  stopPlay();
  if (sim.diffOnly) {
    const vis = visibleHopIndices();
    if (!vis.length) return;
    if (delta > 0) {
      const next = vis.find(i => i > sim.hopIndex);
      if (next !== undefined) setHop(next);
    } else {
      const prev = [...vis].reverse().find(i => i < sim.hopIndex);
      if (prev !== undefined) setHop(prev);
    }
    return;
  }
  setHop(sim.hopIndex + delta);
}

function togglePlay() {
  if (sim.playTimer) { stopPlay(); return; }
  const hops = sim.trace?.hops || [];
  if (!hops.length) return;
  if (sim.hopIndex >= hops.length - 1) setHop(0);
  $('sim-hop-play').textContent = 'Ⅱ 일시정지';
  sim.playTimer = setInterval(() => {
    const vis = visibleHopIndices();
    const next = sim.diffOnly ? vis.find(i => i > sim.hopIndex) : (sim.hopIndex + 1 < hops.length ? sim.hopIndex + 1 : undefined);
    if (next === undefined) { stopPlay(); return; }
    setHop(next);
  }, 950);
}

function exportCurrentPcap() {
  const hops = sim.trace?.hops;
  if (!hops?.length) return;
  const bytes = window.NA.codec.exportPcap(hops, sim.decryptTls);
  const blob = new Blob([bytes], { type: 'application/vnd.tcpdump.pcap' });
  const a = document.createElement('a');
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = `network-atlas-${sim.topology.id}-${sim.faultId}.pcap`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('sim-status').textContent = `Wireshark용 .pcap 파일 저장 완료 (${hops.length} 프레임 · ${bytes.length}B)`;
}

function refreshTheme() {
  if (sim.initialized) renderTopologySvg();
}

function setConsoleTab(tab) {
  const t = tab === 'rest' ? 'rest' : 'browser';
  state.simState.consoleTab = t;
  $('sim-tab-browser').classList.toggle('active', t === 'browser');
  $('sim-tab-rest').classList.toggle('active', t === 'rest');
  $('sim-tab-browser').setAttribute('aria-selected', String(t === 'browser'));
  $('sim-tab-rest').setAttribute('aria-selected', String(t === 'rest'));
  $('sim-browser-inputs').hidden = t !== 'browser';
  $('sim-rest-inputs').hidden = t !== 'rest';
}

function setMobileDockTab(tab) {
  sim.mobileTab = tab;
  const map = { layers: 'sim-dock-tab-layers', hex: 'sim-dock-tab-hex', device: 'sim-dock-tab-device' };
  for (const [k, id] of Object.entries(map)) {
    const on = k === tab;
    $(id).classList.toggle('active', on);
    $(id).setAttribute('aria-selected', String(on));
  }
  $('sim-layers-pane').classList.toggle('active', tab === 'layers');
  $('sim-hex-pane').classList.toggle('active', tab === 'hex');
  if (tab === 'device') {
    setDrawerOpen(true, sim.selectedDeviceId || defaultDeviceId(sim.topology));
  } else if (innerWidth <= 720) {
    setDrawerOpen(false);
  }
}

async function executeRequest(opts = {}) {
  stopPlay();
  const isRest = state.simState.consoleTab === 'rest';
  const fault = getFault(sim.faultId);
  const reqSpec = {
    tab: isRest ? 'rest' : 'browser',
    url: (isRest ? $('sim-rest-url').value : $('sim-browser-url').value).trim() || 'https://shop.example.test/products',
    method: isRest ? $('sim-rest-method').value : 'GET',
    headers: isRest ? $('sim-rest-headers').value : 'Accept: text/html, application/json',
    body: isRest ? $('sim-rest-body').value : '',
    origin: fault.options?.origin || ''
  };
  const options = {
    useArpCache: $('sim-opt-arp').checked,
    useDnsCache: $('sim-opt-dns').checked,
    useKeepAlive: $('sim-opt-ka').checked,
    https: $('sim-opt-https').checked,
    liveFetch: isRest && $('sim-opt-live').checked
  };
  $('sim-status').textContent = options.liveFetch ? '실제 URL 호출 및 패킷 합성 중…' : '패킷 흐름 계산 중…';
  sim.trace = await window.NA.simEngine.runSimulation({
    topology: sim.topology,
    faultPreset: fault,
    manualOverrides: sim.manualOverrides,
    reqSpec,
    options
  });
  const desiredHop = opts.preserveHop ? Math.max(0, Math.min(sim.trace.hops.length - 1, Number(state.simState.hop) || 0)) : 0;
  sim.hopIndex = desiredHop;
  state.simState.hop = desiredHop;
  sim.selectedRangeId = null;
  const res = sim.trace.responseSummary;
  $('sim-status').textContent = `완료 · 총 ${sim.trace.hops.length}개 홉 · ${res.status !== null ? 'HTTP ' + res.status : res.statusText} (${res.rttMs}ms)`;
  renderAllSim();
}

function applyFaultPreset(faultId, autoRun = true, pushUrl = false, preserveHop = false) {
  sim.faultId = faultId;
  state.simState.faultId = faultId;
  sim.manualOverrides = {};
  $('sim-fault-select').value = faultId;
  const f = getFault(faultId);
  if (f.topology && f.topology !== sim.topology.id) {
    sim.topology = getTopology(f.topology);
    state.simState.topologyId = sim.topology.id;
    $('sim-topo-select').value = sim.topology.id;
    sim.selectedDeviceId = defaultDeviceId(sim.topology);
  }
  const faultDev = Object.keys(f.overrides || {})[0];
  if (faultDev && sim.topology.devices.some(d => d.id === faultDev)) {
    sim.selectedDeviceId = faultDev;
  }
  // Reset any cross-origin Origin header injected by a prior fault preset
  $('sim-rest-headers').value = $('sim-rest-headers').value
    .split(/\r?\n/)
    .filter(l => !/^origin\s*:\s*https:\/\/app\.other\.test/i.test(l.trim()))
    .join('\n') || 'Accept: application/json';
  if (faultId === 'normal') {
    $('sim-opt-arp').checked = false;
    $('sim-opt-dns').checked = false;
    $('sim-opt-ka').checked = false;
    $('sim-opt-https').checked = true;
    $('sim-opt-live').checked = false;
  }
  if (f.options) {
    if ('useArpCache' in f.options) $('sim-opt-arp').checked = f.options.useArpCache;
    if ('useDnsCache' in f.options) $('sim-opt-dns').checked = f.options.useDnsCache;
    if ('useKeepAlive' in f.options) $('sim-opt-ka').checked = f.options.useKeepAlive;
    if ('https' in f.options) $('sim-opt-https').checked = f.options.https;
    if (f.options.tab) setConsoleTab(f.options.tab);
    if (f.options.method) $('sim-rest-method').value = f.options.method;
    if (f.options.path) $('sim-rest-url').value = 'https://shop.example.test' + f.options.path;
    if (f.options.origin) $('sim-rest-headers').value = 'Content-Type: application/json\nOrigin: ' + f.options.origin;
  }
  if (pushUrl) syncUrl(true);
  if (autoRun) executeRequest({ preserveHop });
}

function applyRequestPreset(presetId) {
  const p = data.topologies.requestPresets.find(x => x.id === presetId);
  if (!p) return;
  setConsoleTab(p.tab);
  if (p.tab === 'browser') {
    $('sim-browser-url').value = p.url;
  } else {
    $('sim-rest-method').value = p.method;
    $('sim-rest-url').value = p.url;
    $('sim-rest-headers').value = p.headers;
    $('sim-rest-body').value = p.body;
    $('sim-opt-live').checked = Boolean(p.liveFetch);
  }
  executeRequest();
}

function handleDeviceConfigChange(el) {
  const spec = el.dataset.devCfg;
  if (!spec) return;
  const [devId, field] = spec.split('.');
  sim.manualOverrides[devId] = sim.manualOverrides[devId] || {};
  if (devId === 'dns' && field === 'recordShop') {
    const val = el.value.trim();
    sim.manualOverrides.dns.records = val ? { 'shop.example.test': val, 'api.shop.example.test': val } : {};
  } else if (el.type === 'checkbox') {
    sim.manualOverrides[devId][field] = el.checked;
  } else if (el.type === 'number') {
    sim.manualOverrides[devId][field] = Math.max(1, Number(el.value) || 64);
  } else {
    sim.manualOverrides[devId][field] = el.value.trim();
  }
  renderTopologySvg();
}

function init() {
  if (sim.initialized) return;
  sim.initialized = true;
  sim.topology = getTopology(state.simState.topologyId);

  $('sim-topo-select').innerHTML = data.topologies.topologies.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('');
  $('sim-fault-select').innerHTML = data.topologies.faultPresets.map(f => `<option value="${esc(f.id)}">${esc(f.name)}</option>`).join('');
  $('sim-req-preset').innerHTML = data.topologies.requestPresets.map(r => `<option value="${esc(r.id)}">${esc(r.label)}</option>`).join('');

  $('sim-topo-select').onchange = e => {
    sim.topology = getTopology(e.target.value);
    state.simState.topologyId = sim.topology.id;
    sim.manualOverrides = {};
    sim.selectedDeviceId = defaultDeviceId(sim.topology);
    const curFault = getFault(sim.faultId);
    if (curFault.topology && curFault.topology !== sim.topology.id) {
      sim.faultId = 'normal';
      state.simState.faultId = 'normal';
      $('sim-fault-select').value = 'normal';
    }
    syncUrl(true);
    executeRequest();
  };
  $('sim-fault-select').onchange = e => applyFaultPreset(e.target.value, true, true);
  $('sim-req-preset').onchange = e => applyRequestPreset(e.target.value);
  $('sim-reset').onclick = () => { sim.manualOverrides = {}; applyFaultPreset('normal', true, false); };
  $('sim-drawer-toggle').onclick = () => setDrawerOpen(!sim.drawerOpen);

  $('sim-tab-browser').onclick = () => { setConsoleTab('browser'); syncUrl(false); };
  $('sim-tab-rest').onclick = () => { setConsoleTab('rest'); syncUrl(false); };
  $('sim-send-browser').onclick = () => executeRequest();
  $('sim-send-rest').onclick = () => executeRequest();
  $('sim-browser-url').addEventListener('keydown', e => { if (e.key === 'Enter') executeRequest(); });
  $('sim-rest-url').addEventListener('keydown', e => { if (e.key === 'Enter') executeRequest(); });

  $('sim-hop-first').onclick = () => { stopPlay(); setHop(0); };
  $('sim-hop-prev').onclick = () => stepHop(-1);
  $('sim-hop-next').onclick = () => stepHop(1);
  $('sim-hop-play').onclick = togglePlay;
  $('sim-opt-diff-only').onchange = e => {
    sim.diffOnly = e.target.checked;
    renderTimeline();
  };
  $('sim-copy-link').onclick = () => {
    syncUrl(false);
    navigator.clipboard?.writeText?.(location.href).catch(() => {});
    $('sim-status').textContent = `현재 #${sim.hopIndex + 1} 홉 공유 링크를 클립보드에 복사했습니다.`;
  };
  $('sim-zoom-in').onclick = () => { sim.topoZoom = Math.min(2.2, +(sim.topoZoom + 0.3).toFixed(2)); applyTopoZoom(); };
  $('sim-zoom-out').onclick = () => { sim.topoZoom = Math.max(1, +(sim.topoZoom - 0.3).toFixed(2)); applyTopoZoom(); };
  $('sim-export-pcap').onclick = exportCurrentPcap;
  $('sim-follow-hop').onchange = e => {
    sim.followHop = e.target.checked;
    if (sim.followHop) setHop(sim.hopIndex);
  };
  $('sim-opts-toggle').onclick = () => {
    const open = $('sim-view').classList.toggle('mob-opts-open');
    $('sim-opts-toggle').setAttribute('aria-expanded', String(open));
    $('sim-opts-toggle').textContent = open ? '프리셋·옵션 ▴' : '프리셋·옵션 ▾';
  };

  $('sim-opt-decrypt').onchange = e => {
    sim.decryptTls = e.target.checked;
    sim.selectedRangeId = null;
    renderLayerTree();
    renderHexDump();
  };

  $('sim-drawer-close').onclick = () => setDrawerOpen(false);

  $('sim-dock-tab-layers').onclick = () => setMobileDockTab('layers');
  $('sim-dock-tab-hex').onclick = () => setMobileDockTab('hex');
  $('sim-dock-tab-device').onclick = () => setMobileDockTab('device');

  // Delegated clicks inside simulator view
  $('sim-view').addEventListener('click', e => {
    const hp = e.target.closest('button[data-hop-idx]');
    if (hp) { stopPlay(); setHop(+hp.dataset.hopIdx); return; }

    const dev = e.target.closest('[data-sim-device]');
    if (dev) {
      setDrawerOpen(true, dev.dataset.simDevice);
      return;
    }

    const rangeEl = e.target.closest('[data-range-id]');
    if (rangeEl) {
      sim.selectedRangeId = rangeEl.dataset.rangeId;
      renderLayerTree();
      renderHexDump();
      const targetRow = $('sim-layer-tree').querySelector(`.field-row[data-range-id="${CSS.escape(sim.selectedRangeId)}"]`);
      targetRow?.scrollIntoView?.({ block: 'nearest' });
    }
  });

  $('sim-view').addEventListener('keydown', e => {
    const dev = e.target.closest('[data-sim-device]');
    if (dev && e.key === 'Enter') { e.preventDefault(); setDrawerOpen(true, dev.dataset.simDevice); }
    if (dev && e.key === ' ') e.preventDefault();
  });
  $('sim-view').addEventListener('keyup', e => {
    const dev = e.target.closest('[data-sim-device]');
    if (dev && e.key === ' ') { e.preventDefault(); setDrawerOpen(true, dev.dataset.simDevice); }
  });

  $('sim-device-body').addEventListener('change', e => handleDeviceConfigChange(e.target));
  $('sim-device-body').addEventListener('input', e => { if (e.target.type === 'text' || e.target.type === 'number') handleDeviceConfigChange(e.target); });

  // Initial drawer state: open on desktop (>960px per Option A), closed on narrow screens
  sim.drawerOpen = innerWidth > 960;
  sim.selectedDeviceId = defaultDeviceId(sim.topology);
  setDrawerOpen(sim.drawerOpen, sim.selectedDeviceId);
}

function activate(opts = {}) {
  init();
  const prevTopoId = sim.topology?.id;
  sim.topology = getTopology(state.simState.topologyId);
  const topoChanged = prevTopoId !== sim.topology.id;
  $('sim-topo-select').value = sim.topology.id;
  setConsoleTab(state.simState.consoleTab || 'browser');
  const targetFault = state.simState.faultId || 'normal';
  if (topoChanged) sim.selectedDeviceId = defaultDeviceId(sim.topology);
  // Sync drawer open state with viewport (Option A: open on desktop, closed on mobile/tablet)
  if (innerWidth <= 960 && sim.drawerOpen) setDrawerOpen(false);
  if (opts.autoRun || !sim.trace || sim.faultId !== targetFault || topoChanged) {
    applyFaultPreset(targetFault, true, false, Boolean(state.simState.hop > 0));
  } else {
    if (Number.isInteger(state.simState.hop) && state.simState.hop !== sim.hopIndex) setHop(state.simState.hop, false);
    else renderAllSim();
  }
}

window.NA.simUI = { init, activate, executeRequest, setHop, stepHop, togglePlay, applyFaultPreset, setDrawerOpen, exportCurrentPcap, refreshTheme, state: sim };
})();
