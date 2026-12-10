# Network Interactive Atlas

브라우저 요청부터 L1/L2 이더넷·스위치, L3 IP·라우팅·NAT, L4 TCP/UDP·로드밸런싱, L7 DNS·TLS·HTTP·프록시, Linux 네트워킹, 클라우드 VPC, 장애 트러블슈팅까지 지도처럼 탐색하고 **직접 요청을 보내 계층별 패킷 바이트를 눈으로 확인**하는 인터랙티브 네트워크 학습 사이트입니다.

[kubernetes-interactive-atlas](https://github.com/hee10k/kubernetes-interactive-atlas)의 자매 프로젝트로, 외부 CDN이나 백엔드 서버 없이 단일 `index.html` 정적 파일로 실행됩니다.

## 주요 기능

- **아틀라스 학습 지도 (8개 챕터 · 58개 도식 · 28개 실습 · 4종 인터랙티브 SVG)**: `graph`, `sequence`, `topology`, `packet` 도식을 확대·이동·의미적 드릴다운·단계 재생으로 탐색하며, 70개 핵심 용어 사전과 6개 실무 진단 표·혼합 퀴즈를 제공합니다.
- **라이브 패킷 시뮬레이터**:
  - **듀얼 요청 콘솔**: 브라우저 주소창 모드(미니 렌더링 결과 카드 포함) + REST API 클라이언트 모드(내장 모의 서버 + 실제 CORS 허용 외부/`localhost` URL `fetch()` 지원).
  - **6단계 프로토콜 스택 & RFC 바이트 패커**: ARP → DNS → TCP 3-Way Handshake → TLS 1.3 → HTTP/프록시/DB → Keep-Alive/FIN 전 과정의 실제 바이트(Ethernet, 802.1Q, IPv4 Checksum, TCP Pseudo-Header Checksum, DNS Wire, TLS 1.3 Record, UTF-8 HTTP)를 생성합니다.
  - **Wireshark급 양방향 분석 도크 & `.pcap` 내보내기**: 이전 홉 대비 변경 필드(Diff) 강조, TLS 암호문 vs `SSLKEYLOG` 복호화 토글, 필드 클릭 ↔ Hex/ASCII 바이트 오프셋 양방향 하이라이트, 그리고 실제 Wireshark에서 열 수 있는 표준 `libpcap (.pcap)` 바이너리 저장을 제공합니다.
  - **3종 토폴로지 프리셋 & 11종 장애 주입**: 표준 웹 요청(`web-standard`), 클라우드 VPC(`cloud-vpc`), 사내 802.1Q VLAN·DMZ(`vlan-dmz`) 토폴로지에서 우측 전체 높이 장비 패널을 통해 ARP·라우팅·NAT·방화벽·NACL·VLAN Trunk·MTU/PMTUD·패킷 손실(Fast Retransmit)·LB·TLS 규칙을 직접 편집하고 고장·복구를 체험합니다.
- **접근성 및 반응형**: WCAG AA 기준(Skip Link, 랜드마크, `aria-label`, `<dialog closedby="any">`, 키보드 `Enter`/`Space`, 고대비 라이트/다크 모드)과 데스크탑·태블릿·모바일·320px 초소형 화면을 지원합니다.

## 로컬 빌드 및 실행

Python 3.11+ 표준 라이브러리만으로 검증과 빌드가 가능합니다.

```bash
python3 scripts/validate.py
python3 scripts/build.py
python3 -m http.server 8000
```

## 테스트

```bash
python3 -m unittest tests/test_schema.py
python3 tests/test_packet_codec.py
python3 tests/test_atlas_e2e.py
```

## GitHub Pages 배포

`main` 브랜치의 `/ (root)`를 GitHub Pages 소스로 지정하면 `.nojekyll`과 단일 `index.html`이 그대로 정적 배포됩니다.
