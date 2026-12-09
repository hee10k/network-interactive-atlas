# Network Interactive Atlas 설계 명세 및 구현 계획

> **대상 저장소**: `/Users/aigo/Projects/network-interactive-atlas` (`https://github.com/hee10k/network-interactive-atlas`)  
> **배포 목표**: GitHub Pages (`main` 브랜치 루트, `.nojekyll`, 외부 CDN·런타임 서버 없는 단일 `index.html`)  
> **자매 프로젝트**: [kubernetes-interactive-atlas](file:///Users/aigo/Projects/kubernetes-interactive-atlas)

---

## 1. 확정된 요구사항 결정 매트릭스 (인터뷰 Q1~Q13)

| 항목 | 확정 사항 | 핵심 설계 반영 |
|---|---|---|
| **독자·범위** | 실무·인프라 통합형 (비전공자·개발자·인프라 입문자) | 브라우저→DNS→방화벽·LB→L2/L3/L4/L7→Linux·VPC·트러블슈팅 일관 흐름 |
| **규모** | 풀스케일 (58개 도식 · 8개 챕터 · 28개 실습) | 엔진·시뮬레이터 우선 4단계 마일스톤(M1~M4)으로 단계적 완성 |
| **아키텍처** | 접근 A (데이터 중심 단일 엔진 + Python SVG 자동 생성기) | `src/` 역할별 순수 JS/CSS + `content/` 구조화 JSON + `scripts/build.py` 단일 HTML 조립 |
| **Q1 실행 모델** | (A) 100% 정적 GitHub Pages 브라우저 내 가상 네트워크 스택 | 설치 없이 누구나 즉시 실행, `PacketTraceEvent[]` 공통 스키마 유지 |
| **Q2 화면 위치** | (A) 상단 2모드 전환 + 양방향 딥링크 | `아틀라스 학습 지도` ↔ `라이브 패킷 시뮬레이터`, 도식에서 프리셋 즉시 실행 |
| **Q3 요청 콘솔** | (B) 듀얼 콘솔(브라우저 + REST API) + 실제 `fetch()` 옵션 | 내장 모의 백엔드 + CORS 허용 외부/`localhost` 실제 HTTP 호출 지원 |
| **Q4 장비 조작** | (A) 실무 토폴로지 프리셋 + 장비 내부 규칙 직접 편집 | ARP·라우팅·NAT·방화벽 ACL·LB 헬스체크·TLS·HTTP 경로 규칙 실시간 수정 |
| **Q5 패킷 깊이** | (C) Wireshark급 계층 Diff 트리 + 실제 바이트 Hex/ASCII 덤프 | 필드 클릭 ↔ 바이트 오프셋 양방향 하이라이트 + 한글 한 줄 해설 |
| **Q6 실제 `fetch()` 경계** | (A) 출처 배지 명확 구분 + CORS 차단 시각화 | `[실제 HTTP 응답]` vs `[프로토콜 모델 합성]` 배지, CORS Preflight 차단 이벤트 시각화 |
| **Q7 프로토콜 범위** | (A) 전체 6단계 라이프사이클 + 캐시·프로토콜 토글 | ARP → DNS → TCP 3-Way → TLS 1.3 → HTTP/프록시/DB → Keep-Alive/FIN |
| **Q8 토폴로지 프리셋** | (A) 실무 핵심 3종 프리셋 | ① 표준 웹 서비스 경로(기본), ② 클라우드 VPC, ③ 사내 LAN·VLAN·DMZ |
| **Q9 시뮬레이터 UI** | (A) 3영역 워크벤치 + 모바일 탭 시트 | 상단 요청·타임라인 / 중앙 토폴로지+장비 드로어 / 하단 계층 Diff + Hex 덤프 |
| **Q10 마일스톤** | (A) 시뮬레이터·엔진 우선 4단계 | M1 기반 엔진 → M2 플래그십 시뮬레이터 → M3 25도식+프리셋2·3 → M4 58도식+28실습 |
| **Q11 TLS 바이트** | (A) 외부 구간 암호문 바이트 + `SSLKEYLOG` 복호화 토글 | TLS Termination 전(암호문) vs 후(내부 평문/mTLS) 바이트 차이 직접 확인 |
| **Q12 장애·브라우저 UI** | (A) 원클릭 장애 프리셋 7종 + 미니 브라우저 결과 카드 | `#atlas/...` ↔ `#sim/...` 통합 브라우저 히스토리(`pushState`/`popstate`) |
| **Q13 첫 진입 화면** | (B) 아틀라스 학습 지도(1장 첫 도식) 기본 노출 | 상단 헤더에 강조된 `라이브 패킷 시뮬레이터` 전환 탭 배치 |

---

## 2. 전역 기술 제약 (Global Constraints)

- **런타임 무의존성**: 빌드 결과 `index.html`은 외부 CDN, npm 패키지, 백엔드 서버 없이 `file://` 및 GitHub Pages HTTPS 정적 호스팅에서 완전히 동작해야 합니다.
- **빌드 도구**: Python 3.11+ 표준 라이브러리(`json`, `pathlib`, `html`, `argparse`, `math`)만 사용합니다.
- **단일 주소 체계 (Single Source of Truth)**: 58개 도식과 라이브 시뮬레이터 전반에서 아래 IP·MAC·포트·도메인 체계를 일관되게 사용합니다.
  - 서비스 도메인: `shop.example.test` (공인 VIP `203.0.113.10:443`)
  - 클라이언트 홈 LAN (`192.168.1.0/24`): PC `192.168.1.10` (`02:aa:bb:00:01:10`), L2 스위치(`SW-01`), 홈 NAT 라우터 LAN `192.168.1.1` (`02:aa:bb:00:01:01`) / WAN `198.51.100.25` (`02:cc:dd:00:02:25`)
  - 재귀 DNS: `198.51.100.53:53` (`02:cc:dd:00:02:53`), 인터넷 백본 라우터 `198.51.100.1` ↔ `203.0.113.1`
  - 서비스 경계 방화벽: 외부 `203.0.113.10:443` ↔ DMZ `10.10.10.1`
  - L7 리버스 프록시/LB: `10.10.10.10:443` (`02:ee:ff:00:10:10`), 백엔드 API `#1 10.10.20.11:8080`, `#2 10.10.20.12:8080`, DB `10.10.30.20:5432`
  - 클라우드 VPC 프리셋: `10.20.0.0/16` (Public `10.20.1.0/24` ALB `10.20.1.10`·NAT GW `10.20.1.20`, Private `10.20.2.0/24` API `10.20.2.11`·RDS `10.20.2.20`)
  - 사내 VLAN 프리셋: VLAN 10 (`10.30.10.0/24`, PC `10.30.10.15`) ↔ VLAN 20 (`10.30.20.0/24`, 서버 `10.30.20.10`)
- **웹 접근성 (WCAG AA) 및 반응형 필수 기준**:
  - Skip Link, 구분된 랜드마크(`header`, `main`, `nav`, `aside[aria-label]`), 모든 아이콘 버튼 `aria-label`, `<dialog closedby="any" aria-labelledby="modal-title">` 및 닫힘 시 포커스 복원, `Enter`(keydown)/`Space`(keyup) 키보드 활성화, `.table-wrapper[role="region"][tabindex="0"]` + `<th scope="col">`.
  - 라이트/다크 고대비 토큰(4.5:1 이상), `forced-colors` 및 `prefers-reduced-motion` 대응, 최소 타깃 크기(데스크탑 24px 이상, 터치 40~44px).
  - 4개 기준 뷰포트(`1440×960`, `820×1024`, `390×844`, `320×640`)에서 문서 및 헤더 가로 오버플로우 0건.
- **브라우저 히스토리 통합**: `#atlas/<viewId>[/<type>/<key>]`와 `#sim/<topologyId>[?preset=<fault>&tab=<browser|rest>]` 모두 `history.pushState` / `popstate` / `hashchange`와 동적 `document.title`로 동기화합니다.
- **콘텐츠 품질 규칙**: 모든 도식에 `#### 동작과 관계`, `#### 핵심 구분` 섹션과 10초 핵심 확인 또는 실습(100%), 공식 참고 자료(RFC·MDN·Linux man·Cloud docs), 모든 요소·관계 한글 해설 45자 이상을 빌드 전 자동 검증합니다.

---

## 3. 시스템 아키텍처 및 디렉터리 구조

```mermaid
flowchart TD
  subgraph Authoring["콘텐츠 및 소스 (Git 저장소)"]
    C["content/ (meta, views/ch01~08, elements, relationships, labs, glossary, diagnostics, topologies)"]
    S["src/ (template.html, styles/, js/state, history, canvas, inspector, packet_codec, sim_engine, sim_ui, app)"]
  end

  subgraph Build["Python 빌드 파이프라인 (표준 라이브러리)"]
    V["scripts/validate.py (스키마·링크·커버리지·주소 일관성 검증)"]
    R["scripts/render_svg.py (4종 SVG 생성: graph, sequence, topology, packet)"]
    B["scripts/build.py (단일 index.html 번들 조립)"]
  end

  subgraph Runtime["단일 index.html (GitHub Pages / file://)"]
    M1["모드 1: 아틀라스 학습 지도 (58개 도식 · 28개 실습 · 진단 표)"]
    M2["모드 2: 라이브 패킷 시뮬레이터 (듀얼 콘솔 · 6단계 스택 · Hex/Diff)"]
    F["선택적 실제 HTTP 호출 (fetch + CORS 차단 이벤트 모델링)"]
  end

  C --> V --> R --> B
  S --> B
  B --> M1
  B --> M2
  M1 <-->|"양방향 딥링크 (#atlas ↔ #sim)"| M2
  M2 -.->|"CORS 허용 URL / localhost"| F
```

### 파일 구조와 단일 책임 경계

```text
/Users/aigo/Projects/network-interactive-atlas/
├── .nojekyll
├── .github/workflows/atlas-test.yml      # CI: validate -> build -> pytest/Playwright E2E
├── README.md                             # 실행, 조작법, 시뮬레이터 안내, GitHub Pages 배포
├── index.html                            # 빌드 산출물 (단일 오프라인 실행형)
├── content/
│   ├── meta.json                         # 8개 챕터, 58개 순서(order), 드릴다운(nav), 참고문헌(references)
│   ├── elements.json                     # 고유 구성요소 해설 (summary, explanation, location, detail, contrast)
│   ├── relationships.json                # 58개 도식의 모든 엣지·단계 한글 해설 (source, target, labelKo, kindCode)
│   ├── views/
│   │   ├── ch01_overview.json            # 1장 (6개)
│   │   ├── ch02_link.json                # 2장 (7개)
│   │   ├── ch03_ip_routing.json          # 3장 (9개)
│   │   ├── ch04_transport.json           # 4장 (8개)
│   │   ├── ch05_app_tls.json             # 5장 (10개)
│   │   ├── ch06_linux.json               # 6장 (6개)
│   │   ├── ch07_security_vpc.json        # 7장 (6개)
│   │   └── ch08_troubleshooting.json     # 8장 (6개)
│   ├── labs.json                         # 28개 실습 (로컬 CLI 명령 + 모의 검증기 + 확인 퀴즈)
│   ├── glossary.json                     # 핵심 용어 사전 + 한글/영문 검색 별칭
│   ├── diagnostics.json                  # 증상별 진단 표 + 혼합 판단 문제 + CLI 치트시트
│   └── topologies.json                   # 시뮬레이터 3종 토폴로지 프리셋 + 7종 장애 프리셋 + 모의 API 라우트
├── src/
│   ├── template.html                     # WCAG AA 시맨틱 셸 (헤더 2모드 탭, 아틀라스 셸, 시뮬레이터 워크벤치, 모달)
│   ├── styles/
│   │   ├── base.css                      # 고대비 라이트/다크 토큰, 접근성, 데스크탑/태블릿/모바일/320px 반응형
│   │   ├── atlas.css                     # 도식 캔버스, 해설 패널, 표 래퍼, 시퀀스 재생기, 실습 카드
│   │   └── simulator.css                 # 3영역 워크벤치, 타임라인 스트립, 장비 드로어, Diff 트리, Hex/ASCII 덤프
│   └── js/
│       ├── state.js                      # 전역 상태, localStorage 저장, 공통 이스케이프/유틸
│       ├── history.js                    # 통합 URL 해시(#atlas, #sim), pushState/popstate/hashchange, 동적 title
│       ├── canvas.js                     # SVG 줌·팬·미니맵·의미적 드릴다운·키보드(Enter/Space) 제어
│       ├── inspector.js                  # 도식/요소/관계/단계/패킷필드 해설, FAQ, 용어 모달, 순차 페이저, 퀴즈
│       ├── packet_codec.js               # RFC 바이트 패커(Eth/VLAN/ARP/IPv4/ICMP/UDP/DNS/TCP/TLS/HTTP) & 체크섬
│       ├── sim_engine.js                 # 6단계 프로토콜 스택 시뮬레이터, 장비 규칙 평가, 장애 주입, 실제 fetch 하이브리드
│       ├── sim_ui.js                     # 듀얼 요청 콘솔, 미니 브라우저 결과 카드, 토폴로지 애니메이션, 양방향 Hex/Diff UI
│       └── app.js                        # 모드 전환, 통합 검색, 진단 표/치트시트 모달, 단축키, 초기화
├── scripts/
│   ├── render_svg.py                     # 4종 결정론적 SVG 렌더러 (graph, sequence, topology, packet)
│   ├── validate.py                       # 전수 데이터·참조·커버리지·주소 체계 검증
│   └── build.py                          # validate -> render_svg -> index.html 단일 파일 조립
└── tests/
    ├── test_schema.py                    # content/ 및 render_svg.py 단위·무결성 테스트
    ├── test_packet_codec.py              # IPv4/TCP 체크섬, 바이트 오프셋, TLS 암복호화 검증 (Node/Playwright 실행)
    └── test_atlas_e2e.py                 # Playwright 전수 검증 (58도식, 시뮬레이터 6단계·장애 7종·Hex, 히스토리, a11y, 4뷰포트)
```

---

## 4. 플래그십 기능 상세 설계: 라이브 패킷 시뮬레이터

### 4.1 핵심 데이터 인터페이스 계약

```js
// 1. 패킷 바이트 오프셋 구간 (양방향 필드 ↔ Hex 하이라이트 기준)
// ByteRange = { id: string, layer: 'L2'|'L3'|'L4'|'L6'|'L7', name: string,
//               value: string, ko: string, start: number, end: number,
//               bitOffset?: number, bitLength?: number,
//               changed?: { prev: string, reason: string } }

// 2. 홉별 패킷 스냅샷 (장비 A -> 장비 B 이동 1건)
// HopSnapshot = {
//   hopIndex: number, frameId: number, phase: 'ARP'|'DNS'|'TCP'|'TLS'|'HTTP'|'DB'|'CORS'|'ICMP',
//   direction: 'req'|'res', fromDevice: string, toDevice: string,
//   summaryKo: string, actionLog: string[], status: 'pass'|'modify'|'drop'|'reject',
//   provenance: { l2to6: 'model', l7: 'simulated'|'live-fetch'|'cors-blocked' },
//   bytes: Uint8Array,                // 실제 전송 바이트 (외부 HTTPS 구간은 TLS 암호문 포함)
//   decryptedBytes?: Uint8Array,      // SSLKEYLOG 토글 활성화 시 복호화 바이트
//   ranges: ByteRange[],              // bytes 기준 계층별 필드·오프셋·이전 홉 대비 Diff
//   decryptedRanges?: ByteRange[]     // 복호화 보기 시 L7 HTTP 필드 오프셋
// }

// 3. 시뮬레이션 전체 트레이스
// SimulationTrace = {
//   topologyId: string, mode: 'browser'|'rest', requestSpec: object,
//   hops: HopSnapshot[],
//   responseSummary: { ok: boolean, status: number|null, statusText: string,
//                      headers: Record<string,string>, body: string,
//                      rttMs: number, provenance: 'simulated'|'live-fetch'|'cors-blocked',
//                      browserPreview?: { title: string, html: string, cookies: string[], cache: string } },
//   deviceTablesAfter: Record<string, object> // 실행 후 갱신된 ARP/MAC/NAT/conntrack 상태
// }
```

### 4.2 결정론적 바이트 패커 (`src/js/packet_codec.js`)

실제 RFC 헤더 크기와 바이트 순서(Big-Endian / Network Byte Order)를 정확히 구현해 Wireshark와 동일한 바이트 구조를 생성합니다.
- **L2 Ethernet II (14B, VLAN 시 18B)**: `Dst MAC (6B)` + `Src MAC (6B)` + `[802.1Q TPID 0x8100 (2B) + TCI/VLAN ID (2B)]` + `EtherType (2B: 0x0800 IPv4 / 0x0806 ARP)`
- **L2.5 ARP (28B)**: `HTYPE(1)`, `PTYPE(0x0800)`, `HLEN(6)`, `PLEN(4)`, `OPER(1 Request / 2 Reply)`, `SHA`, `SPA`, `THA`, `TPA`
- **L3 IPv4 (20B)**: `Version(4b)/IHL(4b)`, `DSCP/ECN`, `Total Length`, `Identification`, `Flags/Frag Offset`, **`TTL`**(라우터 통과 시마다 `-1` 및 Diff 강조), `Protocol(1 ICMP / 6 TCP / 17 UDP)`, **실제 RFC 791 16-bit 1의 보수 Header Checksum**, `Src IP (4B)`, `Dst IP (4B)`
- **L3.5 ICMP (8B)**: `Type(8 Echo Req / 0 Echo Reply / 3 Dest Unreachable / 11 Time Exceeded)`, `Code`, `Checksum`, `Rest of Header`
- **L4 UDP (8B) & DNS Wire Format (RFC 1035)**: `Src/Dst Port`, `Length`, `Checksum`, DNS 헤더(12B `TxID`, `Flags QR/RD/RA/RCODE`, `QDCOUNT`, `ANCOUNT`) + 실제 라벨 길이 인코딩 QNAME(`04 73 68 6f 70 ... 00`) + Answer RR
- **L4 TCP (20B)**: `Src/Dst Port`, `Seq (4B)`, `Ack (4B)`, `Data Offset (4b)` + `Flags (SYN/ACK/FIN/RST/PSH)`, `Window Size`, **IPv4 Pseudo-Header 기반 실제 TCP Checksum**, `Urgent Ptr`
- **L6 TLS 1.3 Record (5B + Payload)**:
  - 핸드셰이크(`0x16 0x03 0x03 <len>`): `ClientHello`에 실제 `SNI` 호스트명 UTF-8 바이트 포함, `ServerHello + Certificate (CN/SAN/만료일)` 또는 `Alert (0x15, certificate_expired)` 생성
  - 애플리케이션 데이터(`0x17 0x03 0x03 <len>`): 외부 HTTPS 구간에서는 HTTP 평문 바이트에 결정론적 키스트림(SHA/FNV 기반 CTR 바이트)을 적용한 **실제 암호문 바이트**를 `bytes`에 담아 "중간 장비에서는 HTTP 내용이 보이지 않음"을 보여 주고, `decryptedBytes`에 복호화된 HTTP 바이트를 함께 제공해 **`TLS 세션 키로 복호화(SSLKEYLOG)` 토글**로 즉시 비교합니다. L7 프록시가 TLS를 종료한 내부 구간(`Proxy → API`)에서는 설정(`평문 HTTP` vs `내부 mTLS`)에 따라 바이트가 그대로 달라집니다.
- **L7 HTTP/1.1 (UTF-8 원문 바이트)**: 실제 요청 라인(`POST /api/orders HTTP/1.1\r\n`), 헤더(`Host`, `User-Agent`, `Authorization`, `X-Forwarded-For`, `Content-Type`, `Content-Length`), JSON/HTML 바디를 실제 UTF-8 바이트로 인코딩하고, 헤더 줄과 바디를 개별 `ByteRange`로 매핑합니다.

### 4.3 6단계 시뮬레이션 엔진 (`src/js/sim_engine.js`)

1. **ARP 단계** (`useArpCache === false`일 때): PC가 기본 게이트웨이 MAC을 알기 위해 L2 브로드캐스트 `ARP Request` → L2 스위치 플러딩 및 MAC 테이블 학습 → 게이트웨이 `ARP Reply` → PC ARP 캐시 갱신.
2. **DNS 단계** (`useDnsCache === false`일 때): PC → NAT 라우터(SNAT) → 재귀 DNS(`UDP 53`) 질의 → A 레코드(`203.0.113.10`) 또는 `NXDOMAIN` 반환.
3. **TCP 3-Way Handshake** (`useKeepAlive === false`일 때): PC ↔ NAT 라우터 ↔ 방화벽(ACL·상태 테이블 등록) ↔ L7 프록시 (`SYN` → `SYN-ACK` → `ACK`). 방화벽에서 포트 443이 `DROP`이면 재전송 타임아웃, `REJECT`이면 `TCP RST` 또는 `ICMP Port Unreachable` 즉시 반환.
4. **TLS 1.3 Handshake** (`https === true`일 때): `ClientHello(SNI)` → `ServerHello + Cert` → `Finished`. 인증서 만료·도메인 불일치 설정 시 `TLS Alert(certificate_expired)`로 연결 종료.
5. **HTTP 요청/응답 & 업스트림 전달**:
   - **내장 모의 모드**: L7 프록시가 TLS 종료 후 `X-Forwarded-For` 헤더를 추가하고 헬스체크가 정상인 업스트림 API 서버(`#1` 또는 `#2`, 라운드로빈)로 내부 TCP/HTTP 전달 → API 서버가 필요 시 DB(`10.10.30.20:5432`) SQL 조회 → 응답 역순 반환(NAT 역변환, 매 홉 MAC 교체·TTL 감소).
   - **실제 `fetch()` 하이브리드 모드** (REST 탭에서 실제 URL 입력 시): 브라우저 `fetch()`로 실제 HTTP 요청을 전송하고, 성공 시 실제 상태코드·노출 응답 헤더·응답 JSON/텍스트 바디·실측 RTT를 L7에 바인딩(`[실제 HTTP 응답]` 배지)하며 L2~L6은 프로토콜 규격 모델로 합성(`[프로토콜 모델 합성]` 배지)합니다. `TypeError`(CORS 차단) 발생 시 `OPTIONS` Preflight / `Access-Control-Allow-Origin` 누락으로 브라우저가 응답을 차단하는 **L7 CORS 차단 이벤트**를 생성해 원인과 해결책, 내장 서버 재시도 버튼을 제시합니다.
   - **브라우저 모드**: HTML 응답 수신 후 필요 시 리다이렉트(301/302), 후속 `/api/products` XHR 호출, `Set-Cookie`·`Cache-Control` 상태를 미니 브라우저 결과 카드로 렌더링합니다.
6. **연결 유지 / 종료**: `useKeepAlive === true`이면 연결 유지 상태 표시, `false`이면 `FIN/ACK` 4-Way 종료.

### 4.4 3종 토폴로지 프리셋 및 7종 원클릭 장애 프리셋

- **토폴로지 프리셋 3종**:
  1. `web-standard` (기본): PC → L2 스위치 → L3 NAT 라우터 → 재귀 DNS → 인터넷 라우터 → 방화벽 → L7 리버스 프록시/LB → API #1/#2 → DB
  2. `cloud-vpc`: 클라이언트 → IGW → Public Subnet(ALB · NAT GW) → NACL / Security Group → Private Subnet(API · RDS)
  3. `vlan-dmz`: 사무실 PC(VLAN 10) → L2 액세스 스위치(802.1Q 태그) → L3 코어 스위치(Inter-VLAN) → DMZ 방화벽 → DMZ 웹/API 서버(VLAN 20)
- **원클릭 장애 주입 프리셋 7종** (각 장애는 실제 장비 설정값을 변경하며, 사용자가 해당 장비 드로어에서 직접 고쳐 다시 전송하면 즉시 정상 복구됨):
  1. `dns-nxdomain`: DNS 서버에서 `shop.example.test` A 레코드 삭제 → DNS `RCODE=3 (NXDOMAIN)`
  2. `fw-block-443`: 방화벽 인바운드 TCP 443 규칙을 `DROP`(또는 `REJECT`)으로 변경 → TCP SYN 타임아웃 / RST
  3. `ttl-exceeded`: 클라이언트 초기 IP TTL을 `1`로 설정 → 첫 L3 라우터에서 `TTL=0` 폐기 및 `ICMP Time Exceeded (Type 11)` 반환
  4. `backend-down`: L7 LB의 API #1·#2 헬스체크 모두 실패 처리 → 프록시가 `HTTP 503 Service Unavailable` 반환
  5. `tls-expired`: L7 프록시 TLS 인증서를 만료 상태로 전환 → `TLS Alert (certificate_expired)`로 핸드셰이크 중단
  6. `cors-block`: 다른 출처(`https://app.other.test`)에서 `Origin` 헤더 포함 요청 + API 서버의 `Access-Control-Allow-Origin` 제거 → `OPTIONS` Preflight / CORS 차단 이벤트 시각화
  7. `arp-miss`: 게이트웨이 ARP 응답 차단 + ARP 캐시 비우기 → L2 `ARP Request` 재시도 실패(L3 진입 불가)

### 4.5 3영역 워크벤치 UI (데스크탑 & 모바일)

- **상단 컨트롤 바**:
  - 토폴로지 선택기(`표준 웹 경로` / `클라우드 VPC` / `사내 VLAN·DMZ`) + 장애 프리셋 드롭다운 + `초기화`
  - 요청 콘솔 탭(`브라우저 주소창` | `REST API 클라이언트`) + 옵션 체크박스(`ARP 캐시`, `DNS 캐시`, `Keep-Alive`, `HTTPS`, `실제 URL 호출`) + `요청 보내기` 버튼
  - 프레임 타임라인 스트립(`#1 ARP Req`, `#2 ARP Rep`, `#3 DNS`, `#4 SYN`, ..., `#12 HTTP 200`) + 재생기(`처음 / 이전 / 재생·일시정지 / 다음 / 속도`)
- **중앙 메인 캔버스**:
  - 장비별 계층 배지(`L2`, `L3`, `L4`, `L7`)가 표시된 인터랙티브 토폴로지 SVG + 패킷 이동 애니메이션 + 현재 활성 링크·장비 강조
  - 장비를 클릭하면 우측 슬라이드 드로어(`장비 설정·상태`)가 열려 ARP 테이블, MAC 테이블, 라우팅 테이블, NAT 매핑, 방화벽 ACL, LB 백엔드 상태, TLS 설정을 실시간으로 확인·수정
  - 브라우저 탭 실행 시 우측 상단(또는 접힘 카드)에 **미니 브라우저 결과 카드**(상태코드, 렌더링 화면, 쿠키·캐시 상태) 표시
- **하단 분석 도크**:
  - **데스크탑(`>720px`)**: 좌측 `계층별 필드 인스펙터`(L2→L3→L4→L6→L7 아코디언, 이전 홉 대비 바뀐 필드 `DIFF` 배지, 출처 배지, `TLS 복호화 보기` 토글, 초보자용 한글 한 줄 해설) + 우측 `실제 바이트 Hex/ASCII 덤프`(16바이트 행, 오프셋, Hex, ASCII, 필드 클릭 ↔ 바이트 구간 양방향 하이라이트)
  - **모바일(`<=720px`)**: 상단 콤팩트 요청 바 + 중앙 토폴로지 + 하단 시트(`계층 필드 | Hex 덤프 | 장비 설정` 3탭 전환, 320px에서도 가로 오버플로우 없음)

---

## 5. 전체 커리큘럼 설계: 8개 챕터 · 58개 도식 · 28개 실습

> 도식 유형: `graph`(구조·관계), `sequence`(시간축 단계), `topology`(물리·클라우드 구간), `packet`(헤더·캡슐화 바이트)  
> `[실습]` 표시는 로컬 CLI 실습 + 모의 시뮬레이터 + 확인 퀴즈가 포함된 28개 핵심 페이지입니다. 나머지 30개 페이지에는 10초 핵심 확인 문제를 100% 배치합니다.

### 1장. 입문 · 웹 요청의 전체 여정과 계층 모델 (6개 · 실습 2개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 1 | `L0-01` | 브라우저에 주소를 입력하면 벌어지는 일 (전체 지도) | `graph` | 실습 | `web-standard` |
| 2 | `L0-02` | 요청 1건의 6단계 시간축 여정 (ARP→DNS→TCP→TLS→HTTP→DB) | `sequence` | - | `web-standard` |
| 3 | `L0-03` | OSI 7계층과 TCP/IP 4계층의 실무 대응 | `graph` | - | - |
| 4 | `L0-04` | 캡슐화와 역캡슐화: 데이터가 봉투에 싸이는 과정 | `packet` | 실습 | `web-standard` |
| 5 | `L0-05` | 대역폭·지연(RTT)·지터·패킷 손실의 구분 | `graph` | - | - |
| 6 | `L0-06` | 홈 LAN·인터넷·클라우드 표준 3-Tier 배치 | `topology` | - | `web-standard` |

### 2장. L1·L2 · 물리 링크, 이더넷, 스위치, VLAN (7개 · 실습 3개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 7 | `L2-01` | L1 물리 매체(UTP·광케이블·Wi-Fi)와 NIC 송수신 | `graph` | - | - |
| 8 | `L2-02` | 이더넷 II 프레임 구조와 MAC 주소 체계 | `packet` | 실습 | `web-standard` |
| 9 | `L2-03` | L2 스위치의 MAC 주소 학습·포워딩·플러딩 | `sequence` | - | `web-standard` |
| 10 | `L2-04` | ARP: IP 주소로 같은 망의 MAC 주소 찾기 | `sequence` | 실습 | `arp-miss` |
| 11 | `L2-05` | 브로드캐스트 도메인과 VLAN(802.1Q 태그) 분리 | `packet` | 실습 | `vlan-dmz` |
| 12 | `L2-06` | Access·Trunk 포트와 Inter-VLAN 라우팅 배치 | `topology` | - | `vlan-dmz` |
| 13 | `L2-07` | L2 루프(Broadcast Storm)와 STP·링크 애그리게이션 | `graph` | - | - |

### 3장. L3 · IP 주소, 서브넷(CIDR), 라우팅, NAT, ICMP (9개 · 실습 4개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 14 | `L3-01` | IPv4 패킷 헤더 구조와 TTL·MTU·프로토콜 번호 | `packet` | - | `web-standard` |
| 15 | `L3-02` | 사설 IP(RFC 1918)·공인 IP·루프백·링크로컬 구분 | `graph` | - | - |
| 16 | `L3-03` | CIDR 서브넷 마스크 계산과 네트워크·호스트 범위 | `graph` | 실습 | - |
| 17 | `L3-04` | 라우터의 라우팅 테이블과 최장 접두사 일치(LPM) | `sequence` | 실습 | `web-standard` |
| 18 | `L3-05` | 홉마다 바뀌는 L2 MAC vs 끝까지 유지되는 L3 IP | `sequence` | - | `web-standard` |
| 19 | `L3-06` | NAT와 NAPT(PAT): 사설 IP의 인터넷 통신 원리 | `sequence` | 실습 | `web-standard` |
| 20 | `L3-07` | ICMP 동작 원리: `ping`과 `traceroute`(TTL=1 초과) | `sequence` | 실습 | `ttl-exceeded` |
| 21 | `L3-08` | IPv6 주소 체계, SLAAC/NDP와 듀얼스택 공존 | `graph` | - | - |
| 22 | `L3-09` | AS(자율 시스템)와 동적 라우팅(OSPF vs BGP) 개요 | `topology` | - | - |

### 4장. L4 · 포트, 소켓, TCP, UDP, 로드밸런싱 (8개 · 실습 4개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 23 | `L4-01` | 포트 번호(Well-known·Ephemeral)와 5-Tuple 소켓 | `graph` | 실습 | - |
| 24 | `L4-02` | UDP 헤더 구조와 DNS·QUIC·실시간 통신 활용 | `packet` | - | `web-standard` |
| 25 | `L4-03` | TCP 세그먼트 헤더(Seq·Ack·Flags·Window·MSS) | `packet` | - | `web-standard` |
| 26 | `L4-04` | TCP 3-Way Handshake와 4-Way 종료(TIME_WAIT) | `sequence` | 실습 | `web-standard` |
| 27 | `L4-05` | TCP 신뢰 전송: 슬라이딩 윈도우와 재전송(SACK) | `sequence` | - | - |
| 28 | `L4-06` | TCP 혼잡 제어(Slow Start·Congestion Avoidance·BBR) | `graph` | - | - |
| 29 | `L4-07` | TCP 연결 거부(RST) vs 방화벽 무응답(Drop) 차이 | `sequence` | 실습 | `fw-block-443` |
| 30 | `L4-08` | L4 로드밸런서(NAT·DSR) vs L7 로드밸런서 비교 | `topology` | 실습 | `backend-down` |

### 5장. L7 · DNS, HTTP/1.1·2·3, TLS/HTTPS, 프록시, CDN (10개 · 실습 5개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 31 | `L7-01` | DNS 계층 구조와 재귀·반복 질의(Root→TLD→Auth) | `sequence` | 실습 | `dns-nxdomain` |
| 32 | `L7-02` | DNS 레코드(A·AAAA·CNAME·NS·MX·TXT)와 TTL 캐시 | `graph` | - | - |
| 33 | `L7-03` | TLS 1.3 핸드셰이크, SNI, PKI 인증서 체인 검증 | `sequence` | 실습 | `tls-expired` |
| 34 | `L7-04` | TLS 레코드 암호화와 L7 프록시 TLS Termination | `packet` | - | `web-standard` |
| 35 | `L7-05` | HTTP/1.1 요청·응답 구조, 메서드, 상태코드, Keep-Alive | `packet` | 실습 | `web-standard` |
| 36 | `L7-06` | HTTP/2 멀티플렉싱 vs HTTP/3(QUIC) HOL 블로킹 해결 | `graph` | - | - |
| 37 | `L7-07` | Same-Origin Policy, CORS Preflight, 쿠키 보안 속성 | `sequence` | 실습 | `cors-block` |
| 38 | `L7-08` | HTTP 캐시(Cache-Control·ETag)와 리다이렉트(301·302·307) | `sequence` | - | `web-standard` |
| 39 | `L7-09` | 포워드 vs 리버스 프록시(`X-Forwarded-For`)와 CDN(Anycast) | `topology` | 실습 | `web-standard` |
| 40 | `L7-10` | WebSocket, SSE, gRPC(HTTP/2) 프로토콜 비교 | `sequence` | - | - |

### 6장. Linux 네트워킹 · 커널 데이터패스, 소켓, 방화벽, 컨테이너 (6개 · 실습 3개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 41 | `LNX-01` | Linux 커널 네트워크 스택: NIC→Ring Buffer→netfilter→소켓 | `graph` | - | - |
| 42 | `LNX-02` | `ip` 명령 체계(`ip link`·`ip addr`·`ip route`·`ip neigh`) | `graph` | 실습 | - |
| 43 | `LNX-03` | Linux `netfilter` 5대 훅과 `iptables`/`nftables`·`conntrack` | `sequence` | 실습 | - |
| 44 | `LNX-04` | Network Namespace(`ip netns`), `veth` 페어, Linux Bridge | `topology` | - | - |
| 45 | `LNX-05` | 컨테이너 브리지 네트워크와 쿠버네티스 CNI·VXLAN 연결 | `topology` | - | - |
| 46 | `LNX-06` | `ss`·`lsof`·`tcpdump`로 소켓과 실제 패킷 진단하기 | `graph` | 실습 | - |

### 7장. 보안 · 클라우드(VPC) · 고가용성 네트워크 설계 (6개 · 실습 2개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 47 | `SEC-01` | 상태 기반 방화벽(Stateful FW), ACL, DMZ 망분리 | `topology` | - | `fw-block-443` |
| 48 | `SEC-02` | VPN 터널링 원리(IPsec vs WireGuard)와 오버레이 캡슐화 | `packet` | - | - |
| 49 | `SEC-03` | mTLS(상호 인증)와 Zero Trust 서비스 간 암호화 | `sequence` | - | - |
| 50 | `SEC-04` | 클라우드 VPC: CIDR, Public/Private 서브넷, IGW, NAT GW | `topology` | 실습 | `cloud-vpc` |
| 51 | `SEC-05` | Security Group(Stateful) vs NACL(Stateless) 규칙 평가 | `graph` | 실습 | `cloud-vpc` |
| 52 | `SEC-06` | DDoS(SYN Flood·증폭)와 WAF·Rate Limiting·Anycast 방어 | `graph` | - | - |

### 8장. 실전 트러블슈팅 · 계층별 장애 진단 플레이북 (6개 · 실습 5개)
| 순서 | ID | 제목 | 유형 | 실습 | 시뮬레이터 연동 |
|---:|---|---|---|---|---|
| 53 | `TRB-01` | 네트워크 장애 진단 4단계(이름→경로→포트→응용) | `graph` | 실습 | `web-standard` |
| 54 | `TRB-02` | 사례 1: 도메인은 실패하고 IP만 성공할 때 (DNS 진단) | `sequence` | 실습 | `dns-nxdomain` |
| 55 | `TRB-03` | 사례 2: `Connection refused` vs `Connection timed out` | `sequence` | 실습 | `fw-block-443` |
| 56 | `TRB-04` | 사례 3: TLS 인증서 오류(`x509`)와 SNI·체인 누락 | `sequence` | 실습 | `tls-expired` |
| 57 | `TRB-05` | 사례 4: 리버스 프록시 502 Bad Gateway / 504 Timeout | `sequence` | 실습 | `backend-down` |
| 58 | `TRB-06` | 사례 5: MTU 블랙홀(큰 응답만 멈춤)과 비대칭 라우팅 | `sequence` | - | - |

---

## 6. 4단계 마일스톤 및 Bite-Sized 구현 계획

> **실행 규칙**: 각 마일스톤(M1~M4)이 끝날 때마다 빌드 성공 + 자동화 테스트 통과 + 실제 브라우저 스크린샷 육안 검수 후 로컬 커밋합니다. (원격 푸시는 사용자 승인 시 실행)

### 마일스톤 1 (M1): 저장소 생성 + 빌드/검증/4종 SVG 렌더러 + 접근성·반응형 셸

- [ ] **Task 1.1: 신규 Git 저장소 초기화 및 기본 문서·CI 스캐폴딩**
  - 생성: `/Users/aigo/Projects/network-interactive-atlas/{.nojekyll,README.md,.github/workflows/atlas-test.yml,docs/specs/network-atlas-design.md}`
  - 작업: `git init -b main`, 설계 명세 사본 보관, GitHub Pages용 `.nojekyll` 및 Playwright CI 워크플로 작성 (원격 `gh repo create`는 사용자 확인 후 실행)
  - 검증: `git status` 및 워크플로 YAML 구문 확인 후 초기 커밋

- [ ] **Task 1.2: 데이터 스키마 검증기 (`scripts/validate.py`) 및 단위 테스트 (`tests/test_schema.py`)**
  - 생성: `scripts/validate.py`, `tests/test_schema.py`, 초기 시드 데이터(`content/meta.json`, `content/views/ch01_overview.json`, `content/elements.json`, `content/relationships.json`, `content/glossary.json`, `content/diagnostics.json`, `content/labs.json`, `content/topologies.json`)
  - 검증 규칙: `order` 전수 존재, 모든 `nodes`/`edges`/`steps`/`fields`와 `elements.json`/`relationships.json` 1:1 일치, 한글 해설 45자 이상, `#### 동작과 관계` 및 `#### 핵심 구분` 필수, 금지 제어문자(`\t`, `\r`) 0건
  - 검증: `python3 -m unittest tests/test_schema.py` PASS

- [ ] **Task 1.3: 4종 결정론적 SVG 렌더러 (`scripts/render_svg.py`) + 단일 HTML 빌더 (`scripts/build.py`)**
  - 생성: `scripts/render_svg.py`, `scripts/build.py`
  - 인터페이스: `render_view_svg(view, elements, relationships) -> str` (`graph`, `sequence`, `topology`, `packet` 4종 모두 `data-node`/`data-edge`/`data-step`/`data-actor`/`data-deploy`/`data-route`/`data-field` 속성 및 접근성 라벨 포함)
  - 검증: 4종 샘플 뷰 각각 유효한 XML/SVG 생성 및 `index.html` 빌드 확인

- [ ] **Task 1.4: WCAG AA 셸·반응형 CSS·핵심 아틀라스 JS 엔진 (`src/`)**
  - 생성: `src/template.html`, `src/styles/{base.css,atlas.css}`, `src/js/{state.js,history.js,canvas.js,inspector.js,app.js}`
  - 핵심 구현:
    - 상단 헤더에 `아틀라스 학습 지도`(기본 활성) ↔ `라이브 패킷 시뮬레이터` 2모드 전환 탭 배치
    - `#atlas/...` 및 `#sim/...` 통합 브라우저 히스토리(`pushState`/`popstate`/`hashchange` + 동적 `document.title`)
    - Skip Link, 모든 아이콘 버튼 `aria-label`, `<dialog closedby="any">`, 포커스 복원, `Enter`/`Space` SVG 활성화, 4개 뷰포트(`1440`/`820`/`390`/`320`) 무오버플로우 반응형
  - 검증: `python3 scripts/build.py` + Playwright 기본 셸/접근성/히스토리/4뷰포트 테스트 통과 + 커밋

---

### 마일스톤 2 (M2): 플래그십 '라이브 패킷 시뮬레이터' 완성

- [ ] **Task 2.1: RFC 바이트 패커 및 체크섬 엔진 (`src/js/packet_codec.js`) + 단위 테스트 (`tests/test_packet_codec.py`)**
  - 구현: `encodeEthernet`, `encodeArp`, `encodeIpv4`(실제 RFC 791 헤더 체크섬), `encodeIcmp`, `encodeUdp`, `encodeDnsQuery/Response`, `encodeTcp`(실제 Pseudo-Header 체크섬), `encodeTlsRecord`(ClientHello SNI, ServerHello/Cert, Alert, Application Data 암호문 + `decryptedBytes`), `encodeHttpMessage`(UTF-8 원문 + 줄별 `ByteRange`)
  - 검증: 알려진 RFC 테스트 벡터로 IPv4/TCP 체크섬 0 검증, 모든 `ByteRange`의 `0 <= start < end <= bytes.length` 및 중첩 무결성 검증 PASS

- [ ] **Task 2.2: 6단계 가상 네트워크 스택 엔진 (`src/js/sim_engine.js`)**
  - 구현:
    - 프리셋 1(`web-standard`: PC → L2 스위치 → L3 NAT 라우터 → DNS → 인터넷 라우터 → 방화벽 → L7 프록시/LB → API #1/#2 → DB) 전체 시뮬레이션
    - 6단계(ARP → DNS → TCP 3-Way → TLS 1.3 → HTTP/업스트림/DB → Keep-Alive/FIN) + 캐시/HTTPS 토글
    - 이전 홉 대비 자동 Diff 계산(`diffRanges(prevHop, currHop)` — MAC 교체, TTL `-1`, NAT IP/Port 변환, TLS 복호화, `X-Forwarded-For` 추가 자동 감지)
    - 장비별 내부 상태/규칙 편집 반영 및 **원클릭 장애 프리셋 7종** (`dns-nxdomain`, `fw-block-443`, `ttl-exceeded`, `backend-down`, `tls-expired`, `cors-block`, `arp-miss`)
    - **실제 `fetch()` 하이브리드 실행기**: REST API 탭에서 CORS 허용 외부/`localhost` URL 호출 시 실제 HTTP 응답 바인딩(`[실제 HTTP 응답]` + `[프로토콜 모델 합성]`), CORS 차단 시 L7 CORS Preflight 차단 이벤트 생성

- [ ] **Task 2.3: 3영역 워크벤치 UI + 양방향 Hex/ASCII 덤프 + 장비 드로어 + 미니 브라우저 카드 (`src/js/sim_ui.js`, `src/styles/simulator.css`)**
  - 구현:
    - 듀얼 요청 콘솔(`브라우저 주소창` 탭 + `REST API 클라이언트` 탭) + 미니 브라우저 결과 카드
    - 프레임 타임라인 스트립 + 자동/단계별 재생 컨트롤 + 토폴로지 SVG 패킷 이동 애니메이션(`prefers-reduced-motion` 준수)
    - 장비 클릭 시 내부 테이블/규칙 편집 드로어 (수정 후 즉시 재전송해 장애 해결 확인 가능)
    - 하단 분석 도크: 좌측 `계층별 필드 Diff 트리` + `TLS 세션 키로 복호화(SSLKEYLOG)` 토글 + 한글 해설, 우측 `Hex/ASCII 덤프` 양방향 클릭·키보드 하이라이트(모바일에서는 `계층 필드 | Hex 덤프 | 장비 설정` 탭 시트)

- [ ] **Task 2.4: M2 Playwright E2E 검증 및 스크린샷 검수**
  - 검증: 정상 HTTPS 요청(6단계 생성·TLS 외부 암호문 vs 복호화 토글 vs 내부 평문 확인), 7종 장애 프리셋별 기대 결과(NXDOMAIN, Drop/RST, ICMP Time Exceeded, 503, TLS Alert, CORS 차단, ARP 실패), 장비 규칙 수정 후 정상 복구, 필드↔Hex 양방향 하이라이트, 브라우저/REST 탭 전환, `#atlas`↔`#sim` 뒤로·앞으로 가기, 4개 뷰포트 무오버플로우 검증 및 스크린샷 확인 + 커밋

---

### 마일스톤 3 (M3): 8개 챕터 핵심 뼈대 25도식 + 토폴로지 프리셋 2·3 + 양방향 딥링크

- [ ] **Task 3.1: 시뮬레이터 프리셋 2(`cloud-vpc`) 및 프리셋 3(`vlan-dmz`) 추가**
  - `cloud-vpc`: IGW, Public/Private 서브넷, ALB, NAT GW, Stateful Security Group vs Stateless NACL 규칙 편집 반영
  - `vlan-dmz`: 802.1Q VLAN 태그(`0x8100` 4바이트 삽입/제거가 L2 Hex Dump에 그대로 반영!) + L3 코어 Inter-VLAN 라우팅 + DMZ 방화벽

- [ ] **Task 3.2: 8개 챕터 대표 뼈대 도식 25개 작성 및 시뮬레이터 양방향 딥링크 연결**
  - 챕터별 핵심 도식 2~3개씩(`L0-01~04`, `L2-02·04·05`, `L3-01·03·04·06·07`, `L4-01·04·07·08`, `L7-01·03·05·07`, `LNX-02·03`, `SEC-04·05`, `TRB-01`) 작성
  - 각 도식 해설 패널의 `이 시나리오를 라이브 시뮬레이터에서 실행 ↗` 버튼과 시뮬레이터 장비/계층의 `관련 개념 도식 보기 ↗` 링크를 양방향 연결
  - 검증: `validate.py` + Playwright E2E + 커밋

---

### 마일스톤 4 (M4): 전체 58개 도식 · 28개 실습 · 진단 표 · 치트시트 · 전수 QA 및 GitHub Pages 배포

- [ ] **Task 4.1: 1~4장 잔여 도식 완성 (30개 도식 100% 완성 + 실습 13개)**
  - `ch01`~`ch04` 전체 도식, 요소·관계 해설, 10초 확인 문제, 로컬 CLI 실습(서브넷 계산기·라우팅 LPM·NAT·TCP 상태 모의 실습 포함)
  - 검증: `validate.py` + Playwright E2E + 커밋

- [ ] **Task 4.2: 5~8장 잔여 도식 완성 (58개 도식 100% 완성 + 실습 28개)**
  - `ch05`~`ch08` 전체 도식, DNS·TLS·HTTP·CORS·Linux(`ip`/`nftables`/`ss`/`tcpdump`)·VPC(SG/NACL)·트러블슈팅 플레이북 실습 완성
  - 검증: `validate.py` + Playwright E2E + 커밋

- [ ] **Task 4.3: 통합 검색(한글/영문 별칭), 용어 사전(60+ 용어), 트러블슈팅 진단 표(6종), 혼합 실전 판단 문제(6문항), 실무 CLI 치트시트 완성**
  - `content/glossary.json`, `content/diagnostics.json` 완성 및 접근 가능한 표(`.table-wrapper`) 검증

- [ ] **Task 4.4: 전수 자동 검증(`tests/test_atlas_e2e.py`) + GitHub 원격 저장소 생성 및 GitHub Pages 활성화**
  - 58개 도식 모든 노드·관계·단계·패킷 필드 전수 순회, 시뮬레이터 3종 토폴로지 × 7종 장애 × TLS 복호화 × Hex 양방향 하이라이트, 브라우저 히스토리, WCAG AA 접근성, 4개 뷰포트(`1440`/`820`/`390`/`320`) 오버플로우 0건 검증
  - 사용자 승인 후 `gh repo create hee10k/network-interactive-atlas --public --source=. --push` 및 GitHub Pages 설정 완료

---

## 7. 승인 후 실행 안내

이 설계 명세와 4단계 구현 계획이 의도와 일치하는지 검토해 주세요. 수정할 항목이 있다면 말씀해 주시고, 그대로 진행해도 좋다면 **마일스톤 1(신규 저장소 생성 + 기반 엔진 및 4종 SVG 렌더러)**부터 순서대로 착수할지 알려 주세요.
