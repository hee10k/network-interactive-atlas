(function(){
'use strict';
const enc = new TextEncoder();

function parseMac(mac) {
  return String(mac || '00:00:00:00:00:00').split(':').map(x => parseInt(x, 16) & 0xff).slice(0, 6);
}
function parseIp(ip) {
  return String(ip || '0.0.0.0').split('.').map(x => parseInt(x, 10) & 0xff).slice(0, 4);
}
function u16(n) { return [(n >> 8) & 0xff, n & 0xff]; }
function u32(n) { return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]; }
function hex16(n) { return '0x' + (n & 0xffff).toString(16).padStart(4, '0'); }

function onesComplementChecksum(bytes) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) {
    const hi = bytes[i];
    const lo = i + 1 < bytes.length ? bytes[i + 1] : 0;
    sum += (hi << 8) | lo;
  }
  while (sum >>> 16) sum = (sum & 0xffff) + (sum >>> 16);
  return (~sum) & 0xffff;
}

function tcpChecksum(srcIpBytes, dstIpBytes, tcpBytes) {
  const pseudo = new Uint8Array(12 + tcpBytes.length);
  pseudo.set(srcIpBytes, 0);
  pseudo.set(dstIpBytes, 4);
  pseudo[8] = 0;
  pseudo[9] = 6; // TCP
  pseudo[10] = (tcpBytes.length >> 8) & 0xff;
  pseudo[11] = tcpBytes.length & 0xff;
  pseudo.set(tcpBytes, 12);
  return onesComplementChecksum(pseudo);
}

function deterministicCipher(plainBytes, seed = 0x5a) {
  const out = new Uint8Array(plainBytes.length);
  let state = (seed * 2654435761) >>> 0;
  for (let i = 0; i < plainBytes.length; i++) {
    state = (Math.imul(state ^ (i + 17), 1664525) + 1013904223) >>> 0;
    out[i] = plainBytes[i] ^ ((state >>> 24) & 0xff);
  }
  return out;
}

function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

function shiftRanges(ranges, delta) {
  return ranges.map(r => ({ ...r, start: r.start + delta, end: r.end + delta }));
}

function encodeEthernet({ dstMac, srcMac, etherType, vlanId }) {
  const parts = [parseMac(dstMac), parseMac(srcMac)];
  const ranges = [
    { id: 'l2-dst-mac', layer: 'L2', name: 'Dst MAC', value: dstMac, ko: '현재 링크에서 프레임이 향하는 바로 다음 홉 장비의 48비트 물리 주소입니다.', start: 0, end: 6 },
    { id: 'l2-src-mac', layer: 'L2', name: 'Src MAC', value: srcMac, ko: '현재 링크로 프레임을 송신한 장비의 48비트 물리 주소입니다.', start: 6, end: 12 }
  ];
  let off = 12;
  if (vlanId) {
    parts.push(u16(0x8100), u16(vlanId & 0x0fff));
    ranges.push({ id: 'l2-vlan', layer: 'L2', name: '802.1Q VLAN Tag', value: 'VLAN ' + vlanId + ' (TPID 0x8100)', ko: 'Trunk 링크에서 논리 네트워크(VLAN)를 구분하기 위해 삽입된 4바이트 802.1Q 태그입니다.', start: off, end: off + 4 });
    off += 4;
  }
  parts.push(u16(etherType));
  const etLabel = etherType === 0x0800 ? '0x0800 (IPv4)' : etherType === 0x0806 ? '0x0806 (ARP)' : hex16(etherType);
  ranges.push({ id: 'l2-ethertype', layer: 'L2', name: 'EtherType', value: etLabel, ko: '이더넷 페이로드 안에 어떤 상위 프로토콜(IPv4/ARP)이 들어 있는지 알립니다.', start: off, end: off + 2 });
  return { bytes: new Uint8Array(parts.flat()), ranges };
}

function encodeArp({ oper, sha, spa, tha, tpa }) {
  const arr = [
    ...u16(1), ...u16(0x0800), 6, 4, ...u16(oper),
    ...parseMac(sha), ...parseIp(spa), ...parseMac(tha), ...parseIp(tpa)
  ];
  const ranges = [
    { id: 'arp-oper', layer: 'L2', name: 'ARP Operation', value: oper === 1 ? '1 (Request)' : '2 (Reply)', ko: oper === 1 ? 'IP에 해당하는 MAC 주소를 묻는 ARP 요청입니다.' : '자신의 MAC 주소를 알려 주는 ARP 응답입니다.', start: 6, end: 8 },
    { id: 'arp-sha', layer: 'L2', name: 'Sender MAC', value: sha, ko: 'ARP 메시지를 보낸 장비의 MAC 주소입니다.', start: 8, end: 14 },
    { id: 'arp-spa', layer: 'L2', name: 'Sender IP', value: spa, ko: 'ARP 메시지를 보낸 장비의 IPv4 주소입니다.', start: 14, end: 18 },
    { id: 'arp-tha', layer: 'L2', name: 'Target MAC', value: tha, ko: '응답을 받을 대상 MAC(요청 시 00:00:00:00:00:00)입니다.', start: 18, end: 24 },
    { id: 'arp-tpa', layer: 'L2', name: 'Target IP', value: tpa, ko: 'MAC 주소를 알고 싶은 대상 IPv4 주소입니다.', start: 24, end: 28 }
  ];
  return { bytes: new Uint8Array(arr), ranges };
}

function encodeIpv4({ srcIp, dstIp, ttl, protocol, id = 0x4210, payloadLen }) {
  const totalLen = 20 + payloadLen;
  const srcB = parseIp(srcIp);
  const dstB = parseIp(dstIp);
  const hdr = new Uint8Array([
    0x45, 0x00, ...u16(totalLen), ...u16(id), 0x40, 0x00,
    ttl & 0xff, protocol & 0xff, 0x00, 0x00,
    ...srcB, ...dstB
  ]);
  const csum = onesComplementChecksum(hdr);
  hdr[10] = (csum >> 8) & 0xff;
  hdr[11] = csum & 0xff;
  const protoName = protocol === 6 ? '6 (TCP)' : protocol === 17 ? '17 (UDP)' : protocol === 1 ? '1 (ICMP)' : String(protocol);
  const ranges = [
    { id: 'l3-ver', layer: 'L3', name: 'Version / IHL', value: 'IPv4 / 20B (0x45)', ko: '상위 4비트는 IPv4(4), 하위 4비트는 헤더 길이(5×4=20바이트)입니다.', start: 0, end: 1, bitOffset: 0, bitLength: 8 },
    { id: 'l3-len', layer: 'L3', name: 'Total Length', value: totalLen + ' bytes', ko: 'IPv4 헤더 20바이트와 상위 페이로드를 합친 전체 L3 패킷 길이입니다.', start: 2, end: 4 },
    { id: 'l3-flags', layer: 'L3', name: 'Flags (DF)', value: 'Don\'t Fragment (0x4000)', ko: '경로 MTU보다 큰 패킷을 중간에서 임의 분할하지 않도록 표시하는 DF 비트입니다.', start: 6, end: 8 },
    { id: 'l3-ttl', layer: 'L3', name: 'TTL', value: String(ttl), ko: '패킷 생존 홉 수입니다. L3 라우터를 1대 지날 때마다 1 감소하며 0이 되면 폐기됩니다.', start: 8, end: 9 },
    { id: 'l3-proto', layer: 'L3', name: 'Protocol', value: protoName, ko: 'IP 페이로드가 어떤 L4 프로토콜(TCP/UDP/ICMP)인지 지정합니다.', start: 9, end: 10 },
    { id: 'l3-csum', layer: 'L3', name: 'Header Checksum', value: hex16(csum), ko: 'RFC 791 16비트 1의 보수 체크섬입니다. TTL이나 NAT IP가 바뀌면 라우터가 매번 재계산합니다.', start: 10, end: 12 },
    { id: 'l3-src', layer: 'L3', name: 'Src IP', value: srcIp, ko: '출발지 IPv4 주소입니다. NAT 라우터를 통과하면 공인 IP로 변환됩니다.', start: 12, end: 16 },
    { id: 'l3-dst', layer: 'L3', name: 'Dst IP', value: dstIp, ko: '목적지 IPv4 주소입니다. 방화벽 DNAT을 제외하면 종단까지 유지됩니다.', start: 16, end: 20 }
  ];
  return { bytes: hdr, ranges, srcBytes: new Uint8Array(srcB), dstBytes: new Uint8Array(dstB) };
}

function encodeIcmp({ type, code, nextHopMtu, info }) {
  const body = enc.encode(info || 'TTL=0');
  const pkt = new Uint8Array(8 + body.length);
  pkt[0] = type & 0xff;
  pkt[1] = code & 0xff;
  if (nextHopMtu) {
    pkt[6] = (nextHopMtu >> 8) & 0xff;
    pkt[7] = nextHopMtu & 0xff;
  }
  pkt.set(body, 8);
  const csum = onesComplementChecksum(pkt);
  pkt[2] = (csum >> 8) & 0xff;
  pkt[3] = csum & 0xff;
  const typeLabel = type === 11 ? '11 (Time Exceeded)' : type === 3 ? (code === 4 ? '3 (Fragmentation Needed)' : '3 (Dest Unreachable)') : type === 8 ? '8 (Echo Request)' : '0 (Echo Reply)';
  const ranges = [
    { id: 'icmp-type', layer: 'L3', name: 'ICMP Type / Code', value: typeLabel + ' · code ' + code, ko: 'L3 라우터나 호스트가 경로 오류·TTL 만료·MTU 초과를 알리는 제어 메시지입니다.', start: 0, end: 2 },
    { id: 'icmp-csum', layer: 'L3', name: 'ICMP Checksum', value: hex16(csum), ko: 'ICMP 메시지 무결성 검증용 16비트 체크섬입니다.', start: 2, end: 4 }
  ];
  if (nextHopMtu) {
    ranges.push({ id: 'icmp-mtu', layer: 'L3', name: 'Next-Hop MTU (RFC 1191)', value: nextHopMtu + ' bytes', ko: '중간 링크의 최대 MTU 크기입니다. 송신 호스트는 이 값을 받아 TCP MSS를 낮춰 재전송합니다(PMTUD).', start: 6, end: 8 });
  }
  ranges.push({ id: 'icmp-data', layer: 'L3', name: 'ICMP Payload', value: info || 'TTL=0', ko: '오류 원인 패킷의 원본 정보 또는 진단 데이터입니다.', start: 8, end: pkt.length });
  return { bytes: pkt, ranges };
}

function encodeDns({ txId = 0x1a2b, isResponse, domain, answerIp, rcode = 0 }) {
  const flags = isResponse ? (0x8180 | (rcode & 0x0f)) : 0x0100;
  const labels = [];
  for (const part of String(domain || 'shop.example.test').split('.').filter(Boolean)) {
    const b = enc.encode(part);
    labels.push(b.length, ...b);
  }
  labels.push(0);
  const qSection = new Uint8Array([...labels, ...u16(1), ...u16(1)]); // QTYPE=A, QCLASS=IN
  let ansSection = new Uint8Array(0);
  if (isResponse && rcode === 0 && answerIp) {
    ansSection = new Uint8Array([0xc0, 0x0c, ...u16(1), ...u16(1), ...u32(300), ...u16(4), ...parseIp(answerIp)]);
  }
  const hdr = new Uint8Array([
    ...u16(txId), ...u16(flags), ...u16(1), ...u16(ansSection.length ? 1 : 0), ...u16(0), ...u16(0)
  ]);
  const bytes = concatBytes([hdr, qSection, ansSection]);
  const rcodeName = rcode === 0 ? 'NOERROR (0)' : rcode === 3 ? 'NXDOMAIN (3)' : 'RCODE ' + rcode;
  const ranges = [
    { id: 'dns-txid', layer: 'L7', name: 'DNS Transaction ID', value: hex16(txId), ko: '동시에 여러 DNS 질의를 보낼 때 요청과 응답을 짝짓는 16비트 식별자입니다.', start: 0, end: 2 },
    { id: 'dns-flags', layer: 'L7', name: 'DNS Flags / RCODE', value: (isResponse ? 'Response · ' : 'Query · ') + rcodeName, ko: isResponse ? (rcode === 3 ? '해당 도메인 레코드가 존재하지 않는다는 NXDOMAIN 오류 응답입니다.' : '정상 DNS 응답(NOERROR)입니다.') : '재귀 질의 요청(RD=1) 플래그입니다.', start: 2, end: 4 },
    { id: 'dns-qname', layer: 'L7', name: 'DNS Question (QNAME)', value: domain + ' (Type A)', ko: 'RFC 1035 라벨 길이 인코딩으로 직렬화된 조회 도메인 이름입니다.', start: 12, end: 12 + qSection.length }
  ];
  if (ansSection.length) {
    ranges.push({ id: 'dns-answer', layer: 'L7', name: 'DNS Answer RR (A)', value: answerIp + ' (TTL 300s)', ko: '도메인에 매핑된 IPv4 주소와 캐시 유효 시간(TTL)입니다.', start: 12 + qSection.length, end: bytes.length });
  }
  return { bytes, ranges };
}

function encodeUdp({ srcPort, dstPort, payloadBytes, payloadRanges }) {
  const len = 8 + payloadBytes.length;
  const hdr = new Uint8Array([...u16(srcPort), ...u16(dstPort), ...u16(len), 0x00, 0x00]);
  const bytes = concatBytes([hdr, payloadBytes]);
  const ranges = [
    { id: 'l4-sport', layer: 'L4', name: 'UDP Src Port', value: String(srcPort), ko: 'UDP 출발지 포트 번호입니다.', start: 0, end: 2 },
    { id: 'l4-dport', layer: 'L4', name: 'UDP Dst Port', value: String(dstPort), ko: 'UDP 목적지 포트 번호(DNS는 53)입니다.', start: 2, end: 4 },
    { id: 'l4-ulen', layer: 'L4', name: 'UDP Length', value: len + ' bytes', ko: 'UDP 8바이트 헤더와 데이터그램 페이로드를 합친 길이입니다.', start: 4, end: 6 },
    ...shiftRanges(payloadRanges, 8)
  ];
  return { bytes, ranges };
}

function encodeTcp({ srcIpBytes, dstIpBytes, srcPort, dstPort, seq, ack, flags, windowSize = 65535, payloadBytes, payloadRanges }) {
  const flagBits = (flags.FIN ? 0x01 : 0) | (flags.SYN ? 0x02 : 0) | (flags.RST ? 0x04 : 0) | (flags.PSH ? 0x08 : 0) | (flags.ACK ? 0x10 : 0);
  const flagNames = Object.entries(flags).filter(([, v]) => v).map(([k]) => k).join(', ') || 'NONE';
  const hdr = new Uint8Array([
    ...u16(srcPort), ...u16(dstPort),
    ...u32(seq >>> 0), ...u32(ack >>> 0),
    0x50, flagBits, ...u16(windowSize),
    0x00, 0x00, 0x00, 0x00
  ]);
  const full = concatBytes([hdr, payloadBytes]);
  const csum = tcpChecksum(srcIpBytes, dstIpBytes, full);
  full[16] = (csum >> 8) & 0xff;
  full[17] = csum & 0xff;
  const ranges = [
    { id: 'l4-sport', layer: 'L4', name: 'TCP Src Port', value: String(srcPort), ko: '송신 프로세스의 TCP 포트 번호입니다. NAPT 통과 시 외부 임시 포트로 바뀔 수 있습니다.', start: 0, end: 2 },
    { id: 'l4-dport', layer: 'L4', name: 'TCP Dst Port', value: String(dstPort), ko: '수신 서버의 TCP 포트 번호(HTTPS 443, HTTP 80, API 8080, DB 5432)입니다.', start: 2, end: 4 },
    { id: 'l4-seq', layer: 'L4', name: 'Sequence Number', value: String(seq >>> 0), ko: '전송하는 첫 데이터 바이트의 순서 번호로 유실·재조립 기준이 됩니다.', start: 4, end: 8 },
    { id: 'l4-ack', layer: 'L4', name: 'Acknowledgment Number', value: String(ack >>> 0), ko: '상대방으로부터 다음에 받기를 기대하는 시퀀스 번호입니다.', start: 8, end: 12 },
    { id: 'l4-flags', layer: 'L4', name: 'TCP Flags', value: flagNames + ' (0x' + flagBits.toString(16).padStart(2, '0') + ')', ko: '연결 수립(SYN/ACK), 데이터 전달(PSH/ACK), 강제 거부(RST), 정상 종료(FIN)를 제어합니다.', start: 13, end: 14, bitOffset: 104, bitLength: 8 },
    { id: 'l4-win', layer: 'L4', name: 'Window Size', value: String(windowSize), ko: '수신 측이 현재 버퍼로 받아들일 수 있는 흐름 제어 크기입니다.', start: 14, end: 16 },
    { id: 'l4-csum', layer: 'L4', name: 'TCP Checksum', value: hex16(csum), ko: 'IPv4 Pseudo-Header와 TCP 세그먼트 전체를 검증하는 RFC 793 체크섬입니다.', start: 16, end: 18 },
    ...shiftRanges(payloadRanges, 20)
  ];
  return { bytes: full, ranges };
}

function encodeHttp({ isResponse, method, path, status, statusText, headers = {}, body = '' }) {
  const parts = [];
  const ranges = [];
  let off = 0;
  const firstLine = isResponse
    ? `HTTP/1.1 ${status} ${statusText || 'OK'}\r\n`
    : `${method || 'GET'} ${path || '/'} HTTP/1.1\r\n`;
  const flBytes = enc.encode(firstLine);
  parts.push(flBytes);
  ranges.push({
    id: 'l7-start-line',
    layer: 'L7',
    name: isResponse ? 'HTTP Status Line' : 'HTTP Request Line',
    value: firstLine.trim(),
    ko: isResponse ? '서버 처리 결과 상태코드(200/301/401/404/503)를 알리는 첫 줄입니다.' : 'HTTP 메서드, 요청 경로, 프로토콜 버전을 명시하는 요청 첫 줄입니다.',
    start: off,
    end: off + flBytes.length
  });
  off += flBytes.length;

  for (const [k, v] of Object.entries(headers)) {
    const line = `${k}: ${v}\r\n`;
    const lb = enc.encode(line);
    parts.push(lb);
    const koMap = {
      Host: '같은 IP에 여러 도메인이 있을 때 대상 호스트를 구분하는 필수 HTTP/1.1 헤더입니다.',
      Origin: '브라우저가 교차 출처(CORS) 요청 시 현재 웹 페이지의 출처를 서버에 알리는 헤더입니다.',
      Authorization: '클라이언트의 인증 자격 증명(Bearer 토큰 등)을 전달하는 헤더입니다.',
      'X-Forwarded-For': 'L7 리버스 프록시가 원본 클라이언트 IP를 백엔드 API 서버에 전달하기 위해 추가한 헤더입니다.',
      'Access-Control-Allow-Origin': '서버가 어떤 브라우저 출처에 JavaScript 응답 읽기를 허용하는지 선언하는 CORS 헤더입니다.',
      'Set-Cookie': '서버가 브라우저에 세션 쿠키와 보안 속성(HttpOnly, SameSite)을 저장하도록 지시합니다.',
      Location: '3xx 리다이렉트 시 브라우저가 이동해야 할 새 URL을 지정합니다.'
    };
    ranges.push({
      id: 'l7-hdr-' + k.toLowerCase(),
      layer: 'L7',
      name: 'HTTP Header · ' + k,
      value: String(v),
      ko: koMap[k] || `${k} 응용 계층 메타데이터 헤더입니다.`,
      start: off,
      end: off + lb.length
    });
    off += lb.length;
  }
  const sep = enc.encode('\r\n');
  parts.push(sep);
  off += sep.length;

  if (body) {
    const bb = enc.encode(body);
    parts.push(bb);
    ranges.push({
      id: 'l7-body',
      layer: 'L7',
      name: 'HTTP Body',
      value: body.length > 90 ? body.slice(0, 90) + '…' : body,
      ko: '실제 JSON·HTML 업무 데이터가 UTF-8 바이트로 인코딩된 본문입니다.',
      start: off,
      end: off + bb.length
    });
  }
  return { bytes: concatBytes(parts), ranges };
}

function encodeSqlPayload(text) {
  const bytes = enc.encode(text);
  return {
    bytes,
    ranges: [{ id: 'l7-sql', layer: 'L7', name: 'PostgreSQL Wire Query', value: text, ko: 'API 서버와 PostgreSQL DB(:5432) 사이에서 주고받는 내부 SQL 질의·결과 페이로드입니다.', start: 0, end: bytes.length }]
  };
}

function encodeTlsHandshake({ kind, sni, certCn, expired }) {
  if (kind === 'alert') {
    const body = new Uint8Array([0x02, 0x2d]); // Fatal, certificate_expired (45)
    const hdr = new Uint8Array([0x15, 0x03, 0x03, ...u16(body.length)]);
    return {
      bytes: concatBytes([hdr, body]),
      ranges: [
        { id: 'l6-tls-rec', layer: 'L6', name: 'TLS Record (Alert)', value: '0x15 · TLS 1.2/1.3 Record', ko: 'TLS 오류 경고를 전달하는 레코드 헤더(ContentType 0x15)입니다.', start: 0, end: 5 },
        { id: 'l6-tls-alert', layer: 'L6', name: 'TLS Alert Code', value: 'Fatal (2) · certificate_expired (45)', ko: '서버 인증서 유효 기간이 만료되어 클라이언트가 암호 연결을 즉시 중단했습니다.', start: 5, end: 7 }
      ]
    };
  }
  const msgText = kind === 'client_hello'
    ? `TLS1.3 ClientHello SNI=${sni || 'shop.example.test'} ALPN=h2,http/1.1`
    : kind === 'server_hello'
      ? `TLS1.3 ServerHello+Cert CN=${certCn || 'shop.example.test'} Valid=${expired ? 'EXPIRED' : 'OK'}`
      : 'TLS1.3 Finished (VerifyData AEAD)';
  const body = enc.encode(msgText);
  const hdr = new Uint8Array([0x16, 0x03, 0x03, ...u16(body.length)]);
  return {
    bytes: concatBytes([hdr, body]),
    ranges: [
      { id: 'l6-tls-rec', layer: 'L6', name: 'TLS Record (Handshake)', value: '0x16 · Len ' + body.length + 'B', ko: 'TLS 핸드셰이크 메시지를 감싸는 5바이트 TLS 레코드 헤더입니다.', start: 0, end: 5 },
      { id: 'l6-tls-hs', layer: 'L6', name: kind === 'client_hello' ? 'ClientHello (SNI)' : kind === 'server_hello' ? 'ServerHello + Certificate' : 'Handshake Finished', value: msgText, ko: kind === 'client_hello' ? '클라이언트가 접속 도메인(SNI)과 지원 암호군을 서버에 제시합니다.' : kind === 'server_hello' ? '서버가 암호군을 선택하고 공개키 인증서를 전달해 신원을 증명합니다.' : '세션 키 교환 검증을 완료하고 암호화 데이터 전송으로 전환합니다.', start: 5, end: 5 + body.length }
    ]
  };
}

function encodeTlsAppData(plainBytes, plainRanges, seed = 0x5a) {
  const cipher = deterministicCipher(plainBytes, seed);
  const hdr = new Uint8Array([0x17, 0x03, 0x03, ...u16(cipher.length)]);
  const wireBytes = concatBytes([hdr, cipher]);
  const wireRanges = [
    { id: 'l6-tls-rec', layer: 'L6', name: 'TLS Record (AppData)', value: '0x17 · TLS 1.3 · ' + cipher.length + 'B', ko: '암호화된 애플리케이션 데이터를 감싸는 5바이트 TLS 레코드 헤더입니다.', start: 0, end: 5 },
    { id: 'l6-tls-cipher', layer: 'L6', name: 'Encrypted HTTP Payload (AEAD)', value: cipher.length + ' bytes 암호문 (중간 장비 열람 불가)', ko: '외부 회선에서는 HTTP 헤더와 JSON이 암호화되어 라우터·스위치가 내용을 볼 수 없습니다. 상단 "TLS 세션 키로 복호화"를 켜면 평문 바이트를 비교할 수 있습니다.', start: 5, end: 5 + cipher.length }
  ];
  const decBytes = concatBytes([hdr, plainBytes]);
  const decRanges = [
    wireRanges[0],
    ...shiftRanges(plainRanges, 5)
  ];
  return { wireBytes, wireRanges, decBytes, decRanges };
}

function buildFrame(spec) {
  // Returns { bytes, ranges, decryptedBytes?, decryptedRanges? }
  const eth = encodeEthernet({
    dstMac: spec.dstMac,
    srcMac: spec.srcMac,
    etherType: spec.kind === 'arp' ? 0x0806 : 0x0800,
    vlanId: spec.vlanId
  });
  if (spec.kind === 'arp') {
    const arp = encodeArp(spec.arp);
    return {
      bytes: concatBytes([eth.bytes, arp.bytes]),
      ranges: [...eth.ranges, ...shiftRanges(arp.ranges, eth.bytes.length)]
    };
  }

  let l4Wire, l4Dec = null;
  let protocol = 6;
  const srcIpBytes = new Uint8Array(parseIp(spec.srcIp));
  const dstIpBytes = new Uint8Array(parseIp(spec.dstIp));

  if (spec.kind === 'icmp') {
    protocol = 1;
    l4Wire = encodeIcmp(spec.icmp);
  } else if (spec.kind === 'dns') {
    protocol = 17;
    const dns = encodeDns(spec.dns);
    l4Wire = encodeUdp({ srcPort: spec.srcPort, dstPort: spec.dstPort, payloadBytes: dns.bytes, payloadRanges: dns.ranges });
  } else {
    protocol = 6;
    let appWireBytes = new Uint8Array(0);
    let appWireRanges = [];
    let appDecBytes = null;
    let appDecRanges = null;

    if (spec.tlsHandshake) {
      const hs = encodeTlsHandshake(spec.tlsHandshake);
      appWireBytes = hs.bytes;
      appWireRanges = hs.ranges;
    } else if (spec.http) {
      const http = encodeHttp(spec.http);
      if (spec.encryptedTls) {
        const tls = encodeTlsAppData(http.bytes, http.ranges, spec.tlsSeed || 0x5a);
        appWireBytes = tls.wireBytes;
        appWireRanges = tls.wireRanges;
        appDecBytes = tls.decBytes;
        appDecRanges = tls.decRanges;
      } else {
        appWireBytes = http.bytes;
        appWireRanges = http.ranges;
      }
    } else if (spec.sql) {
      const sq = encodeSqlPayload(spec.sql);
      appWireBytes = sq.bytes;
      appWireRanges = sq.ranges;
    }

    l4Wire = encodeTcp({
      srcIpBytes, dstIpBytes,
      srcPort: spec.srcPort, dstPort: spec.dstPort,
      seq: spec.seq || 1000, ack: spec.ack || 0,
      flags: spec.flags || { ACK: true },
      payloadBytes: appWireBytes, payloadRanges: appWireRanges
    });

    if (appDecBytes) {
      l4Dec = encodeTcp({
        srcIpBytes, dstIpBytes,
        srcPort: spec.srcPort, dstPort: spec.dstPort,
        seq: spec.seq || 1000, ack: spec.ack || 0,
        flags: spec.flags || { ACK: true },
        payloadBytes: appDecBytes, payloadRanges: appDecRanges
      });
    }
  }

  const ipWire = encodeIpv4({ srcIp: spec.srcIp, dstIp: spec.dstIp, ttl: spec.ttl ?? 64, protocol, payloadLen: l4Wire.bytes.length });
  const wireBytes = concatBytes([eth.bytes, ipWire.bytes, l4Wire.bytes]);
  const wireRanges = [
    ...eth.ranges,
    ...shiftRanges(ipWire.ranges, eth.bytes.length),
    ...shiftRanges(l4Wire.ranges, eth.bytes.length + ipWire.bytes.length)
  ];

  let decryptedBytes = null;
  let decryptedRanges = null;
  if (l4Dec) {
    const ipDec = encodeIpv4({ srcIp: spec.srcIp, dstIp: spec.dstIp, ttl: spec.ttl ?? 64, protocol, payloadLen: l4Dec.bytes.length });
    decryptedBytes = concatBytes([eth.bytes, ipDec.bytes, l4Dec.bytes]);
    decryptedRanges = [
      ...eth.ranges,
      ...shiftRanges(ipDec.ranges, eth.bytes.length),
      ...shiftRanges(l4Dec.ranges, eth.bytes.length + ipDec.bytes.length)
    ];
  }

  return { bytes: wireBytes, ranges: wireRanges, decryptedBytes, decryptedRanges };
}

function computeHopDiff(prevRanges, currRanges) {
  if (!prevRanges) return currRanges;
  const prevById = Object.fromEntries(prevRanges.map(r => [r.id, r]));
  const reasonMap = {
    'l2-dst-mac': '다음 링크 홉으로 프레임을 보내기 위해 L2 MAC이 교체되었습니다.',
    'l2-src-mac': '패킷을 내보낸 라우터/방화벽의 출력 인터페이스 MAC으로 교체되었습니다.',
    'l3-ttl': 'L3 라우터를 통과하면서 무한 루프 방지를 위해 TTL이 1 감소했습니다.',
    'l3-csum': 'TTL 또는 NAT 주소가 변경되어 IPv4 헤더 체크섬이 다시 계산되었습니다.',
    'l3-src': 'L3 NAT 라우터가 사설 IP를 공인 IP로 SNAT 변환했습니다.',
    'l3-dst': '경계 방화벽이 공인 VIP를 DMZ 내부 프록시 IP로 DNAT 변환했습니다.',
    'l4-sport': 'NAPT 변환 또는 프록시 내부 새 연결 생성으로 출발지 포트가 바뀌었습니다.',
    'l4-dport': '프록시가 내부 백엔드 포트(:8080)로 연결을 열었습니다.',
    'l7-hdr-x-forwarded-for': 'L7 리버스 프록시가 원본 클라이언트 IP를 백엔드에 전달하기 위해 추가했습니다.'
  };
  return currRanges.map(r => {
    const prev = prevById[r.id];
    if (!prev) {
      if (r.id === 'l7-hdr-x-forwarded-for' || (r.layer === 'L7' && prevById['l6-tls-cipher'])) {
        return { ...r, changed: { prev: '(암호문 / 없음)', reason: reasonMap[r.id] || 'L7 프록시 TLS 종료 후 평문 HTTP 계층이 복원되었습니다.' } };
      }
      return r;
    }
    if (prev.value !== r.value) {
      return { ...r, changed: { prev: prev.value, reason: reasonMap[r.id] || '이전 홉 장비 처리를 거치며 값이 변경되었습니다.' } };
    }
    return r;
  });
}

function exportPcap(hops, useDecrypted = false) {
  const valid = (hops || []).map(h => (useDecrypted && h.decryptedBytes) ? h.decryptedBytes : h.bytes).filter(b => b && b.length > 0);
  const totalSize = 24 + valid.reduce((sum, b) => sum + 16 + b.length, 0);
  const buf = new ArrayBuffer(totalSize);
  const dv = new DataView(buf);
  const out = new Uint8Array(buf);
  // Standard libpcap little-endian global header (LINKTYPE_ETHERNET = 1)
  dv.setUint32(0, 0xa1b2c3d4, true);
  dv.setUint16(4, 2, true);
  dv.setUint16(6, 4, true);
  dv.setInt32(8, 0, true);
  dv.setUint32(12, 0, true);
  dv.setUint32(16, 65535, true);
  dv.setUint32(20, 1, true);
  let off = 24;
  const baseSec = Math.floor(Date.now() / 1000);
  for (let i = 0; i < valid.length; i++) {
    const pkt = valid[i];
    const us = (i * 2500) % 1000000;
    const sec = baseSec + Math.floor((i * 2500) / 1000000);
    dv.setUint32(off, sec, true);
    dv.setUint32(off + 4, us, true);
    dv.setUint32(off + 8, pkt.length, true);
    dv.setUint32(off + 12, pkt.length, true);
    out.set(pkt, off + 16);
    off += 16 + pkt.length;
  }
  return out;
}

window.NA = window.NA || {};
window.NA.codec = {
  parseMac,
  parseIp,
  onesComplementChecksum,
  tcpChecksum,
  buildFrame,
  computeHopDiff,
  exportPcap
};
})();
