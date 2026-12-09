(function(){
'use strict';

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function parseHeadersText(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const k = line.slice(0, idx).trim();
    const v = line.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function parseUrlSafe(rawUrl, fallbackHttps = true) {
  try {
    const u = new URL(rawUrl.includes('://') ? rawUrl : (fallbackHttps ? 'https://' : 'http://') + rawUrl);
    return {
      href: u.href,
      protocol: u.protocol,
      https: u.protocol === 'https:',
      host: u.hostname,
      port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
      path: (u.pathname || '/') + (u.search || '')
    };
  } catch {
    return {
      href: 'https://shop.example.test/products',
      protocol: 'https:',
      https: true,
      host: 'shop.example.test',
      port: 443,
      path: '/products'
    };
  }
}

function buildDeviceState(topology, faultPreset, manualOverrides = {}) {
  const map = {};
  for (const d of topology.devices) {
    map[d.id] = {
      ...deepClone(d),
      cfg: deepClone(d.defaults || {})
    };
  }
  for (const [devId, patch] of Object.entries(faultPreset?.overrides || {})) {
    if (map[devId]) Object.assign(map[devId].cfg, deepClone(patch));
  }
  for (const [devId, patch] of Object.entries(manualOverrides || {})) {
    if (map[devId]) Object.assign(map[devId].cfg, deepClone(patch));
  }
  return map;
}

function mockBackendResponse(method, path, reqHeaders, bodyText, dev) {
  const corsOrigin = dev.cfg.corsAllowOrigin;
  const baseHeaders = { Server: 'AtlasAPI/1.0 (' + dev.name + ')' };
  if (corsOrigin) baseHeaders['Access-Control-Allow-Origin'] = corsOrigin;

  if (path === '/old-shop') {
    return {
      status: 301,
      statusText: 'Moved Permanently',
      needsDb: false,
      headers: { ...baseHeaders, Location: 'https://shop.example.test/products', 'Cache-Control': 'max-age=3600' },
      body: 'Moved permanently to /products',
      preview: { title: '301 Moved Permanently', html: '<p>구 주소(/old-shop)에서 <b>/products</b>로 영구 리다이렉트되었습니다.</p>', cookies: [], cache: 'max-age=3600' }
    };
  }
  if (path === '/' || path === '/products') {
    return {
      status: 200,
      statusText: 'OK',
      needsDb: true,
      sql: 'SELECT id, name, price FROM products LIMIT 2;',
      headers: { ...baseHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'max-age=60', 'Set-Cookie': 'session=atlas_demo; HttpOnly; SameSite=Lax' },
      body: '<html><title>Atlas Shop</title><h1>상품 목록</h1><ul><li>Kubernetes 핸드북 (32,000원)</li><li>TCP/IP 패킷 가이드 (28,000원)</li></ul></html>',
      preview: {
        title: 'Atlas Shop · 상품 목록',
        html: '<div class="mini-shop-items"><div><b>Kubernetes 핸드북</b><span>32,000원</span></div><div><b>TCP/IP 패킷 가이드</b><span>28,000원</span></div></div>',
        cookies: ['session=atlas_demo; HttpOnly; SameSite=Lax'],
        cache: 'max-age=60 (캐시 가능)'
      }
    };
  }
  if (path.startsWith('/api/products')) {
    const json = JSON.stringify({ items: [{ id: 'k8s-book', name: 'Kubernetes 핸드북', price: 32000 }, { id: 'net-book', name: 'TCP/IP 패킷 가이드', price: 28000 }], servedBy: dev.id }, null, 2);
    return {
      status: 200,
      statusText: 'OK',
      needsDb: true,
      sql: 'SELECT id, name, price FROM products ORDER BY id;',
      headers: { ...baseHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'max-age=30' },
      body: json
    };
  }
  if (path.startsWith('/api/orders') && method === 'POST') {
    let parsed = {};
    try { parsed = JSON.parse(bodyText || '{}'); } catch {}
    const json = JSON.stringify({ orderId: 'ORD-2026-0412', status: 'created', productId: parsed.productId || 'k8s-book', qty: parsed.qty || 1, servedBy: dev.id }, null, 2);
    return {
      status: 201,
      statusText: 'Created',
      needsDb: true,
      sql: `INSERT INTO orders(product_id, qty) VALUES('${parsed.productId || 'k8s-book'}', ${parsed.qty || 1});`,
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: json
    };
  }
  if (path.startsWith('/api/auth/me')) {
    const hasAuth = Object.keys(reqHeaders).some(k => k.toLowerCase() === 'authorization' && reqHeaders[k].trim());
    if (!hasAuth) {
      return {
        status: 401,
        statusText: 'Unauthorized',
        needsDb: false,
        headers: { ...baseHeaders, 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer realm="shop"' },
        body: JSON.stringify({ error: 'missing_token', message: 'Authorization: Bearer <token> 헤더가 필요합니다.' }, null, 2)
      };
    }
    return {
      status: 200,
      statusText: 'OK',
      needsDb: false,
      headers: { ...baseHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: 'learner@shop.example.test', role: 'student', authenticated: true }, null, 2)
    };
  }
  return {
    status: 404,
    statusText: 'Not Found',
    needsDb: false,
    headers: { ...baseHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ error: 'not_found', path }, null, 2),
    preview: { title: '404 Not Found', html: `<p>요청하신 경로(<code>${path}</code>)를 찾을 수 없습니다.</p>`, cookies: [], cache: 'no-store' }
  };
}

async function runCloudVpcSimulation({ topology, devs, url, https, dstPort, method, reqHeaders, body, reqSpec, options }) {
  const codec = window.NA.codec;
  const hops = [];
  let frameSeq = 0;
  const sport = 52410;
  let seqC = 2000, seqS = 6000;

  function addHop({ frameId, phase, direction, from, to, summaryKo, actionLog, status = 'pass', frameSpec, prevHop }) {
    const built = codec.buildFrame(frameSpec);
    const ranges = codec.computeHopDiff(prevHop?.ranges || null, built.ranges);
    const decryptedRanges = built.decryptedRanges ? codec.computeHopDiff(prevHop?.decryptedRanges || prevHop?.ranges || null, built.decryptedRanges) : null;
    const hop = { hopIndex: hops.length, frameId, phase, direction, fromDevice: from, toDevice: to, summaryKo, actionLog: actionLog || [], status, provenance: { l2to6: 'model', l7: 'simulated' }, bytes: built.bytes, ranges, decryptedBytes: built.decryptedBytes || null, decryptedRanges };
    hops.push(hop);
    return hop;
  }

  function clientToAlb({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, checkAcl = false }) {
    frameSeq++;
    const h1 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'client', to: 'igw',
      summaryKo: `외부 클라이언트 → IGW: ${summary}`,
      actionLog: [`공인 ALB 주소 203.0.113.10:${dstPort}로 진입`],
      frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.client.mac, srcIp: devs.client.ip, dstIp: devs.igw.ip, ttl: 64, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    const h2 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'igw', to: 'nacl', status: 'modify', prevHop: h1,
      summaryKo: `IGW → Subnet NACL: 1:1 NAT (203.0.113.10 → ${devs.alb.ip}) 후 서브넷 인바운드 검사`,
      actionLog: [`IGW 1:1 공인↔사설 매핑: 203.0.113.10 → ${devs.alb.ip}`, 'TTL 64 → 63'],
      frameSpec: { kind: 'tcp', dstMac: devs.nacl.mac, srcMac: devs.igw.mac, srcIp: devs.client.ip, dstIp: devs.alb.ip, ttl: 63, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkAcl && !devs.nacl.cfg.allowInbound443) {
      h2.status = 'drop';
      h2.actionLog.push('Subnet NACL 인바운드 차단: TCP 443 규칙 DENY → 패킷 DROP');
      return { aborted: 'nacl-in' };
    }
    const h3 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'nacl', to: 'alb', status: 'modify', prevHop: h2,
      summaryKo: 'Subnet NACL → Public ALB: 인바운드 허용 후 ALB Security Group(Stateful) 검사',
      actionLog: ['NACL 인바운드 ALLOW', devs.alb.cfg.sgAllow443 ? 'ALB Security Group(Stateful) TCP 443 허용' : 'ALB Security Group TCP 443 차단(DROP)'],
      frameSpec: { kind: 'tcp', dstMac: devs.alb.mac, srcMac: devs.nacl.mac, srcIp: devs.client.ip, dstIp: devs.alb.ip, ttl: 62, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkAcl && !devs.alb.cfg.sgAllow443) {
      h3.status = 'drop';
      return { aborted: 'sg-alb' };
    }
    return { lastHop: h3 };
  }

  function albToClient({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, status = 'pass' }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'alb', to: 'nacl', status,
      summaryKo: `Public ALB → Subnet NACL: ${summary} (목적지 임시포트 ${sport})`,
      actionLog: ['ALB Security Group은 Stateful이므로 응답 자동 허용', `Stateless NACL 아웃바운드 임시포트(${sport}) 규칙 검사`],
      frameSpec: { kind: 'tcp', dstMac: devs.nacl.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.client.ip, ttl: 64, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    if (!devs.nacl.cfg.allowEphemeralOutbound) {
      r1.status = 'drop';
      r1.actionLog.push(`차단! Stateless NACL 아웃바운드 1024-65535 규칙 미허용 → 목적지 포트 ${sport} 응답 DROP`);
      return { aborted: 'nacl-out' };
    }
    const r2 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'nacl', to: 'igw', status: 'modify', prevHop: r1,
      summaryKo: 'Subnet NACL → IGW: 아웃바운드 임시포트(1024-65535) 통과',
      actionLog: ['NACL Outbound ALLOW (1024-65535)', 'TTL 64 → 63'],
      frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.nacl.mac, srcIp: devs.alb.ip, dstIp: devs.client.ip, ttl: 63, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'igw', to: 'client', status: 'modify', prevHop: r2,
      summaryKo: 'IGW → 외부 클라이언트: 1:1 공인 IP 역변환(10.20.1.10 → 203.0.113.10) 완료',
      actionLog: ['IGW 공인 IP 역변환 → 203.0.113.10', 'TTL 63 → 62'],
      frameSpec: { kind: 'tcp', dstMac: devs.client.mac, srcMac: devs.igw.mac, srcIp: devs.igw.ip, dstIp: devs.client.ip, ttl: 62, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    return { ok: true };
  }

  // TCP 3-Way Handshake
  if (!options.useKeepAlive) {
    const syn = clientToAlb({ phase: 'TCP', summary: `TCP SYN (:${dstPort})`, flags: { SYN: true }, seq: seqC, ack: 0, checkAcl: true });
    if (syn.aborted) {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: { ok: false, status: null, statusText: 'VPC Inbound Blocked (' + syn.aborted + ')', headers: {}, body: syn.aborted === 'nacl-in' ? 'Subnet NACL 인바운드 443이 차단되어 있습니다. Subnet NACL 장비를 클릭해 허용하세요.' : 'ALB Security Group 인바운드 443이 차단되어 있습니다. Public ALB 장비를 클릭해 허용하세요.', rttMs: 3000, provenance: 'simulated', browserPreview: { title: 'ERR_CONNECTION_TIMED_OUT (VPC 차단)', html: '<p class="mini-err">VPC NACL 또는 Security Group 인바운드 규칙에 의해 SYN 패킷이 DROP되었습니다.</p>', cookies: [], cache: 'none' } },
        deviceTablesAfter: devs
      };
    }
    seqC += 1;
    const synAck = albToClient({ phase: 'TCP', summary: 'TCP SYN-ACK 응답', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    if (synAck.aborted === 'nacl-out') {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'NACL Outbound Ephemeral Blocked (Timeout)',
          headers: {}, body: '요청(SYN)은 ALB에 도달했지만, NACL은 무상태(Stateless)이므로 아웃바운드 임시포트(1024-65535)를 열지 않으면 응답(SYN-ACK)이 서브넷 출구에서 DROP됩니다. Subnet NACL을 클릭해 "아웃바운드 임시포트 허용"을 켜 보세요.',
          rttMs: 3000, provenance: 'simulated',
          browserPreview: { title: 'Stateless NACL 응답 차단 (타임아웃)', html: '<p class="mini-err"><b>VPC 단골 장애</b>: NACL 인바운드 443은 열렸지만 아웃바운드 임시포트(1024-65535)가 닫혀 응답 패킷만 DROP되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    seqS += 1;
    clientToAlb({ phase: 'TCP', summary: 'TCP ACK (연결 확립)', flags: { ACK: true }, seq: seqC, ack: seqS });
  }

  // TLS 1.3
  if (https) {
    clientToAlb({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
    seqC += 64;
    if (!devs.alb.cfg.tlsValid) {
      albToClient({ phase: 'TLS', summary: 'TLS ServerHello + 만료 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: true }, status: 'reject' });
      return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: false, status: null, statusText: 'ERR_CERT_DATE_INVALID', headers: {}, body: 'Public ALB의 TLS 인증서가 만료되었습니다.', rttMs: 28, provenance: 'simulated' }, deviceTablesAfter: devs };
    }
    albToClient({ phase: 'TLS', summary: 'TLS 1.3 ServerHello + ACM 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: false } });
    seqS += 64;
  }

  // HTTP -> ALB -> Private API -> RDS
  const reqOut = clientToAlb({ phase: 'HTTP', summary: `${https ? 'HTTPS ' : 'HTTP '}${method} ${url.path}`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https });
  seqC += 120;

  if (!devs.vpc_api.cfg.sgAllowAlb8080 || !devs.vpc_api.cfg.healthy) {
    const errBody = JSON.stringify({ error: 'vpc_target_unreachable', message: 'Private API 서버 SG(:8080) 차단 또는 타깃 그룹 비정상 상태입니다.' }, null, 2);
    albToClient({ phase: 'HTTP', summary: 'Public ALB → HTTP 502/503 반환', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, status: 'reject', http: { isResponse: true, status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'application/json' }, body: errBody }, encryptedTls: https });
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: false, status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'application/json' }, body: errBody, rttMs: 36, provenance: 'simulated', browserPreview: { title: '503 Service Unavailable (Private Target)', html: '<p class="mini-err">Private API 서버의 SG(ALB→8080)가 차단되었거나 헬스체크 실패 상태입니다.</p>', cookies: [], cache: 'none' } }, deviceTablesAfter: devs };
  }

  const upHdrs = { ...reqHeaders, 'X-Forwarded-For': devs.client.ip };
  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'alb', to: 'vpc_api', status: 'modify', prevHop: reqOut.lastHop,
    summaryKo: 'Public ALB → Private API(10.20.2.11:8080): TLS 종료 후 Private Subnet으로 중계',
    actionLog: ['Public Subnet → Private Subnet 내부 VPC 라우팅', 'Private API Security Group(출처: ALB SG) TCP 8080 허용'],
    frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 49100, dstPort: 8080, seq: 3000, ack: 1, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: upHdrs, body } }
  });

  const resp = mockBackendResponse(method, url.path, upHdrs, body, devs.vpc_api);
  if (resp.needsDb && devs.rds.cfg.healthy) {
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'req', from: 'vpc_api', to: 'rds',
      summaryKo: 'Private API → Private RDS(10.20.2.20:5432): Private Subnet 내부 SQL 조회',
      actionLog: ['RDS Security Group(출처: API SG) TCP 5432 허용', resp.sql],
      frameSpec: { kind: 'tcp', dstMac: devs.rds.mac, srcMac: devs.vpc_api.mac, srcIp: devs.vpc_api.ip, dstIp: devs.rds.ip, ttl: 64, srcPort: 53200, dstPort: 5432, seq: 7000, ack: 9000, flags: { PSH: true, ACK: true }, sql: resp.sql }
    });
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'res', from: 'rds', to: 'vpc_api',
      summaryKo: 'Private RDS → Private API: SQL 조회 결과 반환',
      actionLog: ['Private Subnet 내부 DB 응답 완료'],
      frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.rds.mac, srcIp: devs.rds.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 5432, dstPort: 53200, seq: 9000, ack: 7060, flags: { PSH: true, ACK: true }, sql: 'ROW_RESULT OK (2 rows)' }
    });
  }

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'res', from: 'vpc_api', to: 'alb',
    summaryKo: `Private API → Public ALB: HTTP ${resp.status} ${resp.statusText} 응답`,
    actionLog: [`HTTP ${resp.status} ${resp.statusText}`],
    frameSpec: { kind: 'tcp', dstMac: devs.alb.mac, srcMac: devs.vpc_api.mac, srcIp: devs.vpc_api.ip, dstIp: devs.alb.ip, ttl: 64, srcPort: 8080, dstPort: 49100, seq: 1, ack: 3120, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body } }
  });

  const finalRes = albToClient({ phase: 'HTTP', summary: `HTTP ${resp.status} ${resp.statusText} 응답`, flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body }, encryptedTls: https });
  if (finalRes.aborted === 'nacl-out') {
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: false, status: null, statusText: 'NACL Outbound Ephemeral Blocked', headers: {}, body: 'Stateless NACL 아웃바운드 임시포트 차단으로 HTTP 응답이 DROP되었습니다.', rttMs: 3000, provenance: 'simulated' }, deviceTablesAfter: devs };
  }
  return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: resp.status >= 200 && resp.status < 400, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body, rttMs: 42, provenance: 'simulated', browserPreview: resp.preview || null }, deviceTablesAfter: devs };
}

async function runVlanDmzSimulation({ topology, devs, url, https, dstPort, method, reqHeaders, body, reqSpec, options }) {
  const codec = window.NA.codec;
  const hops = [];
  let frameSeq = 0;
  const sport = 53110;
  let seqC = 3000, seqS = 7000;

  function addHop({ frameId, phase, direction, from, to, summaryKo, actionLog, status = 'pass', frameSpec, prevHop }) {
    const built = codec.buildFrame(frameSpec);
    const ranges = codec.computeHopDiff(prevHop?.ranges || null, built.ranges);
    const decryptedRanges = built.decryptedRanges ? codec.computeHopDiff(prevHop?.decryptedRanges || prevHop?.ranges || null, built.decryptedRanges) : null;
    const hop = { hopIndex: hops.length, frameId, phase, direction, fromDevice: from, toDevice: to, summaryKo, actionLog: actionLog || [], status, provenance: { l2to6: 'model', l7: 'simulated' }, bytes: built.bytes, ranges, decryptedBytes: built.decryptedBytes || null, decryptedRanges };
    hops.push(hop);
    return hop;
  }

  function pcToDmz({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, checkPolicy = false }) {
    frameSeq++;
    const h1 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'office_pc', to: 'acc_sw',
      summaryKo: `사무실 PC(VLAN 10 Access) → L2 액세스 스위치: 태그 없는 일반 14B 이더넷 프레임 (${summary})`,
      actionLog: ['Access 포트 진입: 802.1Q VLAN 태그 없음 (Untagged)', `Dst MAC=${devs.core_l3.mac} (VLAN 10 기본 게이트웨이 SVI)`],
      frameSpec: { kind: 'tcp', dstMac: devs.core_l3.mac, srcMac: devs.office_pc.mac, srcIp: devs.office_pc.ip, dstIp: devs.dmz_srv.ip, ttl: 64, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkPolicy && !devs.acc_sw.cfg.trunkAllowVlan10) {
      h1.status = 'drop';
      h1.actionLog.push('차단! L2 스위치 Trunk 포트에 VLAN 10 허용이 빠져 프레임 DROP');
      return { aborted: 'trunk-v10' };
    }
    const h2 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'acc_sw', to: 'core_l3', status: 'modify', prevHop: h1,
      summaryKo: 'L2 액세스 스위치 → L3 코어 (Trunk): 4바이트 802.1Q VLAN 10 태그(0x8100 0x000a) 삽입!',
      actionLog: ['802.1Q 태그 삽입: TPID=0x8100, VID=10 (이더넷 헤더 14B → 18B)', '하단 Hex Dump 오프셋 12..16에서 81 00 00 0a 확인'],
      frameSpec: { kind: 'tcp', vlanId: 10, dstMac: devs.core_l3.mac, srcMac: devs.office_pc.mac, srcIp: devs.office_pc.ip, dstIp: devs.dmz_srv.ip, ttl: 64, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkPolicy && !devs.core_l3.cfg.interVlanEnabled) {
      h2.status = 'drop';
      h2.actionLog.push('차단! L3 코어 스위치의 Inter-VLAN 라우팅이 비활성화되어 VLAN 10 → 20 전달 불가');
      return { aborted: 'intervlan-off' };
    }
    const h3 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'core_l3', to: 'dmz_fw', status: 'modify', prevHop: h2,
      summaryKo: 'L3 코어 스위치 → DMZ 방화벽 (Trunk): Inter-VLAN 라우팅(VLAN 10 → VLAN 20, TTL -1)',
      actionLog: ['SVI 라우팅: 10.30.10.0/24 → 10.30.20.0/24', '802.1Q 태그 교체: VID 10 (0x000a) → VID 20 (0x0014)', 'TTL 64 → 63, L2 MAC 교체'],
      frameSpec: { kind: 'tcp', vlanId: 20, dstMac: devs.dmz_fw.mac, srcMac: devs.core_l3.mac, srcIp: devs.office_pc.ip, dstIp: devs.dmz_srv.ip, ttl: 63, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkPolicy && !devs.dmz_fw.cfg.allow443) {
      h3.status = 'drop';
      h3.actionLog.push('DMZ 방화벽 ACL 차단: VLAN 10 → VLAN 20 TCP 443 DROP');
      return { aborted: 'dmz-fw' };
    }
    const h4 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'dmz_fw', to: 'dmz_srv', status: 'modify', prevHop: h3,
      summaryKo: 'DMZ 방화벽 → 사내 API 서버 (VLAN 20 Access): 802.1Q 태그 제거 후 서버 전달',
      actionLog: ['DMZ ACL 허용', 'Access 포트 출구: 802.1Q 태그 제거 (18B → 14B Untagged)', 'TTL 63 → 62'],
      frameSpec: { kind: 'tcp', dstMac: devs.dmz_srv.mac, srcMac: devs.dmz_fw.mac, srcIp: devs.office_pc.ip, dstIp: devs.dmz_srv.ip, ttl: 62, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    return { lastHop: h4 };
  }

  function dmzToPc({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'dmz_srv', to: 'core_l3',
      summaryKo: `사내 API 서버(VLAN 20) → L3 코어: ${summary} (VID 20 태그)`,
      actionLog: ['VLAN 20 응답 송신 → SVI 게이트웨이(10.30.20.1)'],
      frameSpec: { kind: 'tcp', vlanId: 20, dstMac: devs.core_l3.mac, srcMac: devs.dmz_srv.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 64, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'core_l3', to: 'office_pc', status: 'modify', prevHop: r1,
      summaryKo: 'L3 코어 → 사무실 PC(VLAN 10): Inter-VLAN 역라우팅(VID 20 → Untagged) 및 TTL -1',
      actionLog: ['Inter-VLAN 역라우팅: VLAN 20 → VLAN 10', 'Access 출구 태그 제거 후 PC 전달 (TTL 64 → 63)'],
      frameSpec: { kind: 'tcp', dstMac: devs.office_pc.mac, srcMac: devs.core_l3.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 63, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
  }

  if (!options.useKeepAlive) {
    const syn = pcToDmz({ phase: 'TCP', summary: `TCP SYN (:${dstPort})`, flags: { SYN: true }, seq: seqC, ack: 0, checkPolicy: true });
    if (syn.aborted) {
      const msgMap = {
        'trunk-v10': 'L2 액세스 스위치 Trunk 포트에서 VLAN 10이 허용되지 않아 802.1Q 프레임이 L3 코어로 전달되지 못했습니다. L2 액세스 스위치를 클릭해 "Trunk VLAN 10 허용"을 켜 보세요.',
        'intervlan-off': 'L3 코어 스위치의 Inter-VLAN 라우팅이 꺼져 있어 VLAN 10과 VLAN 20 간 통신이 차단되었습니다.',
        'dmz-fw': 'DMZ 방화벽에서 VLAN 10 → VLAN 20 TCP 443 포트가 차단되었습니다.'
      };
      return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: false, status: null, statusText: 'VLAN/DMZ Path Blocked (' + syn.aborted + ')', headers: {}, body: msgMap[syn.aborted], rttMs: 3000, provenance: 'simulated', browserPreview: { title: 'VLAN/DMZ 통신 차단', html: `<p class="mini-err">${msgMap[syn.aborted]}</p>`, cookies: [], cache: 'none' } }, deviceTablesAfter: devs };
    }
    seqC += 1;
    dmzToPc({ phase: 'TCP', summary: 'TCP SYN-ACK', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    seqS += 1;
    pcToDmz({ phase: 'TCP', summary: 'TCP ACK', flags: { ACK: true }, seq: seqC, ack: seqS });
  }
  if (https) {
    pcToDmz({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
    seqC += 64;
    dmzToPc({ phase: 'TLS', summary: 'TLS 1.3 ServerHello + 사내 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: false } });
    seqS += 64;
  }
  pcToDmz({ phase: 'HTTP', summary: `${https ? 'HTTPS ' : 'HTTP '}${method} ${url.path}`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https });
  seqC += 120;
  const resp = mockBackendResponse(method, url.path, reqHeaders, body, devs.dmz_srv);
  dmzToPc({ phase: 'HTTP', summary: `HTTP ${resp.status} ${resp.statusText}`, flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body }, encryptedTls: https });
  return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, responseSummary: { ok: resp.status >= 200 && resp.status < 400, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body, rttMs: 9, provenance: 'simulated', browserPreview: resp.preview || null }, deviceTablesAfter: devs };
}

async function runSimulation({ topology, faultPreset, manualOverrides, reqSpec, options }) {
  const codec = window.NA.codec;
  const devs = buildDeviceState(topology, faultPreset, manualOverrides);
  const url = parseUrlSafe(reqSpec.url, options.https);
  const https = options.https && url.https;
  const dstPort = url.port || (https ? 443 : 80);
  const method = (reqSpec.method || 'GET').toUpperCase();
  const reqHeaders = { Host: url.host, ...parseHeadersText(reqSpec.headers) };
  if (reqSpec.origin) reqHeaders.Origin = reqSpec.origin;
  const body = (method === 'POST' || method === 'PUT') ? (reqSpec.body || '') : '';

  if (topology.id === 'cloud-vpc') {
    return runCloudVpcSimulation({ topology, devs, url, https, dstPort, method, reqHeaders, body, reqSpec, options });
  }
  if (topology.id === 'vlan-dmz') {
    return runVlanDmzSimulation({ topology, devs, url, https, dstPort, method, reqHeaders, body, reqSpec, options });
  }

  const hops = [];
  let frameSeq = 0;
  const clientSport = 51432;
  const natSport = devs.nat.cfg.natPortBase || 42000;
  let seqC = 1000;
  let seqS = 5000;
  let totalRtt = 0;

  function addHop({ frameId, phase, direction, from, to, summaryKo, actionLog, status = 'pass', provenance, frameSpec, prevHop }) {
    const built = codec.buildFrame(frameSpec);
    const ranges = codec.computeHopDiff(prevHop?.ranges || null, built.ranges);
    const decryptedRanges = built.decryptedRanges
      ? codec.computeHopDiff(prevHop?.decryptedRanges || prevHop?.ranges || null, built.decryptedRanges)
      : null;
    const hop = {
      hopIndex: hops.length,
      frameId,
      phase,
      direction,
      fromDevice: from,
      toDevice: to,
      summaryKo,
      actionLog: actionLog || [],
      status,
      provenance: provenance || { l2to6: 'model', l7: 'simulated' },
      bytes: built.bytes,
      ranges,
      decryptedBytes: built.decryptedBytes || null,
      decryptedRanges
    };
    hops.push(hop);
    return hop;
  }

  // Optional real fetch() execution when requested in REST tab
  let liveResult = null;
  if (options.liveFetch) {
    const t0 = performance.now();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const fetchHeaders = {};
      for (const [k, v] of Object.entries(parseHeadersText(reqSpec.headers))) {
        if (k.toLowerCase() !== 'host') fetchHeaders[k] = v;
      }
      const res = await fetch(url.href, {
        method,
        headers: fetchHeaders,
        body: (method === 'POST' || method === 'PUT') && body ? body : undefined,
        signal: ctrl.signal
      });
      const resHeaders = {};
      res.headers.forEach((val, key) => { resHeaders[key] = val; });
      const text = await res.text();
      liveResult = {
        ok: true,
        status: res.status,
        statusText: res.statusText || 'OK',
        headers: resHeaders,
        body: text.slice(0, 1200),
        rttMs: Math.max(1, Math.round(performance.now() - t0))
      };
    } catch (err) {
      liveResult = {
        ok: false,
        corsBlocked: true,
        errorMessage: String(err?.message || err),
        rttMs: Math.max(1, Math.round(performance.now() - t0))
      };
    } finally {
      clearTimeout(timer);
    }
  }

  // Stage 1: L2 ARP (when ARP cache is disabled)
  if (!options.useArpCache) {
    frameSeq++;
    const arpReq1 = addHop({
      frameId: frameSeq, phase: 'ARP', direction: 'req', from: 'pc', to: 'sw',
      summaryKo: 'PC가 기본 게이트웨이(192.168.1.1)의 MAC을 몰라 ARP Request를 브로드캐스트합니다.',
      actionLog: ['PC ARP 캐시 미스 → Dst MAC ff:ff:ff:ff:ff:ff 브로드캐스트 생성'],
      frameSpec: {
        kind: 'arp', dstMac: 'ff:ff:ff:ff:ff:ff', srcMac: devs.pc.mac,
        arp: { oper: 1, sha: devs.pc.mac, spa: devs.pc.ip, tha: '00:00:00:00:00:00', tpa: devs.nat.ip }
      }
    });
    addHop({
      frameId: frameSeq, phase: 'ARP', direction: 'req', from: 'sw', to: 'nat',
      summaryKo: 'L2 스위치가 브로드캐스트 프레임을 모든 포트로 플러딩하고 PC MAC을 학습합니다.',
      actionLog: ['L2 스위치 MAC 테이블 학습: ' + devs.pc.mac + ' → Port 1', '브로드캐스트 플러딩 → Port 24 (NAT 라우터)'],
      prevHop: arpReq1,
      frameSpec: {
        kind: 'arp', dstMac: 'ff:ff:ff:ff:ff:ff', srcMac: devs.pc.mac,
        arp: { oper: 1, sha: devs.pc.mac, spa: devs.pc.ip, tha: '00:00:00:00:00:00', tpa: devs.nat.ip }
      }
    });
    if (!devs.nat.cfg.arpRespond) {
      hops[hops.length - 1].status = 'drop';
      hops[hops.length - 1].actionLog.push('장애: 게이트웨이(192.168.1.1)가 ARP 요청에 응답하지 않아 L2 프레임 완성 실패');
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'L2 ARP Timeout (No Route to Host)',
          headers: {}, body: '게이트웨이(192.168.1.1)의 MAC 주소를 알아내지 못해 L3 패킷을 내보낼 수 없습니다. L3 NAT 라우터 설정에서 "ARP 응답 허용"을 켜 보세요.',
          rttMs: 0, provenance: 'simulated',
          browserPreview: { title: '네트워크 연결 불가 (ARP 실패)', html: '<p class="mini-err">기본 게이트웨이(192.168.1.1)가 ARP 요청에 응답하지 않습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    frameSeq++;
    const arpRep1 = addHop({
      frameId: frameSeq, phase: 'ARP', direction: 'res', from: 'nat', to: 'sw',
      summaryKo: 'L3 NAT 라우터가 자신의 LAN MAC(02:aa:bb:00:01:01)을 유니캐스트 ARP Reply로 회신합니다.',
      actionLog: ['Target IP(192.168.1.1) 일치 → ARP Reply 유니캐스트 응답'],
      frameSpec: {
        kind: 'arp', dstMac: devs.pc.mac, srcMac: devs.nat.mac,
        arp: { oper: 2, sha: devs.nat.mac, spa: devs.nat.ip, tha: devs.pc.mac, tpa: devs.pc.ip }
      }
    });
    addHop({
      frameId: frameSeq, phase: 'ARP', direction: 'res', from: 'sw', to: 'pc',
      summaryKo: 'L2 스위치가 MAC 테이블을 보고 PC 포트로만 ARP Reply를 전달합니다.',
      actionLog: ['PC ARP 캐시 갱신: 192.168.1.1 → ' + devs.nat.mac],
      prevHop: arpRep1,
      frameSpec: {
        kind: 'arp', dstMac: devs.pc.mac, srcMac: devs.nat.mac,
        arp: { oper: 2, sha: devs.nat.mac, spa: devs.nat.ip, tha: devs.pc.mac, tpa: devs.pc.ip }
      }
    });
    totalRtt += 2;
  }

  // Stage 2: DNS Resolution (when DNS cache is disabled)
  let resolvedIp = devs.dns.cfg.records?.[url.host] || (options.liveFetch ? '203.0.113.10' : null);
  if (!options.useDnsCache) {
    frameSeq++;
    const initTtl = Number(devs.pc.cfg.initialTtl) || 64;
    const dns1 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'pc', to: 'nat',
      summaryKo: `PC가 재귀 DNS(${devs.dns.ip}:53)에 ${url.host} A 레코드를 질의합니다.`,
      actionLog: ['UDP 53 DNS Query 생성', 'L2 Dst MAC = 게이트웨이(' + devs.nat.mac + ')'],
      frameSpec: { kind: 'dns', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: devs.dns.ip, ttl: initTtl, srcPort: 54053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });
    if (initTtl <= 1) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'nat', to: 'pc', status: 'reject',
        summaryKo: 'L3 NAT 라우터에서 IPv4 TTL이 1→0이 되어 패킷을 폐기하고 ICMP Time Exceeded를 반환합니다.',
        actionLog: ['TTL 만료 (1 → 0) · 패킷 폐기', 'ICMP Type 11 Code 0 (Time Exceeded) 반환'],
        frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.nat.ip, dstIp: devs.pc.ip, ttl: 64, icmp: { type: 11, code: 0, info: 'TTL=0 at ' + devs.nat.ip } }
      });
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)',
          headers: {}, body: '클라이언트 초기 IP TTL이 1이어서 첫 L3 라우터에서 TTL=0으로 폐기되었습니다. 클라이언트 PC 설정에서 초기 TTL을 64로 복구해 보세요.',
          rttMs: 4, provenance: 'simulated',
          browserPreview: { title: '경로 도달 실패 (TTL 만료)', html: '<p class="mini-err">라우터(192.168.1.1)에서 ICMP Time Exceeded (Type 11)가 반환되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    const dns2 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'nat', to: 'inet', status: 'modify',
      summaryKo: 'L3 NAT 라우터가 SNAT(198.51.100.25) 변환과 TTL -1 후 ISP 라우터로 전달합니다.',
      actionLog: [`SNAT: ${devs.pc.ip}:54053 → ${devs.nat.wanIp}:42053`, `TTL ${initTtl} → ${initTtl - 1}, IPv4 체크섬 재계산`],
      prevHop: dns1,
      frameSpec: { kind: 'dns', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: devs.dns.ip, ttl: initTtl - 1, srcPort: 42053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });
    addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'inet', to: 'dns', status: 'modify',
      summaryKo: '인터넷 라우터가 재귀 DNS 서버로 UDP 53 질의를 전달합니다.',
      actionLog: [`TTL ${initTtl - 1} → ${initTtl - 2}`, 'L2 MAC 교체 → 재귀 DNS 서버'],
      prevHop: dns2,
      frameSpec: { kind: 'dns', dstMac: devs.dns.mac, srcMac: devs.inet.mac, srcIp: devs.nat.wanIp, dstIp: devs.dns.ip, ttl: initTtl - 2, srcPort: 42053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });

    const dnsOk = Boolean(resolvedIp);
    frameSeq++;
    const dnsRes1 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'dns', to: 'nat', status: dnsOk ? 'pass' : 'reject',
      summaryKo: dnsOk ? `재귀 DNS가 ${url.host} → ${resolvedIp} (A 레코드)를 반환합니다.` : `재귀 DNS에 ${url.host} 레코드가 없어 NXDOMAIN(RCODE 3)을 반환합니다.`,
      actionLog: [dnsOk ? `Answer RR: ${url.host} IN A ${resolvedIp} (TTL 300)` : 'RCODE=3 NXDOMAIN (도메인 없음)'],
      frameSpec: { kind: 'dns', dstMac: devs.nat.wanMac, srcMac: devs.dns.mac, srcIp: devs.dns.ip, dstIp: devs.nat.wanIp, ttl: 63, srcPort: 53, dstPort: 42053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'nat', to: 'pc', status: dnsOk ? 'modify' : 'reject',
      summaryKo: 'NAT 라우터가 응답 목적지를 PC 사설 IP(192.168.1.10)로 역변환해 전달합니다.',
      actionLog: [`DNAT 역변환: ${devs.nat.wanIp}:42053 → ${devs.pc.ip}:54053`],
      prevHop: dnsRes1,
      frameSpec: { kind: 'dns', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.dns.ip, dstIp: devs.pc.ip, ttl: 62, srcPort: 53, dstPort: 54053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    totalRtt += 14;
    if (!dnsOk) {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'DNS_PROBE_FINISHED_NXDOMAIN',
          headers: {}, body: `재귀 DNS 서버(${devs.dns.ip})에 ${url.host}의 A 레코드가 등록되어 있지 않습니다. DNS 장비를 클릭해 A 레코드를 복구해 보세요.`,
          rttMs: totalRtt, provenance: 'simulated',
          browserPreview: { title: '사이트에 연결할 수 없음 (NXDOMAIN)', html: `<p class="mini-err"><b>${url.host}</b>의 서버 IP 주소를 찾을 수 없습니다. (DNS RCODE 3)</p>`, cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
  } else {
    resolvedIp = resolvedIp || '203.0.113.10';
  }

  // Helper: traverse Client -> SW -> NAT -> INET -> FW -> Proxy for an outbound TCP packet
  function emitClientToProxy({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, provenance, checkFw = false }) {
    frameSeq++;
    const initTtl = Number(devs.pc.cfg.initialTtl) || 64;
    const h1 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'pc', to: 'sw', provenance,
      summaryKo: `PC → L2 스위치: ${summary}`,
      actionLog: [`L2 Dst MAC=${devs.nat.mac} (게이트웨이)`, `L3 ${devs.pc.ip} → ${resolvedIp} (TTL ${initTtl})`],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    const h2 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'sw', to: 'nat', provenance, prevHop: h1,
      summaryKo: `L2 스위치 → NAT 라우터: MAC 테이블을 보고 헤더 변경 없이 전달합니다.`,
      actionLog: ['L2 스위치 통과: MAC·IP·TTL 모두 변경 없음'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (initTtl <= 1) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'nat', to: 'pc', status: 'reject',
        summaryKo: 'L3 NAT 라우터에서 IPv4 TTL이 1→0으로 만료되어 패킷을 폐기하고 ICMP Time Exceeded를 반환합니다.',
        actionLog: ['TTL 만료 (1 → 0) · 무한 루프 방지 폐기', 'ICMP Type 11 (Time Exceeded) 반환'],
        frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.nat.ip, dstIp: devs.pc.ip, ttl: 64, icmp: { type: 11, code: 0, info: 'TTL=0 at ' + devs.nat.ip } }
      });
      return { aborted: 'ttl' };
    }
    const h3 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'nat', to: 'inet', status: 'modify', provenance, prevHop: h2,
      summaryKo: `L3 NAT 라우터 → 인터넷 라우터: SNAT(${devs.nat.wanIp}:${natSport}) 변환 및 TTL -1 적용`,
      actionLog: [`NAPT 매핑: ${devs.pc.ip}:${clientSport} → ${devs.nat.wanIp}:${natSport}`, `TTL ${initTtl} → ${initTtl - 1}, L2 MAC 교체`],
      frameSpec: { kind: 'tcp', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 1, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    const h4 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'inet', to: 'fw', status: 'modify', provenance, prevHop: h3,
      summaryKo: `인터넷 라우터 → 경계 방화벽: LPM 경로 선택 후 TTL -1 적용`,
      actionLog: [`라우팅 일치: 203.0.113.0/24 → ${devs.fw.ip}`, `TTL ${initTtl - 1} → ${initTtl - 2}`],
      frameSpec: { kind: 'tcp', dstMac: devs.fw.mac, srcMac: devs.inet.egressMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 2, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });

    if (checkFw) {
      const allowed = dstPort === 443 ? devs.fw.cfg.allow443 : dstPort === 80 ? devs.fw.cfg.allow80 : true;
      if (!allowed) {
        const action = devs.fw.cfg.blockAction || 'DROP';
        h4.status = action === 'DROP' ? 'drop' : 'reject';
        h4.actionLog.push(`방화벽 ACL 차단: TCP ${dstPort} 규칙 거부 (${action})`);
        if (action === 'REJECT') {
          frameSeq++;
          addHop({
            frameId: frameSeq, phase: 'TCP', direction: 'res', from: 'fw', to: 'pc', status: 'reject',
            summaryKo: `방화벽이 REJECT 정책에 따라 즉시 TCP RST 패킷을 돌려보냅니다 (Connection refused).`,
            actionLog: ['방화벽 REJECT → TCP RST, ACK 즉시 회신'],
            frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 62, srcPort: dstPort, dstPort: clientSport, seq: 0, ack: seq + 1, flags: { RST: true, ACK: true } }
          });
        }
        return { aborted: 'fw', action };
      }
    }

    const h5 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'fw', to: 'proxy', status: 'modify', provenance, prevHop: h4,
      summaryKo: `경계 방화벽 → L7 프록시: TCP ${dstPort} 허용 + DMZ DNAT(${devs.proxy.ip})`,
      actionLog: [`방화벽 ACL 통과(TCP ${dstPort})`, `DNAT: ${resolvedIp} → ${devs.proxy.ip}`, `TTL ${initTtl - 2} → ${initTtl - 3}`],
      frameSpec: { kind: 'tcp', dstMac: devs.proxy.mac, srcMac: devs.fw.dmzMac, srcIp: devs.nat.wanIp, dstIp: devs.proxy.ip, ttl: initTtl - 3, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    return { lastHop: h5 };
  }

  function emitProxyToClient({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, provenance, status = 'pass' }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'proxy', to: 'fw', status, provenance,
      summaryKo: `L7 프록시 → 방화벽: ${summary}`,
      actionLog: [encryptedTls ? '외부 TLS 세션 키로 응답 암호화' : '평문 응답 송신'],
      frameSpec: { kind: 'tcp', dstMac: devs.fw.dmzMac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: devs.nat.wanIp, ttl: 64, srcPort: dstPort, dstPort: natSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r2 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'fw', to: 'nat', status: status === 'pass' ? 'modify' : status, provenance, prevHop: r1,
      summaryKo: '방화벽 → NAT 라우터: 상태 테이블 역변환(Src IP → 공인 VIP 203.0.113.10)',
      actionLog: [`conntrack 역변환: ${devs.proxy.ip} → ${resolvedIp}`, 'TTL 64 → 62'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.wanMac, srcMac: devs.inet.mac, srcIp: resolvedIp, dstIp: devs.nat.wanIp, ttl: 62, srcPort: dstPort, dstPort: natSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    return addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'nat', to: 'pc', status: status === 'pass' ? 'modify' : status, provenance, prevHop: r2,
      summaryKo: 'NAT 라우터 → 클라이언트 PC: NAPT 역변환 후 PC로 전달 완료',
      actionLog: [`NAPT 역변환: ${devs.nat.wanIp}:${natSport} → ${devs.pc.ip}:${clientSport}`, 'TTL 62 → 61'],
      frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 61, srcPort: dstPort, dstPort: clientSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
  }

  // Stage 3: TCP 3-Way Handshake
  if (!options.useKeepAlive) {
    const synRes = emitClientToProxy({ phase: 'TCP', summary: `TCP SYN (포트 ${dstPort} 연결 요청)`, flags: { SYN: true }, seq: seqC, ack: 0, checkFw: true });
    if (synRes.aborted === 'ttl') {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)',
          headers: {}, body: '클라이언트 초기 IP TTL이 1이어서 첫 L3 라우터에서 TTL=0으로 폐기되었습니다. 클라이언트 PC 설정에서 초기 TTL을 64로 복구해 보세요.',
          rttMs: totalRtt + 4, provenance: 'simulated',
          browserPreview: { title: '경로 도달 실패 (TTL 만료)', html: '<p class="mini-err">라우터(192.168.1.1)에서 ICMP Time Exceeded (Type 11)가 반환되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    if (synRes.aborted === 'fw') {
      const isDrop = synRes.action === 'DROP';
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: isDrop ? 'Connection timed out (Firewall DROP)' : 'Connection refused (TCP RST)',
          headers: {}, body: isDrop ? `경계 방화벽이 TCP ${dstPort} 패킷을 응답 없이 DROP하여 클라이언트가 타임아웃되었습니다. 경계 방화벽을 클릭해 TCP ${dstPort} 허용을 켜거나 REJECT와 비교해 보세요.` : `경계 방화벽이 TCP ${dstPort}에 대해 즉시 TCP RST(REJECT)를 돌려보냈습니다.`,
          rttMs: isDrop ? 3000 : 18, provenance: 'simulated',
          browserPreview: { title: isDrop ? 'ERR_CONNECTION_TIMED_OUT' : 'ERR_CONNECTION_REFUSED', html: `<p class="mini-err">경계 방화벽에서 TCP ${dstPort} 포트가 <b>${synRes.action}</b> 처리되었습니다.</p>`, cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    seqC += 1;
    emitProxyToClient({ phase: 'TCP', summary: 'TCP SYN-ACK (연결 수락 · 서버 ISN 응답)', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    seqS += 1;
    emitClientToProxy({ phase: 'TCP', summary: 'TCP ACK (3-Way Handshake 완료 · ESTABLISHED)', flags: { ACK: true }, seq: seqC, ack: seqS });
    totalRtt += 18;
  }

  // Stage 4: TLS 1.3 Handshake
  if (https) {
    const ch = emitClientToProxy({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
    if (ch.aborted === 'ttl') {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: { ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)', headers: {}, body: 'TTL=1 설정으로 첫 라우터에서 폐기되었습니다.', rttMs: totalRtt + 4, provenance: 'simulated' },
        deviceTablesAfter: devs
      };
    }
    seqC += 64;
    if (!devs.proxy.cfg.tlsValid) {
      emitProxyToClient({ phase: 'TLS', summary: 'TLS ServerHello + 만료된 인증서 전달', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: devs.proxy.cfg.tlsCertCn, expired: true }, status: 'reject' });
      emitClientToProxy({ phase: 'TLS', summary: 'TLS Fatal Alert: certificate_expired (연결 즉시 중단)', flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS + 64, tlsHandshake: { kind: 'alert' } });
      hops[hops.length - 1].status = 'reject';
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'ERR_CERT_DATE_INVALID (TLS Alert 45)',
          headers: {}, body: 'L7 프록시의 TLS 인증서가 만료되어 브라우저가 certificate_expired Alert를 보내고 HTTP 요청을 전송하지 않았습니다. L7 프록시를 클릭해 "TLS 인증서 유효"를 켜 보세요.',
          rttMs: totalRtt + 20, provenance: 'simulated',
          browserPreview: { title: '연결이 비공개로 설정되어 있지 않습니다', html: '<p class="mini-err"><b>ERR_CERT_DATE_INVALID</b>: 서버 TLS 인증서가 만료되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    emitProxyToClient({ phase: 'TLS', summary: `TLS 1.3 ServerHello + 유효 인증서(CN=${devs.proxy.cfg.tlsCertCn})`, flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: devs.proxy.cfg.tlsCertCn, expired: false } });
    seqS += 64;
    emitClientToProxy({ phase: 'TLS', summary: 'TLS 1.3 Finished (암호화 채널 수립 완료)', flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'finished' } });
    seqC += 32;
    totalRtt += 20;
  }

  // Stage 5: HTTP Request / Response (Live fetch OR Built-in Mock Backend)
  const reqProvenance = options.liveFetch ? { l2to6: 'model', l7: liveResult?.corsBlocked ? 'cors-blocked' : 'live-fetch' } : { l2to6: 'model', l7: 'simulated' };
  const httpReqOut = emitClientToProxy({
    phase: 'HTTP',
    summary: `${https ? 'HTTPS(암호화) ' : 'HTTP '}${method} ${url.path}`,
    flags: { PSH: true, ACK: true },
    seq: seqC,
    ack: seqS,
    http: { isResponse: false, method, path: url.path, headers: reqHeaders, body },
    encryptedTls: https,
    provenance: reqProvenance
  });
  if (httpReqOut.aborted === 'ttl') {
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
      responseSummary: { ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)', headers: {}, body: '클라이언트 초기 TTL이 1이어서 첫 라우터에서 폐기되었습니다.', rttMs: totalRtt + 4, provenance: 'simulated' },
      deviceTablesAfter: devs
    };
  }
  seqC += 120;

  // Live fetch mode path
  if (options.liveFetch && liveResult) {
    if (liveResult.corsBlocked) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'CORS', direction: 'res', from: 'proxy', to: 'pc', status: 'reject',
        provenance: { l2to6: 'model', l7: 'cors-blocked' },
        summaryKo: '실제 브라우저 fetch()가 CORS 정책(Access-Control-Allow-Origin 누락) 또는 네트워크 제약으로 차단되었습니다.',
        actionLog: ['실제 호출 URL: ' + url.href, '오류: ' + liveResult.errorMessage, '해결: 대상 서버에 Access-Control-Allow-Origin 헤더를 추가하거나 내장 모의 서버로 테스트하세요.'],
        frameSpec: {
          kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 61, srcPort: dstPort, dstPort: clientSport, seq: seqS, ack: seqC, flags: { PSH: true, ACK: true },
          http: { isResponse: true, status: 0, statusText: 'CORS Blocked by Browser', headers: { 'X-Atlas-Note': 'Missing Access-Control-Allow-Origin', 'Requested-URL': url.href }, body: JSON.stringify({ error: 'CORS_BLOCKED', detail: liveResult.errorMessage }, null, 2) }
        }
      });
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
        responseSummary: {
          ok: false, status: null, statusText: 'CORS Blocked (Browser Policy)',
          headers: {}, body: `실제 URL(${url.href}) 호출이 브라우저 CORS 정책 또는 네트워크 오류로 차단되었습니다.\n오류: ${liveResult.errorMessage}\n\nCORS가 허용된 API(예: jsonplaceholder.typicode.com)나 내장 모의 서버(shop.example.test)로 비교해 보세요.`,
          rttMs: liveResult.rttMs, provenance: 'cors-blocked'
        },
        deviceTablesAfter: devs
      };
    }

    emitProxyToClient({
      phase: 'HTTP',
      summary: `[실제 HTTP 응답] ${liveResult.status} ${liveResult.statusText} (${liveResult.rttMs}ms)`,
      flags: { PSH: true, ACK: true },
      seq: seqS,
      ack: seqC,
      http: { isResponse: true, status: liveResult.status, statusText: liveResult.statusText, headers: liveResult.headers, body: liveResult.body },
      encryptedTls: https,
      provenance: { l2to6: 'model', l7: 'live-fetch' }
    });
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
      responseSummary: {
        ok: liveResult.status >= 200 && liveResult.status < 400,
        status: liveResult.status,
        statusText: liveResult.statusText,
        headers: liveResult.headers,
        body: liveResult.body,
        rttMs: liveResult.rttMs,
        provenance: 'live-fetch'
      },
      deviceTablesAfter: devs
    };
  }

  // Built-in backend path: L7 Proxy healthcheck -> API #1/#2 -> DB
  const healthyApis = [devs.api1, devs.api2].filter(d => d.cfg.healthy);
  if (!healthyApis.length) {
    const errBody = JSON.stringify({ error: 'service_unavailable', message: 'L7 LB 뒤의 정상 API 백엔드가 0대입니다.' }, null, 2);
    emitProxyToClient({
      phase: 'HTTP', summary: 'L7 프록시: 정상 백엔드 없음 → HTTP 503 Service Unavailable 반환',
      flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, status: 'reject',
      http: { isResponse: true, status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'application/json', Server: 'AtlasProxy/1.0' }, body: errBody },
      encryptedTls: https
    });
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
      responseSummary: {
        ok: false, status: 503, statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'application/json' }, body: errBody, rttMs: totalRtt + 12, provenance: 'simulated',
        browserPreview: { title: '503 Service Unavailable', html: '<p class="mini-err">L7 프록시 뒤의 API 서버 #1·#2가 모두 비정상(Down) 상태입니다. API 서버를 클릭해 정상으로 복구해 보세요.</p>', cookies: [], cache: 'no-store' }
      },
      deviceTablesAfter: devs
    };
  }

  const targetApi = healthyApis[0];
  const upstreamHeaders = { ...reqHeaders };
  if (devs.proxy.cfg.addXff) upstreamHeaders['X-Forwarded-For'] = devs.nat.wanIp;
  const internalTls = Boolean(devs.proxy.cfg.internalMtls);

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'proxy', to: targetApi.id, status: 'modify',
    prevHop: httpReqOut.lastHop,
    summaryKo: `L7 프록시 → ${targetApi.name}: ${internalTls ? '내부 mTLS 재암호화' : 'TLS 종료 후 평문 HTTP'} + X-Forwarded-For 전달`,
    actionLog: [
      https ? (internalTls ? '외부 TLS 종료 → 내부 mTLS 재암호화' : '외부 TLS 종료(Termination) → 평문 HTTP 복원') : 'HTTP 평문 중계',
      devs.proxy.cfg.addXff ? `헤더 추가: X-Forwarded-For: ${devs.nat.wanIp}` : 'X-Forwarded-For 비활성',
      `헬스체크 통과 백엔드 선택: ${targetApi.name} (${targetApi.ip}:8080)`
    ],
    frameSpec: {
      kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: targetApi.ip, ttl: 64,
      srcPort: 48200, dstPort: 8080, seq: 3000, ack: 1, flags: { PSH: true, ACK: true },
      http: { isResponse: false, method, path: url.path, headers: upstreamHeaders, body },
      encryptedTls: internalTls, tlsSeed: 0x33
    }
  });

  const resp = mockBackendResponse(method, url.path, upstreamHeaders, body, targetApi);
  if (resp.needsDb && devs.db.cfg.healthy) {
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'req', from: targetApi.id, to: 'db',
      summaryKo: `${targetApi.name} → PostgreSQL DB(:5432): 내부망 SQL 질의 전송`,
      actionLog: ['내부 앱→DB 서브넷 통신 (외부 인터넷 접근 불가)', resp.sql],
      frameSpec: { kind: 'tcp', dstMac: devs.db.mac, srcMac: targetApi.mac, srcIp: targetApi.ip, dstIp: devs.db.ip, ttl: 64, srcPort: 52100, dstPort: 5432, seq: 7000, ack: 9000, flags: { PSH: true, ACK: true }, sql: resp.sql }
    });
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'res', from: 'db', to: targetApi.id,
      summaryKo: `PostgreSQL DB → ${targetApi.name}: SQL 조회 결과 반환`,
      actionLog: ['SQL 실행 완료 · 결과 행 반환'],
      frameSpec: { kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.db.mac, srcIp: devs.db.ip, dstIp: targetApi.ip, ttl: 64, srcPort: 5432, dstPort: 52100, seq: 9000, ack: 7060, flags: { PSH: true, ACK: true }, sql: 'ROW_RESULT OK (2 rows)' }
    });
    totalRtt += 8;
  }

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'res', from: targetApi.id, to: 'proxy',
    summaryKo: `${targetApi.name} → L7 프록시: HTTP ${resp.status} ${resp.statusText} 응답 반환`,
    actionLog: [`HTTP ${resp.status} ${resp.statusText}`, resp.headers['Access-Control-Allow-Origin'] ? `CORS 허용: ${resp.headers['Access-Control-Allow-Origin']}` : 'CORS 허용 헤더 없음'],
    frameSpec: {
      kind: 'tcp', dstMac: devs.proxy.mac, srcMac: targetApi.mac, srcIp: targetApi.ip, dstIp: devs.proxy.ip, ttl: 64,
      srcPort: 8080, dstPort: 48200, seq: 1, ack: 3120, flags: { PSH: true, ACK: true },
      http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body },
      encryptedTls: internalTls, tlsSeed: 0x37
    }
  });

  const finalResHop = emitProxyToClient({
    phase: 'HTTP',
    summary: `HTTP ${resp.status} ${resp.statusText} 응답 반환`,
    flags: { PSH: true, ACK: true },
    seq: seqS,
    ack: seqC,
    http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body },
    encryptedTls: https
  });
  totalRtt += 16;

  // Check simulated CORS block when cross-origin Origin header is present and ACAO missing
  const originHdr = Object.entries(reqHeaders).find(([k]) => k.toLowerCase() === 'origin')?.[1];
  const acao = resp.headers['Access-Control-Allow-Origin'];
  if (originHdr && originHdr !== `${url.protocol}//${url.host}` && (!acao || (acao !== '*' && acao !== originHdr))) {
    finalResHop.status = 'reject';
    finalResHop.phase = 'CORS';
    finalResHop.provenance = { l2to6: 'model', l7: 'cors-blocked' };
    finalResHop.summaryKo = `브라우저 CORS 차단: 서버 응답에 Access-Control-Allow-Origin 헤더가 없어 JS 읽기가 거부되었습니다.`;
    finalResHop.actionLog.push(`요청 Origin: ${originHdr}`, '서버 응답은 PC에 도착했지만 브라우저 보안 엔진이 L7에서 차단함');
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops,
      responseSummary: {
        ok: false, status: resp.status, statusText: 'CORS Blocked by Browser (HTTP ' + resp.status + ' 수신 후 차단)',
        headers: resp.headers, body: `요청 Origin(${originHdr})과 서버 출처가 다른데 응답에 Access-Control-Allow-Origin 헤더가 없어 브라우저가 JS 접근을 차단했습니다. API 서버를 클릭해 CORS 허용을 "*"로 복구해 보세요.`,
        rttMs: totalRtt, provenance: 'cors-blocked',
        browserPreview: { title: 'CORS Policy Blocked', html: `<p class="mini-err">브라우저가 <code>${originHdr}</code>의 교차 출처 응답 읽기를 차단했습니다.</p>`, cookies: [], cache: 'none' }
      },
      deviceTablesAfter: devs
    };
  }

  // Stage 6: TCP FIN when Keep-Alive is disabled
  if (!options.useKeepAlive) {
    emitClientToProxy({ phase: 'TCP', summary: 'TCP FIN, ACK (연결 정상 종료 요청)', flags: { FIN: true, ACK: true }, seq: seqC, ack: seqS + 120 });
    emitProxyToClient({ phase: 'TCP', summary: 'TCP FIN, ACK (종료 수락 · TIME_WAIT)', flags: { FIN: true, ACK: true }, seq: seqS + 120, ack: seqC + 1 });
  }

  return {
    topologyId: topology.id,
    mode: reqSpec.tab,
    requestSpec: reqSpec,
    hops,
    responseSummary: {
      ok: resp.status >= 200 && resp.status < 400,
      status: resp.status,
      statusText: resp.statusText,
      headers: resp.headers,
      body: resp.body,
      rttMs: totalRtt,
      provenance: 'simulated',
      browserPreview: resp.preview || null
    },
    deviceTablesAfter: devs
  };
}

window.NA = window.NA || {};
window.NA.simEngine = { buildDeviceState, runSimulation, parseUrlSafe };
})();
