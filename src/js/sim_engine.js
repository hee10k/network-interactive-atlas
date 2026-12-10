(function(){
'use strict';

let rrCounter = 0;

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
    const normalized = rawUrl.includes('://') ? rawUrl : (fallbackHttps ? 'https://' : 'http://') + rawUrl;
    const u = new URL(normalized);
    return {
      href: u.href,
      protocol: u.protocol,
      https: u.protocol === 'https:',
      host: u.hostname,
      explicitPort: Boolean(u.port),
      port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
      path: (u.pathname || '/') + (u.search || '')
    };
  } catch {
    return {
      href: 'https://shop.example.test/products',
      protocol: 'https:',
      https: true,
      host: 'shop.example.test',
      explicitPort: false,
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
  const runtimeTables = {
    naclRules: [
      { dir: 'Inbound #100', proto: `TCP ${dstPort}`, cidr: '0.0.0.0/0', action: devs.nacl.cfg.allowInbound443 ? 'ALLOW' : 'DENY' },
      { dir: 'Outbound #100', proto: 'TCP 1024-65535', cidr: '0.0.0.0/0', action: devs.nacl.cfg.allowEphemeralOutbound ? 'ALLOW' : 'DENY' }
    ],
    conntrack: [],
    natTable: []
  };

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
      actionLog: [`공인 ALB 주소 203.0.113.10:${dstPort}로 진입 (TTL 64)`],
      frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.client.mac, srcIp: devs.client.ip, dstIp: devs.igw.ip, ttl: 64, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    const h2 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'igw', to: 'nacl', status: 'modify', prevHop: h1,
      summaryKo: `IGW → Subnet NACL: 1:1 NAT (203.0.113.10 → ${devs.alb.ip}) 후 서브넷 인바운드 검사`,
      actionLog: [`IGW 1:1 공인↔사설 매핑: 203.0.113.10 → ${devs.alb.ip}`, 'TTL 64 → 63 (L3 게이트웨이 1홉)'],
      frameSpec: { kind: 'tcp', dstMac: devs.alb.mac, srcMac: devs.igw.mac, srcIp: devs.client.ip, dstIp: devs.alb.ip, ttl: 63, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkAcl && !devs.nacl.cfg.allowInbound443) {
      h2.status = 'drop';
      h2.actionLog.push(`Subnet NACL 인바운드 차단: TCP ${dstPort} 규칙 DENY → 패킷 DROP`);
      return { aborted: 'nacl-in' };
    }
    // Subnet NACL is a transparent L4 Stateless filter (does NOT decrement TTL or rewrite L2 MAC)
    const h3 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'nacl', to: 'alb', status: 'pass', prevHop: h2,
      summaryKo: 'Subnet NACL → Public ALB: Stateless NACL 통과(TTL 불변) 후 ALB Security Group 검사',
      actionLog: [`NACL 인바운드 ALLOW (L4 투명 필터: TTL 63 유지)`, devs.alb.cfg.sgAllow443 ? `ALB Security Group(Stateful) TCP ${dstPort} 허용` : `ALB Security Group TCP ${dstPort} 차단(DROP)`],
      frameSpec: { kind: 'tcp', dstMac: devs.alb.mac, srcMac: devs.igw.mac, srcIp: devs.client.ip, dstIp: devs.alb.ip, ttl: 63, srcPort: sport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (checkAcl && !devs.alb.cfg.sgAllow443) {
      h3.status = 'drop';
      return { aborted: 'sg-alb' };
    }
    if (checkAcl) {
      runtimeTables.conntrack.push({ proto: 'TCP', src: `${devs.client.ip}:${sport}`, dst: `${devs.alb.ip}:${dstPort}`, state: 'ALB SG Stateful ALLOW' });
    }
    return { lastHop: h3 };
  }

  function albToClient({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, status = 'pass' }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'alb', to: 'nacl', status,
      summaryKo: `Public ALB → Subnet NACL: ${summary} (목적지 임시포트 ${sport})`,
      actionLog: ['ALB Security Group은 Stateful이므로 응답 자동 허용', `Stateless NACL 아웃바운드 임시포트(${sport}) 규칙 검사`],
      frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.client.ip, ttl: 64, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    if (!devs.nacl.cfg.allowEphemeralOutbound) {
      r1.status = 'drop';
      r1.actionLog.push(`차단! Stateless NACL 아웃바운드 1024-65535 규칙 미허용 → 목적지 포트 ${sport} 응답 DROP`);
      return { aborted: 'nacl-out' };
    }
    // Transparent L4 NACL filter preserves TTL=64
    const r2 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'nacl', to: 'igw', status: 'pass', prevHop: r1,
      summaryKo: 'Subnet NACL → IGW: 아웃바운드 임시포트(1024-65535) 통과 (L4 필터, TTL 불변)',
      actionLog: ['NACL Outbound ALLOW (1024-65535)', 'L4 투명 필터 통과: IPv4 TTL 64 유지'],
      frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.client.ip, ttl: 64, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'igw', to: 'client', status: 'modify', prevHop: r2,
      summaryKo: 'IGW → 외부 클라이언트: 1:1 공인 IP 역변환(10.20.1.10 → 203.0.113.10) 및 TTL -1 완료',
      actionLog: ['IGW 공인 IP 역변환 → 203.0.113.10', 'TTL 64 → 63'],
      frameSpec: { kind: 'tcp', dstMac: devs.client.mac, srcMac: devs.igw.mac, srcIp: devs.igw.ip, dstIp: devs.client.ip, ttl: 63, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    return { ok: true };
  }

  // TCP 3-Way + TLS 1.3 (both skipped when Keep-Alive reuses persistent session)
  if (!options.useKeepAlive) {
    const syn = clientToAlb({ phase: 'TCP', summary: `TCP SYN (:${dstPort})`, flags: { SYN: true }, seq: seqC, ack: 0, checkAcl: true });
    if (syn.aborted) {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: { ok: false, status: null, statusText: 'VPC Inbound Blocked (' + syn.aborted + ')', headers: {}, body: syn.aborted === 'nacl-in' ? `Subnet NACL 인바운드 TCP ${dstPort}이 차단되어 있습니다. 우측 Subnet NACL 패널에서 허용해 보세요.` : `ALB Security Group 인바운드 TCP ${dstPort}이 차단되어 있습니다. Public ALB 패널에서 허용해 보세요.`, rttMs: 3000, provenance: 'simulated', browserPreview: { title: 'ERR_CONNECTION_TIMED_OUT (VPC 차단)', html: '<p class="mini-err">VPC NACL 또는 Security Group 인바운드 규칙에 의해 SYN 패킷이 DROP되었습니다.</p>', cookies: [], cache: 'none' } },
        deviceTablesAfter: devs
      };
    }
    seqC += 1;
    const synAck = albToClient({ phase: 'TCP', summary: 'TCP SYN-ACK 응답', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    if (synAck.aborted === 'nacl-out') {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'NACL Outbound Ephemeral Blocked (Timeout)',
          headers: {}, body: '요청(SYN)은 ALB에 도달했지만, NACL은 무상태(Stateless)이므로 아웃바운드 임시포트(1024-65535)를 열지 않으면 응답(SYN-ACK)이 서브넷 출구에서 DROP됩니다. 우측 Subnet NACL 패널에서 "아웃바운드 임시포트 허용"을 켜 보세요.',
          rttMs: 3000, provenance: 'simulated',
          browserPreview: { title: 'Stateless NACL 응답 차단 (타임아웃)', html: '<p class="mini-err"><b>VPC 단골 장애</b>: NACL 인바운드 443은 열렸지만 아웃바운드 임시포트(1024-65535)가 닫혀 응답 패킷만 DROP되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    seqS += 1;
    clientToAlb({ phase: 'TCP', summary: 'TCP ACK (연결 확립)', flags: { ACK: true }, seq: seqC, ack: seqS });

    if (https) {
      clientToAlb({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
      seqC += 64;
      if (!devs.alb.cfg.tlsValid) {
        albToClient({ phase: 'TLS', summary: 'TLS ServerHello + 만료 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: true }, status: 'reject' });
        return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'ERR_CERT_DATE_INVALID', headers: {}, body: 'Public ALB의 TLS 인증서가 만료되었습니다.', rttMs: 28, provenance: 'simulated' }, deviceTablesAfter: devs };
      }
      albToClient({ phase: 'TLS', summary: 'TLS 1.3 ServerHello + ACM 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: false } });
      seqS += 64;
      clientToAlb({ phase: 'TLS', summary: 'TLS 1.3 Finished (암호화 채널 확립)', flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'finished' } });
      seqC += 32;
    }
  }

  // HTTP -> ALB -> Private API -> RDS (re-check ACL when Keep-Alive skipped TCP SYN)
  const reqOut = clientToAlb({ phase: 'HTTP', summary: `${https ? 'HTTPS ' : 'HTTP '}${method} ${url.path}`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https, checkAcl: options.useKeepAlive });
  if (reqOut.aborted) {
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
      responseSummary: { ok: false, status: null, statusText: 'VPC Inbound Blocked (' + reqOut.aborted + ')', headers: {}, body: 'Keep-Alive 세션에서도 NACL/SG 인바운드 규칙 차단이 적용됩니다.', rttMs: 3000, provenance: 'simulated' },
      deviceTablesAfter: devs
    };
  }
  seqC += 120;

  const upHdrs = { ...reqHeaders, 'X-Forwarded-For': devs.client.ip };
  if (!devs.vpc_api.cfg.sgAllowAlb8080 || !devs.vpc_api.cfg.healthy) {
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'alb', to: 'vpc_api', status: 'drop', prevHop: reqOut.lastHop,
      summaryKo: 'Public ALB → Private API(:8080): Private SG 차단 또는 타깃 헬스 실패',
      actionLog: [!devs.vpc_api.cfg.sgAllowAlb8080 ? 'Private API Security Group(ALB→8080) DROP' : 'Private API 프로세스 비정상(Unhealthy)'],
      frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 49100, dstPort: 8080, seq: 3000, ack: 1, flags: { SYN: true } }
    });
    const errBody = JSON.stringify({ error: 'vpc_target_unreachable', message: 'Private API 서버 SG(:8080) 차단 또는 타깃 그룹 비정상 상태입니다.' }, null, 2);
    albToClient({ phase: 'HTTP', summary: 'Public ALB → HTTP 503 반환', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, status: 'reject', http: { isResponse: true, status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'application/json' }, body: errBody }, encryptedTls: https });
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: 503, statusText: 'Service Unavailable', headers: { 'Content-Type': 'application/json' }, body: errBody, rttMs: 36, provenance: 'simulated', browserPreview: { title: '503 Service Unavailable (Private Target)', html: '<p class="mini-err">Private API 서버의 SG(ALB→8080)가 차단되었거나 헬스체크 실패 상태입니다.</p>', cookies: [], cache: 'none' } }, deviceTablesAfter: devs };
  }

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'alb', to: 'vpc_api', status: 'modify', prevHop: reqOut.lastHop,
    summaryKo: 'Public ALB → Private API(10.20.2.11:8080): TLS 종료 후 Private Subnet으로 중계',
    actionLog: ['Public Subnet → Private Subnet 내부 VPC 라우팅', 'Private API Security Group(출처: ALB SG) TCP 8080 허용'],
    frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.alb.mac, srcIp: devs.alb.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 49100, dstPort: 8080, seq: 3000, ack: 1, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: upHdrs, body } }
  });

  let resp = mockBackendResponse(method, url.path, upHdrs, body, devs.vpc_api);
  // Outbound payment API verification through Private Subnet -> NAT Gateway (SNAT EIP) -> IGW on POST /api/orders
  if (method === 'POST' && url.path.startsWith('/api/orders')) {
    frameSeq++;
    const n1 = addHop({
      frameId: frameSeq, phase: 'NAT', direction: 'req', from: 'vpc_api', to: 'natgw',
      summaryKo: 'Private API → NAT Gateway(10.20.1.20): 외부 결제 API 호출을 위해 아웃바운드 기본 경로(0.0.0.0/0) 송출',
      actionLog: ['Private Subnet 라우팅: 0.0.0.0/0 → NAT Gateway', '사설 IP 10.20.2.11은 공인 IP가 없어 직접 IGW 통신 불가'],
      frameSpec: { kind: 'tcp', dstMac: devs.natgw.mac, srcMac: devs.vpc_api.mac, srcIp: devs.vpc_api.ip, dstIp: '198.51.100.99', ttl: 64, srcPort: 55200, dstPort: 443, seq: 8100, ack: 1, flags: { PSH: true, ACK: true }, http: { isResponse: false, method: 'POST', path: '/v1/pay/authorize', headers: { Host: 'pay.external.test' }, body: '{"amount":32000}' }, encryptedTls: true, tlsSeed: 0x41 }
    });
    if (devs.natgw.cfg.enabled === false) {
      n1.status = 'drop';
      n1.actionLog.push('장애! NAT Gateway 비활성화 → Private Subnet 외부 아웃바운드 차단(DROP)');
      const errBody = JSON.stringify({ error: 'nat_gateway_disabled', message: 'NAT Gateway가 비활성화되어 Private API가 외부 결제 API에 연결할 수 없습니다.' }, null, 2);
      resp = { status: 502, statusText: 'Bad Gateway', needsDb: false, headers: { 'Content-Type': 'application/json' }, body: errBody, preview: { title: '502 Bad Gateway (NAT GW 중단)', html: '<p class="mini-err">NAT Gateway가 비활성화되어 Private Subnet 아웃바운드 호출이 실패했습니다.</p>', cookies: [], cache: 'no-store' } };
    } else {
      const natEip = devs.natgw.wanIp || '198.51.100.88';
      runtimeTables.natTable.push({ proto: 'TCP', lan: `${devs.vpc_api.ip}:55200`, wan: `${natEip}:44200`, dst: '198.51.100.99:443' });
      addHop({
        frameId: frameSeq, phase: 'NAT', direction: 'req', from: 'natgw', to: 'igw', status: 'modify', prevHop: n1,
        summaryKo: `NAT Gateway → IGW: 사설 IP를 탄력적 공인 IP(${natEip})로 SNAT 변환 후 외부 송출`,
        actionLog: [`NAT GW SNAT: ${devs.vpc_api.ip}:55200 → ${natEip}:44200`, 'TTL 64 → 63, IPv4 체크섬 재계산'],
        frameSpec: { kind: 'tcp', dstMac: devs.igw.mac, srcMac: devs.natgw.mac, srcIp: natEip, dstIp: '198.51.100.99', ttl: 63, srcPort: 44200, dstPort: 443, seq: 8100, ack: 1, flags: { PSH: true, ACK: true }, http: { isResponse: false, method: 'POST', path: '/v1/pay/authorize', headers: { Host: 'pay.external.test' }, body: '{"amount":32000}' }, encryptedTls: true, tlsSeed: 0x41 }
      });
      frameSeq++;
      const nr1 = addHop({
        frameId: frameSeq, phase: 'NAT', direction: 'res', from: 'igw', to: 'natgw',
        summaryKo: 'IGW → NAT Gateway: 외부 결제 API 승인 응답(200 OK) 도착',
        actionLog: [`목적지 EIP ${natEip}:44200 → NAT Gateway로 전달`],
        frameSpec: { kind: 'tcp', dstMac: devs.natgw.mac, srcMac: devs.igw.mac, srcIp: '198.51.100.99', dstIp: natEip, ttl: 63, srcPort: 443, dstPort: 44200, seq: 1, ack: 8200, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: 200, statusText: 'OK', headers: { 'Content-Type': 'application/json' }, body: '{"approved":true}' }, encryptedTls: true, tlsSeed: 0x43 }
      });
      addHop({
        frameId: frameSeq, phase: 'NAT', direction: 'res', from: 'natgw', to: 'vpc_api', status: 'modify', prevHop: nr1,
        summaryKo: `NAT Gateway → Private API: SNAT 역변환(${natEip}:44200 → ${devs.vpc_api.ip}:55200) 완료`,
        actionLog: [`NAT 역변환 완료 → Private Subnet ${devs.vpc_api.ip}:55200`, 'TTL 63 → 62'],
        frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.natgw.mac, srcIp: '198.51.100.99', dstIp: devs.vpc_api.ip, ttl: 62, srcPort: 443, dstPort: 55200, seq: 1, ack: 8200, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: 200, statusText: 'OK', headers: { 'Content-Type': 'application/json' }, body: '{"approved":true}' }, encryptedTls: true, tlsSeed: 0x43 }
      });
    }
  }
  if (resp.needsDb) {
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'req', from: 'vpc_api', to: 'rds',
      summaryKo: 'Private API → Private RDS(10.20.2.20:5432): Private Subnet 내부 SQL 조회',
      actionLog: ['RDS Security Group(출처: API SG) TCP 5432 허용', resp.sql],
      frameSpec: { kind: 'tcp', dstMac: devs.rds.mac, srcMac: devs.vpc_api.mac, srcIp: devs.vpc_api.ip, dstIp: devs.rds.ip, ttl: 64, srcPort: 53200, dstPort: 5432, seq: 7000, ack: 9000, flags: { PSH: true, ACK: true }, sql: resp.sql }
    });
    if (!devs.rds.cfg.healthy) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'res', from: 'rds', to: 'vpc_api', status: 'reject',
        summaryKo: 'Private RDS(:5432) 중단: TCP RST 반환 (Connection refused)',
        actionLog: ['RDS 서비스 비정상 상태 → TCP RST 반환', 'API 서버가 HTTP 500 Internal Server Error 생성'],
        frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.rds.mac, srcIp: devs.rds.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 5432, dstPort: 53200, seq: 0, ack: 7001, flags: { RST: true, ACK: true } }
      });
      const errBody = JSON.stringify({ error: 'db_connection_refused', message: 'Private RDS(10.20.2.20:5432)에 연결할 수 없습니다.' }, null, 2);
      resp = { status: 500, statusText: 'Internal Server Error', needsDb: true, headers: { 'Content-Type': 'application/json' }, body: errBody, preview: { title: '500 Internal Server Error (RDS 장애)', html: '<p class="mini-err">Private RDS(:5432)가 중단되어 API 서버가 500 오류를 반환했습니다.</p>', cookies: [], cache: 'no-store' } };
    } else {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'res', from: 'rds', to: 'vpc_api',
        summaryKo: 'Private RDS → Private API: SQL 조회 결과 반환',
        actionLog: ['Private Subnet 내부 DB 응답 완료'],
        frameSpec: { kind: 'tcp', dstMac: devs.vpc_api.mac, srcMac: devs.rds.mac, srcIp: devs.rds.ip, dstIp: devs.vpc_api.ip, ttl: 64, srcPort: 5432, dstPort: 53200, seq: 9000, ack: 7060, flags: { PSH: true, ACK: true }, sql: 'ROW_RESULT OK (2 rows)' }
      });
    }
  }

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'res', from: 'vpc_api', to: 'alb', status: resp.status >= 500 ? 'reject' : 'pass',
    summaryKo: `Private API → Public ALB: HTTP ${resp.status} ${resp.statusText} 응답`,
    actionLog: [`HTTP ${resp.status} ${resp.statusText}`],
    frameSpec: { kind: 'tcp', dstMac: devs.alb.mac, srcMac: devs.vpc_api.mac, srcIp: devs.vpc_api.ip, dstIp: devs.alb.ip, ttl: 64, srcPort: 8080, dstPort: 49100, seq: 1, ack: 3120, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body } }
  });

  const finalRes = albToClient({ phase: 'HTTP', summary: `HTTP ${resp.status} ${resp.statusText} 응답`, flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, status: resp.status >= 500 ? 'reject' : 'pass', http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body }, encryptedTls: https });
  if (finalRes.aborted === 'nacl-out') {
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'NACL Outbound Ephemeral Blocked', headers: {}, body: 'Stateless NACL 아웃바운드 임시포트 차단으로 HTTP 응답이 DROP되었습니다.', rttMs: 3000, provenance: 'simulated' }, deviceTablesAfter: devs };
  }
  if (!options.useKeepAlive) {
    clientToAlb({ phase: 'FIN', summary: 'TCP FIN, ACK (연결 종료 요청)', flags: { FIN: true, ACK: true }, seq: seqC, ack: seqS + 120 });
    albToClient({ phase: 'FIN', summary: 'TCP FIN, ACK (종료 완료 · TIME_WAIT)', flags: { FIN: true, ACK: true }, seq: seqS + 120, ack: seqC + 1 });
  }
  return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: resp.status >= 200 && resp.status < 400, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body, rttMs: 42, provenance: 'simulated', browserPreview: resp.preview || null }, deviceTablesAfter: devs };
}

async function runVlanDmzSimulation({ topology, devs, url, https, dstPort, method, reqHeaders, body, reqSpec, options }) {
  const codec = window.NA.codec;
  const hops = [];
  let frameSeq = 0;
  const sport = 53110;
  let seqC = 3000, seqS = 7000;
  const runtimeTables = {
    vlanTable: [
      { port: 'Access Gi0/1 (사무실 PC)', mode: 'Access (Untagged)', vlans: 'VLAN 10 (10.30.10.0/24)' },
      { port: 'Trunk Gi0/24 (L3 코어)', mode: '802.1Q Trunk (Tagged)', vlans: devs.acc_sw.cfg.trunkAllowVlan10 ? 'VLAN 10, 20 허용' : 'VLAN 10 차단됨!' },
      { port: 'SVI Inter-VLAN (L3 코어)', mode: 'L3 라우팅', vlans: devs.core_l3.cfg.interVlanEnabled ? '10.30.10.1 ↔ 10.30.20.1 활성' : '비활성화됨' }
    ]
  };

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
      summaryKo: `사무실 PC(VLAN 10 Access) → L2 액세스 스위치: 비태그 14B 이더넷 프레임 (${summary})`,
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
      summaryKo: 'L2 액세스 스위치 → L3 코어 (Trunk): 4바이트 802.1Q VLAN 10 태그(0x8100 0x000a) 삽입',
      actionLog: ['802.1Q 태그 삽입: TPID=0x8100, VID=10 (이더넷 헤더 14B → 18B)', 'L2 스위치 통과이므로 IPv4 TTL 64 유지 · 오프셋 12..16에서 81 00 00 0a 확인'],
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
      h3.actionLog.push(`DMZ 방화벽 ACL 차단: VLAN 10 → VLAN 20 TCP ${dstPort} DROP`);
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

  // Full 4-hop physical return path: dmz_srv (Untagged) -> dmz_fw (VID 20) -> core_l3 (VID 10) -> acc_sw (Untagged) -> office_pc
  function dmzToPc({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, status = 'pass' }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'dmz_srv', to: 'dmz_fw', status,
      summaryKo: `사내 API 서버(VLAN 20 Access) → DMZ 방화벽: 비태그 응답 송신 (${summary})`,
      actionLog: ['서버 Access 포트 송신: 802.1Q 태그 없는 14B 이더넷 프레임 (TTL 64)'],
      frameSpec: { kind: 'tcp', dstMac: devs.dmz_fw.mac, srcMac: devs.dmz_srv.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 64, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r2 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'dmz_fw', to: 'core_l3', status: status === 'pass' ? 'modify' : status, prevHop: r1,
      summaryKo: 'DMZ 방화벽 → L3 코어 (Trunk): Stateful 응답 허용 + 802.1Q VID 20 태그 삽입',
      actionLog: ['DMZ 방화벽 Stateful 응답 통과', 'Trunk 출구: 802.1Q VID 20 (81 00 00 14) 삽입 · TTL 64 → 63'],
      frameSpec: { kind: 'tcp', vlanId: 20, dstMac: devs.core_l3.mac, srcMac: devs.dmz_fw.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 63, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r3 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'core_l3', to: 'acc_sw', status: status === 'pass' ? 'modify' : status, prevHop: r2,
      summaryKo: 'L3 코어 → L2 액세스 스위치 (Trunk): Inter-VLAN 역라우팅(VID 20 → VID 10, TTL -1)',
      actionLog: ['SVI 역라우팅: VLAN 20 → VLAN 10', '802.1Q 태그 교체: VID 20 (0x0014) → VID 10 (0x000a)', 'TTL 63 → 62'],
      frameSpec: { kind: 'tcp', vlanId: 10, dstMac: devs.office_pc.mac, srcMac: devs.core_l3.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 62, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'acc_sw', to: 'office_pc', status: status === 'pass' ? 'modify' : status, prevHop: r3,
      summaryKo: 'L2 액세스 스위치 → 사무실 PC (VLAN 10 Access): 802.1Q 태그 제거 후 PC 전달',
      actionLog: ['Access 포트 출구: 802.1Q 태그 제거 (18B → 14B Untagged)', 'L2 포워딩: IPv4 TTL 62 유지'],
      frameSpec: { kind: 'tcp', dstMac: devs.office_pc.mac, srcMac: devs.core_l3.mac, srcIp: devs.dmz_srv.ip, dstIp: devs.office_pc.ip, ttl: 62, srcPort: dstPort, dstPort: sport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
  }

  function makeAbortResp(code) {
    const msgMap = {
      'trunk-v10': 'L2 액세스 스위치 Trunk 포트에서 VLAN 10이 허용되지 않아 802.1Q 프레임이 L3 코어로 전달되지 못했습니다. 우측 L2 액세스 스위치 패널에서 "Trunk VLAN 10 허용"을 켜 보세요.',
      'intervlan-off': 'L3 코어 스위치의 Inter-VLAN 라우팅이 꺼져 있어 VLAN 10과 VLAN 20 간 통신이 차단되었습니다.',
      'dmz-fw': `DMZ 방화벽에서 VLAN 10 → VLAN 20 TCP ${dstPort} 포트가 차단되었습니다.`
    };
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'VLAN/DMZ Path Blocked (' + code + ')', headers: {}, body: msgMap[code], rttMs: 3000, provenance: 'simulated', browserPreview: { title: 'VLAN/DMZ 통신 차단', html: `<p class="mini-err">${msgMap[code]}</p>`, cookies: [], cache: 'none' } }, deviceTablesAfter: devs };
  }

  if (!options.useKeepAlive) {
    const syn = pcToDmz({ phase: 'TCP', summary: `TCP SYN (:${dstPort})`, flags: { SYN: true }, seq: seqC, ack: 0, checkPolicy: true });
    if (syn.aborted) return makeAbortResp(syn.aborted);
    if (!devs.dmz_srv.cfg.healthy) {
      dmzToPc({ phase: 'TCP', summary: `TCP RST, ACK (:${dstPort} 서비스 중단)`, flags: { RST: true, ACK: true }, seq: 0, ack: seqC + 1, status: 'reject' });
      return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'Connection refused (DMZ 서버 중단)', headers: {}, body: '사내 DMZ API 서버(10.30.20.10)가 비정상 상태여서 TCP RST를 반환했습니다. 우측 패널에서 사내 DMZ API 서버를 정상으로 복구해 보세요.', rttMs: 5, provenance: 'simulated', browserPreview: { title: 'ERR_CONNECTION_REFUSED (DMZ 서버 중단)', html: '<p class="mini-err">사내 DMZ API 서버가 중단되어 TCP RST가 반환되었습니다.</p>', cookies: [], cache: 'none' } }, deviceTablesAfter: devs };
    }
    seqC += 1;
    dmzToPc({ phase: 'TCP', summary: 'TCP SYN-ACK', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    seqS += 1;
    pcToDmz({ phase: 'TCP', summary: 'TCP ACK', flags: { ACK: true }, seq: seqC, ack: seqS });

    if (https) {
      pcToDmz({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
      seqC += 64;
      dmzToPc({ phase: 'TLS', summary: 'TLS 1.3 ServerHello + 사내 인증서', flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, tlsHandshake: { kind: 'server_hello', certCn: url.host, expired: false } });
      seqS += 64;
      pcToDmz({ phase: 'TLS', summary: 'TLS 1.3 Finished', flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'finished' } });
      seqC += 32;
    }
  }

  const reqOut = pcToDmz({ phase: 'HTTP', summary: `${https ? 'HTTPS ' : 'HTTP '}${method} ${url.path}`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https, checkPolicy: options.useKeepAlive });
  if (reqOut.aborted) return makeAbortResp(reqOut.aborted);
  seqC += 120;

  if (!devs.dmz_srv.cfg.healthy) {
    dmzToPc({ phase: 'TCP', summary: 'TCP RST (DMZ 서버 중단)', flags: { RST: true, ACK: true }, seq: seqS, ack: seqC, status: 'reject' });
    return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'Connection reset (DMZ 서버 중단)', headers: {}, body: '사내 DMZ API 서버가 중단 상태입니다.', rttMs: 6, provenance: 'simulated' }, deviceTablesAfter: devs };
  }

  const resp = mockBackendResponse(method, url.path, reqHeaders, body, devs.dmz_srv);
  dmzToPc({ phase: 'HTTP', summary: `HTTP ${resp.status} ${resp.statusText}`, flags: { PSH: true, ACK: true }, seq: seqS, ack: seqC, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body }, encryptedTls: https });
  if (!options.useKeepAlive) {
    pcToDmz({ phase: 'FIN', summary: 'TCP FIN, ACK (종료 요청)', flags: { FIN: true, ACK: true }, seq: seqC, ack: seqS + 120 });
    dmzToPc({ phase: 'FIN', summary: 'TCP FIN, ACK (종료 완료)', flags: { FIN: true, ACK: true }, seq: seqS + 120, ack: seqC + 1 });
  }
  return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: resp.status >= 200 && resp.status < 400, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body, rttMs: 9, provenance: 'simulated', browserPreview: resp.preview || null }, deviceTablesAfter: devs };
}

async function runSimulation({ topology, faultPreset, manualOverrides, reqSpec, options }) {
  const codec = window.NA.codec;
  const devs = buildDeviceState(topology, faultPreset, manualOverrides);
  const url = parseUrlSafe(reqSpec.url, options.https);
  // In live fetch mode follow the URL's own protocol/port; in simulated mode obey the HTTPS checkbox consistently
  const https = options.liveFetch ? (options.https && url.https) : Boolean(options.https);
  const dstPort = options.liveFetch ? url.port : (url.explicitPort ? url.port : (https ? 443 : 80));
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
  const runtimeTables = {
    macTable: { ...(devs.sw.cfg.macTable || {}) },
    natTable: [],
    conntrack: [],
    natTable: []
  };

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

  function emitIcmpTtlExceeded() {
    frameSeq++;
    const i1 = addHop({
      frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'nat', to: 'sw', status: 'reject',
      summaryKo: 'L3 NAT 라우터 → L2 스위치: IPv4 TTL 1→0 만료 폐기 후 ICMP Time Exceeded 송신',
      actionLog: ['TTL 만료 (1 → 0) · 무한 루프 방지 패킷 폐기', 'ICMP Type 11 Code 0 (Time Exceeded) 생성 → L2 스위치로 전달'],
      frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.nat.ip, dstIp: devs.pc.ip, ttl: 64, icmp: { type: 11, code: 0, info: 'TTL=0 at ' + devs.nat.ip } }
    });
    addHop({
      frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'sw', to: 'pc', status: 'reject', prevHop: i1,
      summaryKo: 'L2 스위치 → 클라이언트 PC: MAC 테이블 조회 후 ICMP Time Exceeded 프레임 전달',
      actionLog: [`L2 스위치 포워딩: ${devs.pc.mac} → Port 1 (PC) · 헤더 불변`],
      frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.nat.ip, dstIp: devs.pc.ip, ttl: 64, icmp: { type: 11, code: 0, info: 'TTL=0 at ' + devs.nat.ip } }
    });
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

  // Stage 1: L2 ARP (pc -> sw -> nat -> sw -> pc)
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
    runtimeTables.macTable[devs.pc.mac] = 'Port 1 (PC · ARP 학습)';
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
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'L2 ARP Timeout (No Route to Host)',
          headers: {}, body: '게이트웨이(192.168.1.1)의 MAC 주소를 알아내지 못해 L3 패킷을 내보낼 수 없습니다. 우측 L3 NAT 라우터 패널에서 "ARP 응답 허용"을 켜 보세요.',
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
    runtimeTables.macTable[devs.nat.mac] = 'Port 24 (Router · ARP 학습)';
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

  // Stage 2: DNS Resolution — FULL physical path: pc -> sw -> nat -> inet -> dns -> inet -> nat -> sw -> pc
  let resolvedIp = devs.dns.cfg.records?.[url.host] || (options.liveFetch ? '203.0.113.10' : null);
  if (!options.useDnsCache) {
    frameSeq++;
    const initTtl = Number(devs.pc.cfg.initialTtl) || 64;
    const dns1 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'pc', to: 'sw',
      summaryKo: `PC → L2 스위치: 재귀 DNS(${devs.dns.ip}:53)로 ${url.host} A 레코드 질의 송신`,
      actionLog: ['UDP 53 DNS Query 생성', 'L2 Dst MAC = 게이트웨이(' + devs.nat.mac + ')'],
      frameSpec: { kind: 'dns', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: devs.dns.ip, ttl: initTtl, srcPort: 54053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });
    const dns2 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'sw', to: 'nat', prevHop: dns1,
      summaryKo: 'L2 스위치 → L3 NAT 라우터: MAC 테이블 조회 후 게이트웨이 포트로 프레임 전달',
      actionLog: ['L2 스위치 통과: MAC·IP·TTL 모두 변경 없음'],
      frameSpec: { kind: 'dns', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: devs.dns.ip, ttl: initTtl, srcPort: 54053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });
    if (initTtl <= 1) {
      emitIcmpTtlExceeded();
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)',
          headers: {}, body: '클라이언트 초기 IP TTL이 1이어서 첫 L3 라우터에서 TTL=0으로 폐기되었습니다. 클라이언트 PC 패널에서 초기 TTL을 64로 복구해 보세요.',
          rttMs: 4, provenance: 'simulated',
          browserPreview: { title: '경로 도달 실패 (TTL 만료)', html: '<p class="mini-err">라우터(192.168.1.1)에서 ICMP Time Exceeded (Type 11)가 반환되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    runtimeTables.natTable.push({ proto: 'UDP', lan: `${devs.pc.ip}:54053`, wan: `${devs.nat.wanIp}:42053`, dst: `${devs.dns.ip}:53` });
    const dns3 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'nat', to: 'inet', status: 'modify', prevHop: dns2,
      summaryKo: 'L3 NAT 라우터 → 인터넷 라우터: SNAT(198.51.100.25:42053) 변환 및 TTL -1',
      actionLog: [`SNAT: ${devs.pc.ip}:54053 → ${devs.nat.wanIp}:42053`, `TTL ${initTtl} → ${initTtl - 1}, IPv4 체크섬 재계산`],
      frameSpec: { kind: 'dns', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: devs.dns.ip, ttl: initTtl - 1, srcPort: 42053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });
    addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'req', from: 'inet', to: 'dns', status: 'modify', prevHop: dns3,
      summaryKo: '인터넷 라우터 → 재귀 DNS 서버: UDP 53 질의 전달 (TTL -1)',
      actionLog: [`TTL ${initTtl - 1} → ${initTtl - 2}`, 'L2 MAC 교체 → 재귀 DNS 서버'],
      frameSpec: { kind: 'dns', dstMac: devs.dns.mac, srcMac: devs.inet.mac, srcIp: devs.nat.wanIp, dstIp: devs.dns.ip, ttl: initTtl - 2, srcPort: 42053, dstPort: 53, dns: { txId: 0x1a2b, isResponse: false, domain: url.host } }
    });

    const dnsOk = Boolean(resolvedIp);
    frameSeq++;
    const dnsRes1 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'dns', to: 'inet', status: dnsOk ? 'pass' : 'reject',
      summaryKo: dnsOk ? `재귀 DNS → 인터넷 라우터: ${url.host} → ${resolvedIp} (A 레코드) 응답` : `재귀 DNS → 인터넷 라우터: ${url.host} 레코드 없음 (NXDOMAIN · RCODE 3)`,
      actionLog: [dnsOk ? `Answer RR: ${url.host} IN A ${resolvedIp} (TTL 300)` : 'RCODE=3 NXDOMAIN (도메인 없음)'],
      frameSpec: { kind: 'dns', dstMac: devs.inet.mac, srcMac: devs.dns.mac, srcIp: devs.dns.ip, dstIp: devs.nat.wanIp, ttl: 64, srcPort: 53, dstPort: 42053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    const dnsRes2 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'inet', to: 'nat', status: dnsOk ? 'modify' : 'reject', prevHop: dnsRes1,
      summaryKo: '인터넷 라우터 → L3 NAT 라우터: WAN 경로 포워딩 (TTL 64 → 63)',
      actionLog: ['LPM 라우팅: 198.51.100.0/24 → NAT WAN', 'TTL 64 → 63, L2 MAC 교체'],
      frameSpec: { kind: 'dns', dstMac: devs.nat.wanMac, srcMac: devs.inet.mac, srcIp: devs.dns.ip, dstIp: devs.nat.wanIp, ttl: 63, srcPort: 53, dstPort: 42053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    const dnsRes3 = addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'nat', to: 'sw', status: dnsOk ? 'modify' : 'reject', prevHop: dnsRes2,
      summaryKo: 'L3 NAT 라우터 → L2 스위치: NAPT 역변환(Dst → 192.168.1.10:54053) 후 홈 LAN 송출',
      actionLog: [`DNAT 역변환: ${devs.nat.wanIp}:42053 → ${devs.pc.ip}:54053`, 'TTL 63 → 62, L2 Dst MAC = PC'],
      frameSpec: { kind: 'dns', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.dns.ip, dstIp: devs.pc.ip, ttl: 62, srcPort: 53, dstPort: 54053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    addHop({
      frameId: frameSeq, phase: 'DNS', direction: 'res', from: 'sw', to: 'pc', status: dnsOk ? 'pass' : 'reject', prevHop: dnsRes3,
      summaryKo: 'L2 스위치 → 클라이언트 PC: MAC 테이블 조회 후 PC 포트로 DNS 응답 전달',
      actionLog: [`L2 스위치 포워딩: ${devs.pc.mac} → Port 1 (PC) · 헤더 불변`],
      frameSpec: { kind: 'dns', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.dns.ip, dstIp: devs.pc.ip, ttl: 62, srcPort: 53, dstPort: 54053, dns: { txId: 0x1a2b, isResponse: true, domain: url.host, answerIp: resolvedIp, rcode: dnsOk ? 0 : 3 } }
    });
    totalRtt += 14;
    if (!dnsOk) {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'DNS_PROBE_FINISHED_NXDOMAIN',
          headers: {}, body: `재귀 DNS 서버(${devs.dns.ip})에 ${url.host}의 A 레코드가 등록되어 있지 않습니다. 우측 DNS 패널에서 A 레코드를 복구해 보세요.`,
          rttMs: totalRtt, provenance: 'simulated',
          browserPreview: { title: '사이트에 연결할 수 없음 (NXDOMAIN)', html: `<p class="mini-err"><b>${url.host}</b>의 서버 IP 주소를 찾을 수 없습니다. (DNS RCODE 3)</p>`, cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
  } else {
    resolvedIp = resolvedIp || '203.0.113.10';
  }

  // Helper: FULL physical outbound path pc -> sw -> nat -> inet -> fw -> proxy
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
      summaryKo: 'L2 스위치 → L3 NAT 라우터: MAC 테이블을 보고 헤더 변경 없이 전달합니다.',
      actionLog: ['L2 스위치 통과: MAC·IP·TTL 모두 변경 없음'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    if (initTtl <= 1) {
      emitIcmpTtlExceeded();
      return { aborted: 'ttl' };
    }
    if (!runtimeTables.natTable.some(x => x.proto === 'TCP' && x.lan === `${devs.pc.ip}:${clientSport}`)) {
      runtimeTables.natTable.push({ proto: 'TCP', lan: `${devs.pc.ip}:${clientSport}`, wan: `${devs.nat.wanIp}:${natSport}`, dst: `${resolvedIp}:${dstPort}` });
    }
    const h3 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'nat', to: 'inet', status: 'modify', provenance, prevHop: h2,
      summaryKo: `L3 NAT 라우터 → 인터넷 라우터: SNAT(${devs.nat.wanIp}:${natSport}) 변환 및 TTL -1 적용`,
      actionLog: [`NAPT 매핑: ${devs.pc.ip}:${clientSport} → ${devs.nat.wanIp}:${natSport}`, `TTL ${initTtl} → ${initTtl - 1}, L2 MAC 교체`],
      frameSpec: { kind: 'tcp', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 1, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    const h4 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'inet', to: 'fw', status: 'modify', provenance, prevHop: h3,
      summaryKo: '인터넷 라우터 → 경계 방화벽: LPM 경로 선택 후 TTL -1 적용',
      actionLog: [`라우팅 일치: 203.0.113.0/24 → ${devs.fw.ip}`, `TTL ${initTtl - 1} → ${initTtl - 2}`],
      frameSpec: { kind: 'tcp', dstMac: devs.fw.mac, srcMac: devs.inet.egressMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 2, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });

    if (checkFw) {
      const allowed = dstPort === 443 ? devs.fw.cfg.allow443 : dstPort === 80 ? devs.fw.cfg.allow80 : true;
      if (!allowed) {
        const action = devs.fw.cfg.blockAction || 'DROP';
        h4.status = action === 'DROP' ? 'drop' : 'reject';
        h4.actionLog.push(`방화벽 ACL 차단: TCP ${dstPort} 규칙 거부 (${action})`);
        runtimeTables.conntrack.push({ proto: 'TCP', src: `${devs.nat.wanIp}:${natSport}`, dst: `${resolvedIp}:${dstPort}`, state: `BLOCKED (${action})` });
        if (action === 'REJECT') {
          frameSeq++;
          const rst1 = addHop({
            frameId: frameSeq, phase: 'TCP', direction: 'res', from: 'fw', to: 'inet', status: 'reject',
            summaryKo: '경계 방화벽 → 인터넷 라우터: REJECT 정책으로 즉시 TCP RST 반환',
            actionLog: ['방화벽 REJECT → TCP RST, ACK 생성 (TTL 64)'],
            frameSpec: { kind: 'tcp', dstMac: devs.inet.egressMac, srcMac: devs.fw.mac, srcIp: resolvedIp, dstIp: devs.nat.wanIp, ttl: 64, srcPort: dstPort, dstPort: natSport, seq: 0, ack: seq + 1, flags: { RST: true, ACK: true } }
          });
          const rst2 = addHop({
            frameId: frameSeq, phase: 'TCP', direction: 'res', from: 'inet', to: 'nat', status: 'reject', prevHop: rst1,
            summaryKo: '인터넷 라우터 → L3 NAT 라우터: TCP RST 포워딩 (TTL 64 → 63)',
            actionLog: ['TTL 64 → 63, L2 MAC 교체'],
            frameSpec: { kind: 'tcp', dstMac: devs.nat.wanMac, srcMac: devs.inet.mac, srcIp: resolvedIp, dstIp: devs.nat.wanIp, ttl: 63, srcPort: dstPort, dstPort: natSport, seq: 0, ack: seq + 1, flags: { RST: true, ACK: true } }
          });
          const rst3 = addHop({
            frameId: frameSeq, phase: 'TCP', direction: 'res', from: 'nat', to: 'sw', status: 'reject', prevHop: rst2,
            summaryKo: 'L3 NAT 라우터 → L2 스위치: NAPT 역변환 후 TCP RST 전달 (TTL 63 → 62)',
            actionLog: [`NAPT 역변환: ${devs.nat.wanIp}:${natSport} → ${devs.pc.ip}:${clientSport}`],
            frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 62, srcPort: dstPort, dstPort: clientSport, seq: 0, ack: seq + 1, flags: { RST: true, ACK: true } }
          });
          addHop({
            frameId: frameSeq, phase: 'TCP', direction: 'res', from: 'sw', to: 'pc', status: 'reject', prevHop: rst3,
            summaryKo: 'L2 스위치 → 클라이언트 PC: TCP RST 도달 (Connection refused)',
            actionLog: ['L2 포워딩: PC가 즉시 Connection refused 판정'],
            frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 62, srcPort: dstPort, dstPort: clientSport, seq: 0, ack: seq + 1, flags: { RST: true, ACK: true } }
          });
        }
        return { aborted: 'fw', action };
      }
      runtimeTables.conntrack.push({ proto: 'TCP', src: `${devs.nat.wanIp}:${natSport}`, dst: `${resolvedIp}:${dstPort} → ${devs.proxy.ip}:${dstPort}`, state: 'ESTABLISHED (DNAT)' });
    }

    const h5 = addHop({
      frameId: frameSeq, phase, direction: 'req', from: 'fw', to: 'proxy', status: 'modify', provenance, prevHop: h4,
      summaryKo: `경계 방화벽 → L7 프록시: TCP ${dstPort} 허용 + DMZ DNAT(${devs.proxy.ip})`,
      actionLog: [`방화벽 ACL 통과(TCP ${dstPort})`, `DNAT: ${resolvedIp} → ${devs.proxy.ip}`, `TTL ${initTtl - 2} → ${initTtl - 3}`],
      frameSpec: { kind: 'tcp', dstMac: devs.proxy.mac, srcMac: devs.fw.dmzMac, srcIp: devs.nat.wanIp, dstIp: devs.proxy.ip, ttl: initTtl - 3, srcPort: natSport, dstPort, seq, ack, flags, tlsHandshake, http, encryptedTls }
    });
    return { lastHop: h5 };
  }

  // Helper: FULL physical return path proxy -> fw -> inet -> nat -> sw -> pc
  function emitProxyToClient({ phase, summary, flags, seq, ack, tlsHandshake, http, encryptedTls, provenance, status = 'pass' }) {
    frameSeq++;
    const r1 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'proxy', to: 'fw', status, provenance,
      summaryKo: `L7 프록시 → 경계 방화벽: ${summary}`,
      actionLog: [encryptedTls ? '외부 TLS 세션 키로 응답 암호화 (TTL 64)' : '평문 응답 송신 (TTL 64)'],
      frameSpec: { kind: 'tcp', dstMac: devs.fw.dmzMac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: devs.nat.wanIp, ttl: 64, srcPort: dstPort, dstPort: natSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r2 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'fw', to: 'inet', status: status === 'pass' ? 'modify' : status, provenance, prevHop: r1,
      summaryKo: '경계 방화벽 → 인터넷 라우터: conntrack 역변환(Src IP → 공인 VIP 203.0.113.10) 및 TTL -1',
      actionLog: [`conntrack 역변환: ${devs.proxy.ip} → ${resolvedIp}`, 'TTL 64 → 63, L2 MAC 교체'],
      frameSpec: { kind: 'tcp', dstMac: devs.inet.egressMac, srcMac: devs.fw.mac, srcIp: resolvedIp, dstIp: devs.nat.wanIp, ttl: 63, srcPort: dstPort, dstPort: natSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r3 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'inet', to: 'nat', status: status === 'pass' ? 'modify' : status, provenance, prevHop: r2,
      summaryKo: '인터넷 라우터 → L3 NAT 라우터: 백본 경로 포워딩 및 TTL -1',
      actionLog: ['LPM 라우팅: 198.51.100.0/24 → NAT WAN', 'TTL 63 → 62, L2 MAC 교체'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.wanMac, srcMac: devs.inet.mac, srcIp: resolvedIp, dstIp: devs.nat.wanIp, ttl: 62, srcPort: dstPort, dstPort: natSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    const r4 = addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'nat', to: 'sw', status: status === 'pass' ? 'modify' : status, provenance, prevHop: r3,
      summaryKo: 'L3 NAT 라우터 → L2 스위치: NAPT 역변환(Dst → PC 사설 IP) 및 TTL -1',
      actionLog: [`NAPT 역변환: ${devs.nat.wanIp}:${natSport} → ${devs.pc.ip}:${clientSport}`, 'TTL 62 → 61, L2 Dst MAC = PC'],
      frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 61, srcPort: dstPort, dstPort: clientSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
    return addHop({
      frameId: frameSeq, phase, direction: 'res', from: 'sw', to: 'pc', status, provenance, prevHop: r4,
      summaryKo: 'L2 스위치 → 클라이언트 PC: MAC 테이블 조회 후 PC 포트로 전달 완료',
      actionLog: [`L2 스위치 포워딩: ${devs.pc.mac} → Port 1 (PC) · 헤더 불변 (TTL 61)`],
      frameSpec: { kind: 'tcp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: resolvedIp, dstIp: devs.pc.ip, ttl: 61, srcPort: dstPort, dstPort: clientSport, seq, ack, flags, tlsHandshake, http, encryptedTls, tlsSeed: 0x91 }
    });
  }

  function makeFwAbortResp(action) {
    const isDrop = action === 'DROP';
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
      responseSummary: {
        ok: false, status: null, statusText: isDrop ? 'Connection timed out (Firewall DROP)' : 'Connection refused (TCP RST)',
        headers: {}, body: isDrop ? `경계 방화벽이 TCP ${dstPort} 패킷을 응답 없이 DROP하여 클라이언트가 타임아웃되었습니다. 우측 경계 방화벽 패널에서 TCP ${dstPort} 허용을 켜거나 REJECT와 비교해 보세요.` : `경계 방화벽이 TCP ${dstPort}에 대해 즉시 TCP RST(REJECT)를 돌려보냈습니다.`,
        rttMs: isDrop ? 3000 : 18, provenance: 'simulated',
        browserPreview: { title: isDrop ? 'ERR_CONNECTION_TIMED_OUT' : 'ERR_CONNECTION_REFUSED', html: `<p class="mini-err">경계 방화벽에서 TCP ${dstPort} 포트가 <b>${action}</b> 처리되었습니다.</p>`, cookies: [], cache: 'none' }
      },
      deviceTablesAfter: devs
    };
  }

  // Stage 3 & 4: TCP 3-Way Handshake + TLS 1.3 Handshake (both skipped when Keep-Alive reuses persistent session)
  if (!options.useKeepAlive) {
    const synRes = emitClientToProxy({ phase: 'TCP', summary: `TCP SYN (포트 ${dstPort} 연결 요청)`, flags: { SYN: true }, seq: seqC, ack: 0, checkFw: true });
    if (synRes.aborted === 'ttl') {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)',
          headers: {}, body: '클라이언트 초기 IP TTL이 1이어서 첫 L3 라우터에서 TTL=0으로 폐기되었습니다. 클라이언트 PC 패널에서 초기 TTL을 64로 복구해 보세요.',
          rttMs: totalRtt + 4, provenance: 'simulated',
          browserPreview: { title: '경로 도달 실패 (TTL 만료)', html: '<p class="mini-err">라우터(192.168.1.1)에서 ICMP Time Exceeded (Type 11)가 반환되었습니다.</p>', cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    if (synRes.aborted === 'fw') return makeFwAbortResp(synRes.action);
    seqC += 1;
    emitProxyToClient({ phase: 'TCP', summary: 'TCP SYN-ACK (연결 수락 · 서버 ISN 응답)', flags: { SYN: true, ACK: true }, seq: seqS, ack: seqC });
    seqS += 1;
    emitClientToProxy({ phase: 'TCP', summary: 'TCP ACK (3-Way Handshake 완료 · ESTABLISHED)', flags: { ACK: true }, seq: seqC, ack: seqS });
    totalRtt += 18;

    if (https) {
      const ch = emitClientToProxy({ phase: 'TLS', summary: `TLS 1.3 ClientHello (SNI=${url.host})`, flags: { PSH: true, ACK: true }, seq: seqC, ack: seqS, tlsHandshake: { kind: 'client_hello', sni: url.host } });
      if (ch.aborted === 'ttl') {
        return {
          topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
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
          topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
          responseSummary: {
            ok: false, status: null, statusText: 'ERR_CERT_DATE_INVALID (TLS Alert 45)',
            headers: {}, body: 'L7 프록시의 TLS 인증서가 만료되어 브라우저가 certificate_expired Alert를 보내고 HTTP 요청을 전송하지 않았습니다. 우측 L7 프록시 패널에서 "TLS 인증서 유효"를 켜 보세요.',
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
  }

  // Stage 5: HTTP Request / Response (re-check FW when Keep-Alive skipped TCP SYN)
  const reqProvenance = options.liveFetch ? { l2to6: 'model', l7: liveResult?.corsBlocked ? 'cors-blocked' : 'live-fetch' } : { l2to6: 'model', l7: 'simulated' };

  // Optional Fault 10: Path MTU Black Hole (small packets passed, large DF=1 payload hits narrow ISP link MTU < 1500)
  const linkMtu = Number(devs.inet.cfg.linkMtu) || 1500;
  if (linkMtu < 1500) {
    frameSeq++;
    const initTtl = Number(devs.pc.cfg.initialTtl) || 64;
    const m1 = addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'pc', to: 'sw', provenance: reqProvenance,
      summaryKo: `PC → L2 스위치: 대용량 DF=1 데이터 패킷 송신 (1480B > 중간 링크 MTU ${linkMtu}B)`,
      actionLog: [`IPv4 DF=1 (Don't Fragment), 패킷 크기 1480B (MSS 1440B)`],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: { ...reqHeaders, 'X-Payload-Sim': '1480B-DF1' }, body }, encryptedTls: https }
    });
    const m2 = addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'sw', to: 'nat', provenance: reqProvenance, prevHop: m1,
      summaryKo: 'L2 스위치 → L3 NAT 라우터: 1480B DF=1 프레임 전달',
      actionLog: ['LAN MTU 1500B 정상 통과'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: { ...reqHeaders, 'X-Payload-Sim': '1480B-DF1' }, body }, encryptedTls: https }
    });
    addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'nat', to: 'inet', status: 'drop', provenance: reqProvenance, prevHop: m2,
      summaryKo: `인터넷 라우터 MTU 초과 폐기: 1480B DF=1 > 터널 링크 MTU ${linkMtu}B`,
      actionLog: [`DF=1이므로 라우터가 임의 단편화 불가 → 패킷 DROP`, devs.inet.cfg.allowIcmpFragNeeded ? `ICMP Type 3 Code 4 (Next-Hop MTU=${linkMtu}) 회신 허용됨` : '방화벽이 ICMP Type 3 Code 4를 차단 → MTU Black Hole 발생!'],
      frameSpec: { kind: 'tcp', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 1, srcPort: natSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: { ...reqHeaders, 'X-Payload-Sim': '1480B-DF1' }, body }, encryptedTls: https }
    });
    if (!devs.inet.cfg.allowIcmpFragNeeded) {
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'MTU Black Hole (PMTUD Blocked · Timeout)',
          headers: {}, body: `TCP 3-Way와 TLS 핸드셰이크는 작은 패킷이라 성공했지만, 대용량 HTTP 패킷(1480B, DF=1)이 ISP 링크 MTU(${linkMtu}B)에서 폐기되고 ICMP Fragmentation Needed(Type 3 Code 4)까지 차단되어 연결이 멈췄습니다. 우측 인터넷 라우터 패널에서 "ICMP Fragmentation Needed 허용"을 켜 PMTUD 복구를 확인해 보세요.`,
          rttMs: 3000, provenance: 'simulated',
          browserPreview: { title: 'MTU Black Hole (연결 멈춤)', html: `<p class="mini-err">작은 핸드셰이크는 성공했지만 <b>1480B &gt; MTU ${linkMtu}B</b> 패킷이 폐기되고 ICMP Type 3 Code 4가 차단되었습니다.</p>`, cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
    // PMTUD works! Router returns ICMP Type 3 Code 4 via inet -> nat -> sw -> pc
    frameSeq++;
    const p1 = addHop({
      frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'inet', to: 'nat', status: 'modify',
      summaryKo: `인터넷 라우터 → NAT 라우터: ICMP Type 3 Code 4 (Next-Hop MTU=${linkMtu}B) 송신`,
      actionLog: [`PMTUD 안내: Next-Hop MTU = ${linkMtu} bytes (RFC 1191)`],
      frameSpec: { kind: 'icmp', dstMac: devs.nat.wanMac, srcMac: devs.inet.mac, srcIp: devs.inet.ip, dstIp: devs.nat.wanIp, ttl: 64, icmp: { type: 3, code: 4, nextHopMtu: linkMtu, info: `Frag Needed MTU=${linkMtu}` } }
    });
    const p2 = addHop({
      frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'nat', to: 'sw', status: 'modify', prevHop: p1,
      summaryKo: 'NAT 라우터 → L2 스위치: ICMP Fragmentation Needed를 PC 사설 IP로 역변환',
      actionLog: [`NAPT 역변환 → ${devs.pc.ip}`, 'TTL 64 → 63'],
      frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.inet.ip, dstIp: devs.pc.ip, ttl: 63, icmp: { type: 3, code: 4, nextHopMtu: linkMtu, info: `Frag Needed MTU=${linkMtu}` } }
    });
    addHop({
      frameId: frameSeq, phase: 'ICMP', direction: 'res', from: 'sw', to: 'pc', prevHop: p2,
      summaryKo: `L2 스위치 → PC: ICMP MTU=${linkMtu} 수신 → 커널이 TCP MSS를 ${linkMtu - 40}B로 자동 축소 후 재전송`,
      actionLog: [`PMTUD 성공: 경로 MTU ${linkMtu}B 학습 → MSS 1460 → ${linkMtu - 40}B 조정`],
      frameSpec: { kind: 'icmp', dstMac: devs.pc.mac, srcMac: devs.nat.mac, srcIp: devs.inet.ip, dstIp: devs.pc.ip, ttl: 63, icmp: { type: 3, code: 4, nextHopMtu: linkMtu, info: `Frag Needed MTU=${linkMtu}` } }
    });
    totalRtt += 16;
  }

  // Optional Fault 11: Congested ISP link packet loss -> 3x Dup ACK -> TCP Fast Retransmit
  if (devs.inet.cfg.dropOnce) {
    frameSeq++;
    const initTtl = Number(devs.pc.cfg.initialTtl) || 64;
    const d1 = addHop({
      frameId: frameSeq, phase: 'TCP', direction: 'req', from: 'pc', to: 'sw', provenance: reqProvenance,
      summaryKo: `PC → L2 스위치: 첫 데이터 세그먼트 송신 (Seq=${seqC})`,
      actionLog: [`원본 전송 Seq=${seqC} (이후 ISP 혼잡 링크에서 유실 예정)`],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https }
    });
    const d2 = addHop({
      frameId: frameSeq, phase: 'TCP', direction: 'req', from: 'sw', to: 'nat', provenance: reqProvenance, prevHop: d1,
      summaryKo: 'L2 스위치 → L3 NAT 라우터: 데이터 세그먼트 전달',
      actionLog: ['L2 포워딩 정상'],
      frameSpec: { kind: 'tcp', dstMac: devs.nat.mac, srcMac: devs.pc.mac, srcIp: devs.pc.ip, dstIp: resolvedIp, ttl: initTtl, srcPort: clientSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https }
    });
    const d3 = addHop({
      frameId: frameSeq, phase: 'TCP', direction: 'req', from: 'nat', to: 'inet', status: 'modify', provenance: reqProvenance, prevHop: d2,
      summaryKo: 'L3 NAT 라우터 → 인터넷 라우터: SNAT 변환 후 ISP 백본 진입',
      actionLog: ['SNAT 및 TTL -1 적용'],
      frameSpec: { kind: 'tcp', dstMac: devs.inet.mac, srcMac: devs.nat.wanMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 1, srcPort: natSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https }
    });
    addHop({
      frameId: frameSeq, phase: 'TCP', direction: 'req', from: 'inet', to: 'fw', status: 'drop', provenance: reqProvenance, prevHop: d3,
      summaryKo: `ISP 혼잡 패킷 손실 (DROP): Seq=${seqC} 세그먼트 유실!`,
      actionLog: [`큐 혼잡으로 Seq=${seqC} 패킷 1개 유실`, '후속 세그먼트 도착 시 서버가 Dup ACK(ack=' + seqC + ') 3회 반송'],
      frameSpec: { kind: 'tcp', dstMac: devs.fw.mac, srcMac: devs.inet.egressMac, srcIp: devs.nat.wanIp, dstIp: resolvedIp, ttl: initTtl - 2, srcPort: natSport, dstPort, seq: seqC, ack: seqS, flags: { PSH: true, ACK: true }, http: { isResponse: false, method, path: url.path, headers: reqHeaders, body }, encryptedTls: https }
    });
    emitProxyToClient({
      phase: 'TCP',
      summary: `3× Dup ACK (ack=${seqC} 누락 알림 → Fast Retransmit 유도)`,
      flags: { ACK: true },
      seq: seqS,
      ack: seqC,
      status: 'modify'
    });
    totalRtt += 42;
  }

  // Check if cross-origin non-simple request requires an OPTIONS CORS Preflight (per L7-07)
  const originHdr = Object.entries(reqHeaders).find(([k]) => k.toLowerCase() === 'origin')?.[1];
  const isCrossOrigin = Boolean(originHdr && originHdr !== `${url.protocol}//${url.host}`);
  const ctHdr = Object.entries(reqHeaders).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '';
  const needsPreflight = !options.liveFetch && isCrossOrigin && (method !== 'GET' || ctHdr.toLowerCase().includes('application/json'));
  if (needsPreflight) {
    const preHeaders = {
      Host: url.host,
      Origin: originHdr,
      'Access-Control-Request-Method': method,
      'Access-Control-Request-Headers': 'content-type'
    };
    const preOut = emitClientToProxy({
      phase: 'CORS',
      summary: `CORS Preflight: OPTIONS ${url.path} (Origin=${originHdr})`,
      flags: { PSH: true, ACK: true },
      seq: seqC,
      ack: seqS,
      http: { isResponse: false, method: 'OPTIONS', path: url.path, headers: preHeaders, body: '' },
      encryptedTls: https,
      provenance: reqProvenance,
      checkFw: options.useKeepAlive
    });
    if (preOut.aborted === 'ttl') {
      return { topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables, responseSummary: { ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)', headers: {}, body: 'TTL=1 설정으로 폐기되었습니다.', rttMs: totalRtt + 4, provenance: 'simulated' }, deviceTablesAfter: devs };
    }
    if (preOut.aborted === 'fw') return makeFwAbortResp(preOut.action);
    seqC += 80;
    const preApi = [devs.api1, devs.api2].find(d => d.cfg.healthy) || devs.api1;
    const allowOrigin = preApi.cfg.corsAllowOrigin || '';
    const preOk = Boolean(allowOrigin && (allowOrigin === '*' || allowOrigin === originHdr));
    const preResHeaders = preOk
      ? { 'Access-Control-Allow-Origin': allowOrigin, 'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' }
      : { Server: 'AtlasAPI/1.0' };
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'CORS', direction: 'req', from: 'proxy', to: preApi.id, status: 'modify', prevHop: preOut.lastHop,
      summaryKo: `L7 프록시 → ${preApi.name}: OPTIONS Preflight 전달`,
      actionLog: [`Origin: ${originHdr}`, `Access-Control-Request-Method: ${method}`],
      frameSpec: { kind: 'tcp', dstMac: preApi.mac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: preApi.ip, ttl: 64, srcPort: 48190, dstPort: 8080, seq: 2800, ack: 1, flags: { PSH: true, ACK: true }, http: { isResponse: false, method: 'OPTIONS', path: url.path, headers: preHeaders, body: '' } }
    });
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'CORS', direction: 'res', from: preApi.id, to: 'proxy', status: preOk ? 'pass' : 'reject',
      summaryKo: preOk ? `${preApi.name} → L7 프록시: Preflight 허용 (204 No Content · ACAO: ${allowOrigin})` : `${preApi.name} → L7 프록시: Access-Control-Allow-Origin 누락 응답`,
      actionLog: [preOk ? `Access-Control-Allow-Origin: ${allowOrigin}` : 'Access-Control-Allow-Origin 헤더 없음'],
      frameSpec: { kind: 'tcp', dstMac: devs.proxy.mac, srcMac: preApi.mac, srcIp: preApi.ip, dstIp: devs.proxy.ip, ttl: 64, srcPort: 8080, dstPort: 48190, seq: 1, ack: 2880, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: 204, statusText: 'No Content', headers: preResHeaders, body: '' } }
    });
    const preFinal = emitProxyToClient({
      phase: 'CORS',
      summary: preOk ? 'OPTIONS Preflight 통과 (204) → 브라우저가 본 요청 POST 허용' : 'OPTIONS Preflight 응답에 ACAO 누락 → 브라우저가 본 요청(POST) 전송을 차단',
      flags: { PSH: true, ACK: true },
      seq: seqS,
      ack: seqC,
      status: preOk ? 'pass' : 'reject',
      http: { isResponse: true, status: 204, statusText: 'No Content', headers: preResHeaders, body: '' },
      encryptedTls: https,
      provenance: { l2to6: 'model', l7: preOk ? 'simulated' : 'cors-blocked' }
    });
    seqS += 60;
    totalRtt += 16;
    if (!preOk) {
      preFinal.summaryKo = '브라우저 CORS Preflight 차단: OPTIONS 응답에 Access-Control-Allow-Origin이 없어 실제 POST 요청을 보내지 않고 중단했습니다.';
      preFinal.actionLog.push(`요청 Origin: ${originHdr}`, 'Preflight(OPTIONS) 실패 → 실제 POST /api/orders 미전송');
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
        responseSummary: {
          ok: false, status: null, statusText: 'CORS Blocked (OPTIONS Preflight Failed)',
          headers: preResHeaders,
          body: `교차 출처(${originHdr})의 ${method} + JSON 요청을 보내기 전 브라우저가 먼저 OPTIONS Preflight를 보냈으나, 서버 응답에 Access-Control-Allow-Origin 헤더가 없어 본 요청 전송이 차단되었습니다. 우측 API 서버 패널에서 CORS 허용을 "*"로 복구해 보세요.`,
          rttMs: totalRtt, provenance: 'cors-blocked',
          browserPreview: { title: 'CORS Preflight Blocked (OPTIONS)', html: `<p class="mini-err">브라우저의 <code>OPTIONS ${url.path}</code> Preflight 검사에서 <code>Access-Control-Allow-Origin</code> 누락으로 차단되었습니다.</p>`, cookies: [], cache: 'none' }
        },
        deviceTablesAfter: devs
      };
    }
  }

  const httpReqOut = emitClientToProxy({
    phase: 'HTTP',
    summary: `${devs.inet.cfg.dropOnce ? '[Fast Retransmit] ' : linkMtu < 1500 ? '[PMTUD 축소 재전송] ' : ''}${https ? 'HTTPS(암호화) ' : 'HTTP '}${method} ${url.path}`,
    flags: { PSH: true, ACK: true },
    seq: seqC,
    ack: seqS,
    http: { isResponse: false, method, path: url.path, headers: reqHeaders, body },
    encryptedTls: https,
    provenance: reqProvenance,
    checkFw: options.useKeepAlive
  });
  if (httpReqOut.aborted === 'ttl') {
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
      responseSummary: { ok: false, status: null, statusText: 'ICMP Time Exceeded (TTL=0)', headers: {}, body: '클라이언트 초기 TTL이 1이어서 첫 라우터에서 폐기되었습니다.', rttMs: totalRtt + 4, provenance: 'simulated' },
      deviceTablesAfter: devs
    };
  }
  if (httpReqOut.aborted === 'fw') return makeFwAbortResp(httpReqOut.action);
  seqC += 120;

  // Live fetch mode path
  if (options.liveFetch && liveResult) {
    if (liveResult.corsBlocked) {
      // Response travels back to PC over physical links, then PC browser blocks JS reading
      const errRespHop = emitProxyToClient({
        phase: 'HTTP',
        summary: '서버 응답 도달 (Access-Control-Allow-Origin 헤더 누락)',
        flags: { PSH: true, ACK: true },
        seq: seqS,
        ack: seqC,
        http: { isResponse: true, status: 200, statusText: 'OK (No ACAO Header)', headers: { 'X-Atlas-Note': 'Missing Access-Control-Allow-Origin', 'Requested-URL': url.href }, body: JSON.stringify({ error: 'CORS_BLOCKED', detail: liveResult.errorMessage }, null, 2) },
        encryptedTls: https,
        provenance: { l2to6: 'model', l7: 'cors-blocked' },
        status: 'reject'
      });
      errRespHop.phase = 'CORS';
      errRespHop.summaryKo = 'PC 브라우저 CORS 차단: 응답이 PC에 도달했으나 Access-Control-Allow-Origin 누락으로 JS 읽기 거부';
      errRespHop.actionLog.push('실제 호출 URL: ' + url.href, '오류: ' + liveResult.errorMessage);
      return {
        topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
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
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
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

  // Built-in backend path: L7 Proxy round-robin healthcheck -> API #1/#2 -> DB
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
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
      responseSummary: {
        ok: false, status: 503, statusText: 'Service Unavailable',
        headers: { 'Content-Type': 'application/json' }, body: errBody, rttMs: totalRtt + 12, provenance: 'simulated',
        browserPreview: { title: '503 Service Unavailable', html: '<p class="mini-err">L7 프록시 뒤의 API 서버 #1·#2가 모두 비정상(Down) 상태입니다. 우측 패널에서 API 서버를 정상으로 복구해 보세요.</p>', cookies: [], cache: 'no-store' }
      },
      deviceTablesAfter: devs
    };
  }

  const targetApi = healthyApis[rrCounter % healthyApis.length];
  rrCounter += 1;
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
      `라운드 로빈 백엔드 선택: ${targetApi.name} (${targetApi.ip}:8080)`
    ],
    frameSpec: {
      kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: targetApi.ip, ttl: 64,
      srcPort: 48200, dstPort: 8080, seq: 3000, ack: 1, flags: { PSH: true, ACK: true },
      http: { isResponse: false, method, path: url.path, headers: upstreamHeaders, body },
      encryptedTls: internalTls, tlsSeed: 0x33
    }
  });

  let resp = mockBackendResponse(method, url.path, upstreamHeaders, body, targetApi);
  if (resp.needsDb) {
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'DB', direction: 'req', from: targetApi.id, to: 'db',
      summaryKo: `${targetApi.name} → PostgreSQL DB(:5432): 내부망 SQL 질의 전송`,
      actionLog: ['내부 앱→DB 서브넷 통신 (외부 인터넷 접근 불가)', resp.sql],
      frameSpec: { kind: 'tcp', dstMac: devs.db.mac, srcMac: targetApi.mac, srcIp: targetApi.ip, dstIp: devs.db.ip, ttl: 64, srcPort: 52100, dstPort: 5432, seq: 7000, ack: 9000, flags: { PSH: true, ACK: true }, sql: resp.sql }
    });
    if (!devs.db.cfg.healthy) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'res', from: 'db', to: targetApi.id, status: 'reject',
        summaryKo: `PostgreSQL DB → ${targetApi.name}: DB 서비스 중단으로 TCP RST 반환`,
        actionLog: ['PostgreSQL(:5432) 비정상 → Connection refused (TCP RST)', `${targetApi.name}이 HTTP 500 Internal Server Error 생성`],
        frameSpec: { kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.db.mac, srcIp: devs.db.ip, dstIp: targetApi.ip, ttl: 64, srcPort: 5432, dstPort: 52100, seq: 0, ack: 7001, flags: { RST: true, ACK: true } }
      });
      const errBody = JSON.stringify({ error: 'database_unavailable', message: 'PostgreSQL DB(10.10.30.20:5432) 연결 실패 (Connection refused)' }, null, 2);
      resp = {
        status: 500, statusText: 'Internal Server Error', needsDb: true,
        headers: { 'Content-Type': 'application/json', Server: 'AtlasAPI/1.0 (' + targetApi.name + ')' },
        body: errBody,
        preview: { title: '500 Internal Server Error (DB 장애)', html: '<p class="mini-err">PostgreSQL DB(:5432)가 중단되어 API 서버가 HTTP 500 오류를 반환했습니다. 우측 DB 패널에서 서비스를 복구해 보세요.</p>', cookies: [], cache: 'no-store' }
      };
      totalRtt += 6;
    } else {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'res', from: 'db', to: targetApi.id,
        summaryKo: `PostgreSQL DB → ${targetApi.name}: SQL 조회 결과 반환`,
        actionLog: ['SQL 실행 완료 · 결과 행 반환'],
        frameSpec: { kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.db.mac, srcIp: devs.db.ip, dstIp: targetApi.ip, ttl: 64, srcPort: 5432, dstPort: 52100, seq: 9000, ack: 7060, flags: { PSH: true, ACK: true }, sql: 'ROW_RESULT OK (2 rows)' }
      });
      totalRtt += 8;
    }
  }

  frameSeq++;
  addHop({
    frameId: frameSeq, phase: 'HTTP', direction: 'res', from: targetApi.id, to: 'proxy', status: resp.status >= 500 ? 'reject' : 'pass',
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
    status: resp.status >= 500 ? 'reject' : 'pass',
    http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body },
    encryptedTls: https
  });
  totalRtt += 16;

  // Check simulated CORS block when cross-origin Origin header is present and ACAO missing (simple GET)
  const acao = resp.headers['Access-Control-Allow-Origin'];
  if (isCrossOrigin && (!acao || (acao !== '*' && acao !== originHdr))) {
    finalResHop.status = 'reject';
    finalResHop.phase = 'CORS';
    finalResHop.provenance = { l2to6: 'model', l7: 'cors-blocked' };
    finalResHop.summaryKo = '브라우저 CORS 차단: 서버 응답이 PC에 도착했으나 Access-Control-Allow-Origin 헤더가 없어 JS 읽기가 거부되었습니다.';
    finalResHop.actionLog.push(`요청 Origin: ${originHdr}`, '서버 응답은 PC에 도착했지만 브라우저 보안 엔진이 L7에서 차단함');
    return {
      topologyId: topology.id, mode: reqSpec.tab, requestSpec: reqSpec, hops, runtimeTables,
      responseSummary: {
        ok: false, status: resp.status, statusText: 'CORS Blocked by Browser (HTTP ' + resp.status + ' 수신 후 차단)',
        headers: resp.headers, body: `요청 Origin(${originHdr})과 서버 출처가 다른데 응답에 Access-Control-Allow-Origin 헤더가 없어 브라우저가 JS 접근을 차단했습니다. 우측 API 서버 패널에서 CORS 허용을 "*"로 복구해 보세요.`,
        rttMs: totalRtt, provenance: 'cors-blocked',
        browserPreview: { title: 'CORS Policy Blocked', html: `<p class="mini-err">브라우저가 <code>${originHdr}</code>의 교차 출처 응답 읽기를 차단했습니다.</p>`, cookies: [], cache: 'none' }
      },
      deviceTablesAfter: devs
    };
  }

  // Browser automatic 301 redirect follow: GET /old-shop (301) -> GET /products (200 OK) over Keep-Alive
  if (reqSpec.tab === 'browser' && resp.status === 301 && resp.headers.Location) {
    const nextUrl = parseUrlSafe(resp.headers.Location, https);
    const nextPath = nextUrl.path || '/products';
    seqS += 120;
    const redirReq = emitClientToProxy({
      phase: 'HTTP',
      summary: `[301 리다이렉트 자동 이동] ${https ? 'HTTPS ' : 'HTTP '}GET ${nextPath}`,
      flags: { PSH: true, ACK: true },
      seq: seqC,
      ack: seqS,
      http: { isResponse: false, method: 'GET', path: nextPath, headers: { ...reqHeaders, Host: nextUrl.host }, body: '' },
      encryptedTls: https,
      provenance: reqProvenance
    });
    seqC += 100;
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'req', from: 'proxy', to: targetApi.id, status: 'modify', prevHop: redirReq.lastHop,
      summaryKo: `L7 프록시 → ${targetApi.name}: 리다이렉트 목적지 GET ${nextPath} 전달`,
      actionLog: [`Location 헤더(${resp.headers.Location}) 추적 완료`],
      frameSpec: { kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.proxy.mac, srcIp: devs.proxy.ip, dstIp: targetApi.ip, ttl: 64, srcPort: 48200, dstPort: 8080, seq: 3120, ack: 100, flags: { PSH: true, ACK: true }, http: { isResponse: false, method: 'GET', path: nextPath, headers: upstreamHeaders, body: '' }, encryptedTls: internalTls, tlsSeed: 0x35 }
    });
    resp = mockBackendResponse('GET', nextPath, upstreamHeaders, '', targetApi);
    if (resp.needsDb && devs.db.cfg.healthy) {
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'req', from: targetApi.id, to: 'db',
        summaryKo: `${targetApi.name} → PostgreSQL DB(:5432): 리다이렉트 목적지 SQL 조회`,
        actionLog: [resp.sql],
        frameSpec: { kind: 'tcp', dstMac: devs.db.mac, srcMac: targetApi.mac, srcIp: targetApi.ip, dstIp: devs.db.ip, ttl: 64, srcPort: 52100, dstPort: 5432, seq: 7000, ack: 9000, flags: { PSH: true, ACK: true }, sql: resp.sql }
      });
      frameSeq++;
      addHop({
        frameId: frameSeq, phase: 'DB', direction: 'res', from: 'db', to: targetApi.id,
        summaryKo: `PostgreSQL DB → ${targetApi.name}: SQL 조회 결과 반환`,
        actionLog: ['SQL 실행 완료'],
        frameSpec: { kind: 'tcp', dstMac: targetApi.mac, srcMac: devs.db.mac, srcIp: devs.db.ip, dstIp: targetApi.ip, ttl: 64, srcPort: 5432, dstPort: 52100, seq: 9000, ack: 7060, flags: { PSH: true, ACK: true }, sql: 'ROW_RESULT OK (2 rows)' }
      });
      totalRtt += 8;
    }
    frameSeq++;
    addHop({
      frameId: frameSeq, phase: 'HTTP', direction: 'res', from: targetApi.id, to: 'proxy',
      summaryKo: `${targetApi.name} → L7 프록시: HTTP ${resp.status} ${resp.statusText} (리다이렉트 최종 응답)`,
      actionLog: [`301 → ${resp.status} 리다이렉트 최종 응답`],
      frameSpec: { kind: 'tcp', dstMac: devs.proxy.mac, srcMac: targetApi.mac, srcIp: targetApi.ip, dstIp: devs.proxy.ip, ttl: 64, srcPort: 8080, dstPort: 48200, seq: 100, ack: 3220, flags: { PSH: true, ACK: true }, http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body }, encryptedTls: internalTls, tlsSeed: 0x39 }
    });
    emitProxyToClient({
      phase: 'HTTP',
      summary: `HTTP ${resp.status} ${resp.statusText} (301 → 200 리다이렉트 완료)`,
      flags: { PSH: true, ACK: true },
      seq: seqS,
      ack: seqC,
      http: { isResponse: true, status: resp.status, statusText: resp.statusText, headers: resp.headers, body: resp.body },
      encryptedTls: https
    });
    if (resp.preview) {
      resp = {
        ...resp,
        preview: {
          ...resp.preview,
          title: `301 → 200 자동 이동 · ${resp.preview.title}`,
          html: `<p style="font-size:11px;color:var(--accent);margin:0 0 5px">↪ <code>/old-shop</code> (301) → <code>${nextPath}</code> (200 OK)</p>` + resp.preview.html
        }
      };
    }
    totalRtt += 18;
  }

  // Stage 6: TCP FIN when Keep-Alive is disabled
  if (!options.useKeepAlive) {
    emitClientToProxy({ phase: 'FIN', summary: 'TCP FIN, ACK (연결 정상 종료 요청)', flags: { FIN: true, ACK: true }, seq: seqC, ack: seqS + 120 });
    emitProxyToClient({ phase: 'FIN', summary: 'TCP FIN, ACK (종료 수락 · TIME_WAIT)', flags: { FIN: true, ACK: true }, seq: seqS + 120, ack: seqC + 1 });
  }

  return {
    topologyId: topology.id,
    mode: reqSpec.tab,
    requestSpec: reqSpec,
    hops,
    runtimeTables,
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
