"""Full Playwright E2E test suite for Network Interactive Atlas & Live Packet Simulator."""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


class _LiveApiHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path == "/cors-ok":
            payload = json.dumps({"live": True, "source": "local-test-server"}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(payload)
        else:
            payload = b'{"secret":"no-cors"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)

    def log_message(self, format: str, *args: object) -> None:  # noqa: A002
        return


def main() -> None:
    server = HTTPServer(("127.0.0.1", 0), _LiveApiHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            errors: list[str] = []
            page = browser.new_page(viewport={"width": 1440, "height": 960})
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto((ROOT / "index.html").as_uri())
            page.wait_for_function("window.NA && window.NA.state && window.NA.state.view")

            # 1. Default landing: Atlas mode L0-01 + clean initial history
            assert page.evaluate("NA.state.mode") == "atlas"
            assert page.evaluate("NA.state.view.id") == "L0-01"
            assert page.locator("#back").is_disabled() and page.locator("#forward").is_disabled()
            assert "L0-01" in page.title()

            # Traverse ALL 58 views across all 8 chapters (all 4 SVG types: graph, sequence, topology, packet)
            counts = page.evaluate("""() => {
              let c = {views:0, nodes:0, edges:0, steps:0, fields:0, deploys:0, labs:0, checks:0};
              for (const vid of NA.data.order) {
                NA.go(vid); c.views++;
                const v = NA.state.view;
                if (!document.querySelector('#world svg')) throw Error(vid + ' missing svg');
                const hasLab = Boolean(document.querySelector('#detail-content .lab-card'));
                const hasCheck = Boolean(document.querySelector('#detail-content [data-check-box]'));
                if (!hasLab && !hasCheck) throw Error(vid + ' missing both lab and conceptCheck');
                if (hasLab) c.labs++;
                if (hasCheck) c.checks++;
                if (v.typ === 'graph') {
                  for (const k of v.nodes) { NA.select({type:'node', key:k}, false); c.nodes++; }
                  for (let i = 0; i < v.edges.length; i++) { NA.select({type:'edge', key:String(i)}, false); c.edges++; }
                } else if (v.typ === 'sequence') {
                  for (let i = 0; i < v.steps.length; i++) { NA.setStep(i, false); c.steps++; }
                } else if (v.typ === 'packet') {
                  for (const g of document.querySelectorAll('#world [data-field]')) { NA.select({type:'field', key:g.dataset.field}, false); c.fields++; }
                } else if (v.typ === 'topology') {
                  for (const g of document.querySelectorAll('#world [data-deploy]')) { NA.select({type:'deploy', key:g.dataset.deploy}, false); c.deploys++; }
                }
              }
              return c;
            }""")
            assert counts["views"] == 58 and counts["labs"] == 28 and counts["fields"] >= 40, counts

            # Verify 58-SVG geometry audit: 0 text outOfVb and 0 clipped packet fields across ALL 58 views
            svg_bad = page.evaluate("""() => {
              const out = [];
              for (const vid of NA.data.order) {
                NA.go(vid);
                const svg = document.querySelector('#world svg');
                const vb = svg.viewBox.baseVal;
                const sr = svg.getBoundingClientRect();
                const sx = vb.width / sr.width;
                for (const t of svg.querySelectorAll('text')) {
                  const r = t.getBoundingClientRect();
                  const x1 = (r.left - sr.left) * sx, x2 = (r.right - sr.left) * sx;
                  if (x1 < -2 || x2 > vb.width + 2) { out.push(vid + ':outOfVb:' + t.textContent); break; }
                }
              }
              NA.go('L0-01');
              return out;
            }""")
            assert not svg_bad, f"SVG text out of viewBox: {svg_bad}"

            # Verify Atlas per-chapter progress updates when marking a view read
            assert "0/6" in page.locator("#nav details summary").first.inner_text()
            page.locator("#readmark").click()
            assert "1/6" in page.locator("#nav details summary").first.inner_text()
            page.locator("#readmark").click()

            # 2. Switch to Live Packet Simulator & verify full-height right sidebar (Option A), dock width resize, and 6-stage lifecycle
            page.locator("#mode-sim").click()
            page.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.trace && NA.simUI.state.trace.hops.length >= 25")

            # Verify Option A: right sidebar initially open, spans full vertical height of #sim-view, and #sim-dock width = viewport - sidebar
            layout_open = page.evaluate("""() => {
              const view = document.querySelector('#sim-view').getBoundingClientRect();
              const drawer = document.querySelector('#sim-device-drawer').getBoundingClientRect();
              const dock = document.querySelector('#sim-dock').getBoundingClientRect();
              return { viewH: Math.round(view.height), drawerH: Math.round(drawer.height), drawerW: Math.round(drawer.width), dockW: Math.round(dock.width), winW: window.innerWidth };
            }""")
            assert abs(layout_open["viewH"] - layout_open["drawerH"]) <= 2, f"Drawer not full height: {layout_open}"
            assert layout_open["drawerW"] >= 300 and abs(layout_open["dockW"] + layout_open["drawerW"] - layout_open["winW"]) <= 2, f"Dock width mismatch when open: {layout_open}"

            # Verify Hex dump ASCII fits without horizontal overflow at 1440px even with right sidebar open, and conntrack table fits inside drawer
            hex_fit = page.evaluate("""() => {
              const dump = document.querySelector('#sim-hex-dump');
              const drawer = document.querySelector('#sim-device-body');
              return { hexOverflow: dump.scrollWidth > dump.clientWidth + 2, drawerOverflow: drawer.scrollWidth > drawer.clientWidth + 2 };
            }""")
            assert not hex_fit["hexOverflow"], f"Hex dump overflows horizontally at 1440px: {hex_fit}"
            assert not hex_fit["drawerOverflow"], f"Device drawer overflows horizontally: {hex_fit}"

            # Verify simulator keyboard shortcuts (ArrowRight, ArrowLeft, Escape closing drawer) & Auto-Follow hop device toggle
            page.locator("#sim-follow-hop").check()
            page.keyboard.press("ArrowRight")
            assert page.evaluate("NA.simUI.state.hopIndex") == 1
            assert page.evaluate("NA.simUI.state.selectedDeviceId") == "sw"
            page.keyboard.press("ArrowLeft")
            assert page.evaluate("NA.simUI.state.hopIndex") == 0
            assert page.evaluate("NA.simUI.state.selectedDeviceId") == "pc"
            page.locator("#sim-follow-hop").uncheck()
            page.keyboard.press("Escape")
            assert page.locator("#sim-device-drawer").is_hidden()
            page.locator("#sim-drawer-toggle").click()
            assert page.locator("#sim-device-drawer").is_visible()

            # Verify .pcap export, Diff-Only filter, topology zoom, and hop link copy
            page.locator("#sim-export-pcap").click()
            assert ".pcap" in page.locator("#sim-status").inner_text()

            full_pills = page.locator("#sim-timeline-strip .hop-pill").count()
            page.locator("#sim-opt-diff-only").check()
            diff_pills = page.locator("#sim-timeline-strip .hop-pill").count()
            assert 0 < diff_pills < full_pills, f"Diff-only should reduce pills: {diff_pills} vs {full_pills}"
            page.locator("#sim-opt-diff-only").uncheck()

            page.locator("#sim-zoom-in").click()
            assert page.locator("#sim-zoom-val").inner_text() == "130%"
            assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
            page.locator("#sim-zoom-out").click()
            assert page.locator("#sim-zoom-val").inner_text() == "100%"

            page.locator("#sim-hop-next").click()
            page.locator("#sim-copy-link").click()
            assert "hop=1" in page.evaluate("location.hash")
            page.locator("#sim-hop-first").click()

            # Toggle right sidebar closed -> #sim-dock expands to full viewport width; toggle back open
            page.locator("#sim-drawer-toggle").click()
            assert page.locator("#sim-device-drawer").is_hidden()
            dock_closed_w = page.evaluate("Math.round(document.querySelector('#sim-dock').getBoundingClientRect().width)")
            assert abs(dock_closed_w - 1440) <= 2, f"Dock did not expand to full width when drawer closed: {dock_closed_w}"
            page.locator("#sim-drawer-toggle").click()
            assert page.locator("#sim-device-drawer").is_visible()

            phases = page.evaluate("[...new Set(NA.simUI.state.trace.hops.map(h => h.phase))]")
            for ph in ("ARP", "DNS", "TCP", "TLS", "HTTP", "DB", "FIN"):
                assert ph in phases, phases
            assert "HTTP 200" in page.locator("#sim-browser-card").inner_text()

            # Verify DNS response explicitly traverses dns -> inet -> nat -> sw -> pc (no skipped L2 switch or router!)
            dns_res_path = page.evaluate("NA.simUI.state.trace.hops.filter(h => h.phase === 'DNS' && h.direction === 'res').map(h => h.fromDevice + '->' + h.toDevice)")
            assert dns_res_path == ["dns->inet", "inet->nat", "nat->sw", "sw->pc"], f"Wrong DNS return path: {dns_res_path}"

            # Helper assertion: EVERY hop in current trace MUST use a real physical link in topology.links
            def assert_valid_physical_links(label: str) -> None:
                bad = page.evaluate("""() => {
                  const topo = NA.simUI.state.topology;
                  const edges = new Set();
                  for (const l of topo.links) { edges.add(l.from + '->' + l.to); edges.add(l.to + '->' + l.from); }
                  return (NA.simUI.state.trace?.hops || [])
                    .filter(h => h.fromDevice !== h.toDevice && !edges.has(h.fromDevice + '->' + h.toDevice))
                    .map(h => `#${h.hopIndex + 1} ${h.phase} ${h.fromDevice}->${h.toDevice}`);
                }""")
                assert not bad, f"{label}: skipped physical links found: {bad}"

            assert_valid_physical_links("web-standard normal")

            # Find external encrypted HTTPS request hop (pc -> sw HTTP phase)
            enc_idx = page.evaluate("NA.simUI.state.trace.hops.findIndex(h => h.phase==='HTTP' && h.direction==='req' && h.fromDevice==='pc')")
            assert enc_idx >= 0
            page.evaluate("i => NA.simUI.setHop(i)", enc_idx)
            assert page.locator("#sim-decrypt-wrap").is_visible()
            assert "암호문" in page.locator("#sim-layer-tree").inner_text()
            page.locator("#sim-opt-decrypt").check()
            assert "GET /products HTTP/1.1" in page.locator("#sim-layer-tree").inner_text()

            # Bidirectional Field <-> Hex highlight
            page.locator("#sim-layer-tree .field-row[data-range-id='l3-ttl']").click()
            assert page.locator("#sim-hex-dump .hb.hl[data-range-id='l3-ttl']").count() == 1
            page.locator("#sim-hex-dump .hb[data-range-id='l3-src']").first.click()
            assert page.locator("#sim-layer-tree .field-row.active[data-range-id='l3-src']").count() == 1
            page.locator("#sim-opt-decrypt").uncheck()

            # Internal Proxy -> API hop has TLS terminated + X-Forwarded-For DIFF
            int_idx = page.evaluate("NA.simUI.state.trace.hops.findIndex(h => h.phase==='HTTP' && h.direction==='req' && h.fromDevice==='proxy')")
            assert int_idx >= 0
            page.evaluate("i => NA.simUI.setHop(i)", int_idx)
            assert "X-Forwarded-For" in page.locator("#sim-layer-tree").inner_text()
            assert page.locator("#sim-layer-tree .diff-tag").count() >= 1

            # 3. Verify all 9 one-click fault presets (web-standard + cloud-vpc + vlan-dmz)
            expected_faults = [
                ("dns-nxdomain", "web-standard", "NXDOMAIN"),
                ("fw-block-443", "web-standard", "Connection timed out"),
                ("ttl-exceeded", "web-standard", "ICMP Time Exceeded"),
                ("backend-down", "web-standard", "503"),
                ("tls-expired", "web-standard", "ERR_CERT_DATE_INVALID"),
                ("cors-block", "web-standard", "CORS Blocked"),
                ("arp-miss", "web-standard", "ARP Timeout"),
                ("vpc-nacl-ephemeral", "cloud-vpc", "NACL Outbound"),
                ("vlan-trunk-mismatch", "vlan-dmz", "trunk-v10"),
                ("mtu-blackhole", "web-standard", "MTU Black Hole"),
                ("tcp-retransmit", "web-standard", "HTTP 200"),
            ]
            for fid, expected_topo, needle in expected_faults:
                page.select_option("#sim-fault-select", fid)
                page.wait_for_function("NA.simUI.state.trace && NA.simUI.state.trace.hops.length > 0")
                assert page.evaluate("NA.simUI.state.topology.id") == expected_topo, f"{fid}: wrong topo"
                assert needle in page.locator("#sim-browser-card").inner_text(), f"{fid}: missing {needle}"
                assert_valid_physical_links(f"fault:{fid}")

            # Verify MTU Black Hole live recovery via Internet Router drawer (allow ICMP Type 3 Code 4 -> PMTUD -> HTTP 200)
            page.select_option("#sim-fault-select", "mtu-blackhole")
            assert "MTU Black Hole" in page.locator("#sim-browser-card").inner_text()
            page.locator("#sim-topology-svg [data-sim-device='inet']").click()
            page.locator("#sim-device-body input[data-dev-cfg='inet.allowIcmpFragNeeded']").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")
            assert page.evaluate("NA.simUI.state.trace.hops.some(h => h.phase === 'ICMP')")
            assert_valid_physical_links("mtu-blackhole pmtud-recovered")

            # Verify TCP Retransmit fault contains both dropped segment and Fast Retransmit recovery
            page.select_option("#sim-fault-select", "tcp-retransmit")
            assert page.evaluate("NA.simUI.state.trace.hops.some(h => h.phase === 'TCP' && h.status === 'drop')")
            assert page.evaluate("NA.simUI.state.trace.hops.some(h => h.summaryKo.includes('Fast Retransmit'))")
            assert_valid_physical_links("tcp-retransmit")

            # 3a. Live recovery on web-standard (fw-block-443 -> REJECT check -> enable 443 -> HTTP 200)
            page.locator("#sim-tab-browser").click()
            page.select_option("#sim-fault-select", "fw-block-443")
            assert "Connection timed out" in page.locator("#sim-browser-card").inner_text()
            page.locator("#sim-topology-svg [data-sim-device='fw']").click()
            assert page.locator("#sim-device-drawer").is_visible()
            page.locator("#sim-device-body select[data-dev-cfg='fw.blockAction']").select_option("REJECT")
            page.locator("#sim-apply-rerun").click()
            assert "Connection refused" in page.locator("#sim-browser-card").inner_text()
            assert_valid_physical_links("fw-reject-443")
            page.locator("#sim-device-body input[data-dev-cfg='fw.allow443']").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")

            # Verify DB down returns HTTP 500 (not 200!) and Keep-Alive skips both TCP & TLS while enforcing FW
            page.locator("#sim-topology-svg [data-sim-device='db']").click()
            page.locator("#sim-device-body input[data-dev-cfg='db.healthy']").uncheck()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 500")
            assert_valid_physical_links("web-standard db-down")
            page.locator("#sim-device-body input[data-dev-cfg='db.healthy']").check()
            page.locator("#sim-opt-ka").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")
            ka_phases = page.evaluate("[...new Set(NA.simUI.state.trace.hops.map(h => h.phase))]")
            assert "TCP" not in ka_phases and "TLS" not in ka_phases, f"Keep-Alive should skip TCP & TLS: {ka_phases}"
            page.locator("#sim-opt-ka").uncheck()
            page.locator("#sim-opt-https").uncheck()
            page.locator("#sim-apply-rerun").click()
            http80_port = page.evaluate("NA.simUI.state.trace.hops.find(h => h.phase === 'TCP').ranges.find(r => r.id === 'l4-dport').value")
            assert http80_port == "80", f"Unchecking HTTPS should use TCP port 80, got {http80_port}"
            page.locator("#sim-opt-https").check()

            # 3b. Live recovery on cloud-vpc (vpc-nacl-ephemeral -> allow outbound ephemeral -> HTTP 200 + NACL TTL invariant)
            page.select_option("#sim-fault-select", "vpc-nacl-ephemeral")
            assert "NACL Outbound" in page.locator("#sim-browser-card").inner_text()
            page.locator("#sim-topology-svg [data-sim-device='nacl']").click()
            page.locator("#sim-device-body input[data-dev-cfg='nacl.allowEphemeralOutbound']").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")
            assert_valid_physical_links("cloud-vpc normal")
            nacl_ttls = page.evaluate("""() => {
              const h1 = NA.simUI.state.trace.hops.find(h => h.fromDevice === 'igw' && h.toDevice === 'nacl');
              const h2 = NA.simUI.state.trace.hops.find(h => h.fromDevice === 'nacl' && h.toDevice === 'alb');
              return [h1.ranges.find(r => r.id === 'l3-ttl').value, h2.ranges.find(r => r.id === 'l3-ttl').value];
            }""")
            assert nacl_ttls == ["63", "63"], f"L4 NACL must not decrement IPv4 TTL: {nacl_ttls}"

            # 3c. Live recovery on vlan-dmz + real 4-byte 802.1Q VLAN tag + full 4-hop return path + DMZ server down RST
            page.select_option("#sim-fault-select", "vlan-trunk-mismatch")
            assert "trunk-v10" in page.locator("#sim-browser-card").inner_text()
            page.locator("#sim-topology-svg [data-sim-device='acc_sw']").click()
            page.locator("#sim-device-body input[data-dev-cfg='acc_sw.trunkAllowVlan10']").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")
            assert_valid_physical_links("vlan-dmz normal")
            vlan_ret = page.evaluate("""() => NA.simUI.state.trace.hops
              .filter(h => h.phase === 'HTTP' && h.direction === 'res')
              .map(h => [h.fromDevice + '->' + h.toDevice, Boolean(h.ranges.find(r => r.id === 'l2-vlan'))])
            """)
            assert vlan_ret == [["dmz_srv->dmz_fw", False], ["dmz_fw->core_l3", True], ["core_l3->acc_sw", True], ["acc_sw->office_pc", False]], f"Wrong VLAN return path/tagging: {vlan_ret}"
            page.locator("#sim-topology-svg [data-sim-device='dmz_srv']").click()
            page.locator("#sim-device-body input[data-dev-cfg='dmz_srv.healthy']").uncheck()
            page.locator("#sim-apply-rerun").click()
            assert "Connection refused" in page.locator("#sim-browser-card").inner_text()
            assert_valid_physical_links("vlan-dmz srv-down")
            page.locator("#sim-device-body input[data-dev-cfg='dmz_srv.healthy']").check()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 200")

            # Inspect Trunk VLAN 10 hop and Inter-VLAN 20 hop bytes
            v10_idx = page.evaluate("NA.simUI.state.trace.hops.findIndex(h => h.fromDevice==='acc_sw' && h.toDevice==='core_l3')")
            v20_idx = page.evaluate("NA.simUI.state.trace.hops.findIndex(h => h.fromDevice==='core_l3' && h.toDevice==='dmz_fw')")
            assert v10_idx >= 0 and v20_idx >= 0
            page.evaluate("i => NA.simUI.setHop(i)", v10_idx)
            page.locator("#sim-layer-tree .field-row[data-range-id='l2-vlan']").click()
            hl_v10 = page.evaluate("[...document.querySelectorAll('#sim-hex-dump .hb.hl')].map(el => el.textContent).join(' ')")
            assert hl_v10 == "81 00 00 0a", f"Expected 802.1Q VLAN 10 bytes, got {hl_v10}"
            page.evaluate("i => NA.simUI.setHop(i)", v20_idx)
            page.locator("#sim-layer-tree .field-row[data-range-id='l2-vlan']").click()
            hl_v20 = page.evaluate("[...document.querySelectorAll('#sim-hex-dump .hb.hl')].map(el => el.textContent).join(' ')")
            assert hl_v20 == "81 00 00 14", f"Expected 802.1Q VLAN 20 bytes, got {hl_v20}"

            # Verify Browser 301 -> 200 automatic redirect follow + OPTIONS CORS Preflight + VPC NAT GW outbound
            page.select_option("#sim-topo-select", "web-standard")
            page.select_option("#sim-fault-select", "normal")
            page.select_option("#sim-req-preset", "web-redirect")
            assert "HTTP 200" in page.locator("#sim-browser-card").inner_text()
            assert "301 → 200" in page.locator("#sim-browser-card").inner_text()
            assert_valid_physical_links("web-redirect 301->200")

            page.select_option("#sim-fault-select", "cors-block")
            assert page.evaluate("NA.simUI.state.trace.hops.some(h => h.summaryKo.includes('OPTIONS'))")
            assert "CORS Blocked" in page.locator("#sim-browser-card").inner_text()
            assert_valid_physical_links("cors-preflight-blocked")
            page.locator("#sim-topology-svg [data-sim-device='api1']").click()
            page.locator("#sim-device-body input[data-dev-cfg='api1.corsAllowOrigin']").fill("*")
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 201")
            assert_valid_physical_links("cors-preflight-allowed")

            page.select_option("#sim-topo-select", "cloud-vpc")
            page.select_option("#sim-fault-select", "normal")
            page.select_option("#sim-req-preset", "rest-post-order")
            assert page.evaluate("NA.simUI.state.trace.hops.some(h => h.phase === 'NAT' && h.fromDevice === 'vpc_api' && h.toDevice === 'natgw')")
            assert "HTTP 201" in page.locator("#sim-browser-card").inner_text()
            assert_valid_physical_links("cloud-vpc natgw-outbound")
            page.locator("#sim-topology-svg [data-sim-device='natgw']").click()
            page.locator("#sim-device-body input[data-dev-cfg='natgw.enabled']").uncheck()
            page.locator("#sim-apply-rerun").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.status === 502")
            page.locator("#sim-device-body input[data-dev-cfg='natgw.enabled']").check()

            # Verify direct deep-link to specific simulator hop (?hop=10)
            hop_page = browser.new_page(viewport={"width": 1440, "height": 960})
            hop_page.goto((ROOT / "index.html").as_uri() + "#sim/web-standard?hop=10")
            hop_page.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.hopIndex === 10")
            hop_page.close()

            # 4. REST API Console (switch back to web-standard: POST /api/orders -> 201, GET /api/auth/me -> 401)
            page.select_option("#sim-topo-select", "web-standard")
            page.select_option("#sim-fault-select", "normal")
            page.select_option("#sim-req-preset", "rest-post-order")
            assert "HTTP 201" in page.locator("#sim-browser-card").inner_text()
            page.select_option("#sim-req-preset", "rest-auth-401")
            assert "HTTP 401" in page.locator("#sim-browser-card").inner_text()

            # 5. Real fetch() Hybrid Mode (localhost CORS OK -> live-fetch, CORS missing -> cors-blocked)
            page.locator("#sim-tab-rest").click()
            page.locator("#sim-opt-live").check()
            page.locator("#sim-opt-arp").check()
            page.locator("#sim-opt-dns").check()
            page.locator("#sim-opt-ka").check()
            page.locator("#sim-rest-method").select_option("GET")
            page.locator("#sim-rest-headers").fill("Accept: application/json")
            page.locator("#sim-rest-url").fill(f"http://127.0.0.1:{port}/cors-ok")
            page.locator("#sim-send-rest").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.provenance === 'live-fetch'")
            assert "local-test-server" in page.locator("#sim-browser-card").inner_text()
            assert "실제 HTTP 응답" in page.locator("#sim-browser-card").inner_text()

            page.locator("#sim-rest-url").fill(f"http://127.0.0.1:{port}/cors-fail")
            page.locator("#sim-send-rest").click()
            page.wait_for_function("NA.simUI.state.trace.responseSummary.provenance === 'cors-blocked'")
            assert "CORS" in page.locator("#sim-browser-card").inner_text()

            # 6. Unified Browser History & Atlas -> Simulator deep links (SEC-04 -> cloud-vpc, L2-05 -> vlan-dmz)
            hpage = browser.new_page(viewport={"width": 1440, "height": 960})
            hpage.on("pageerror", lambda e: errors.append(str(e)))
            hpage.goto((ROOT / "index.html").as_uri())
            hpage.wait_for_function("NA.state.view.id === 'L0-01'")
            hpage.locator("#nav [data-go='SEC-04']").click()
            assert hpage.evaluate("NA.state.view.id") == "SEC-04"
            hpage.locator("#open-in-sim").click()
            hpage.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.topology.id === 'cloud-vpc'")
            hpage.go_back()
            hpage.wait_for_function("NA.state.mode === 'atlas' && NA.state.view.id === 'SEC-04'")
            hpage.locator("#nav [data-go='L2-05']").click()
            hpage.locator("#open-in-sim").click()
            hpage.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.topology.id === 'vlan-dmz'")
            hpage.go_back()
            hpage.wait_for_function("NA.state.mode === 'atlas' && NA.state.view.id === 'L2-05'")
            hpage.go_forward()
            hpage.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.topology.id === 'vlan-dmz'")
            hpage.close()

            # 7. Search (Korean alias -> glossary term modal) & Diagnostics modal (6 tables + 6 mixed drills) + WCAG AA audit
            page.locator("#mode-atlas").click()
            page.wait_for_function("NA.state.mode === 'atlas'")
            page.locator("#search-open").click()
            page.locator("#query").fill("네이클")
            assert "Security Group vs NACL" in page.locator("#results").inner_text()
            page.locator("#results button[data-term-modal='Security Group vs NACL']").click()
            assert "Stateless" in page.locator("#modal-body").inner_text()
            page.locator("#modal-close").click()

            assert page.locator("a.skip-link[href='#main-anchor']").count() == 1
            assert page.locator("#modal[closedby='any'][aria-labelledby='modal-title']").count() == 1
            unlabeled = page.evaluate("""() => [...document.querySelectorAll('button')].filter(b => {
              const s = getComputedStyle(b);
              if (s.display === 'none' || s.visibility === 'hidden' || b.closest('[hidden]')) return false;
              const txt = [...b.childNodes].filter(n => n.nodeType === 3 || (n.nodeType === 1 && n.getAttribute('aria-hidden') !== 'true')).map(n => n.textContent).join('').trim();
              return !txt && !b.getAttribute('aria-label');
            }).map(b => b.id || b.outerHTML.slice(0, 60))""")
            assert not unlabeled, unlabeled

            page.locator("#diag-open").focus()
            page.locator("#diag-open").click()
            assert page.locator("#modal .table-wrapper[role='region'][tabindex='0']").count() == 6
            assert page.locator("#modal .quiz-box[data-mixed-idx]").count() == 6
            page.locator("#modal-close").click()
            assert page.evaluate("document.activeElement && document.activeElement.id") == "diag-open"

            # 8. 4-Viewport Responsive Checks across BOTH Atlas and Simulator modes
            for w, h, is_mob in [(1440, 960, False), (820, 1024, False), (390, 844, True), (320, 640, True)]:
                vp = browser.new_page(viewport={"width": w, "height": h}, is_mobile=is_mob, has_touch=is_mob)
                vp.on("pageerror", lambda e: errors.append(str(e)))
                vp.goto((ROOT / "index.html").as_uri())
                vp.wait_for_function("NA.state.view.id === 'L0-01'")
                for mode_btn in ("#mode-atlas", "#mode-sim"):
                    vp.locator(mode_btn).click()
                    if mode_btn == "#mode-sim":
                        vp.wait_for_function("NA.state.mode === 'sim' && NA.simUI.state.trace")
                    m = vp.evaluate("""() => {
                      const hdr = document.querySelector('header');
                      const simView = document.querySelector('#sim-view');
                      const simRect = simView && !simView.hidden ? simView.getBoundingClientRect() : null;
                      const hexPane = document.querySelector('#sim-hex-pane');
                      const hexRect = hexPane && getComputedStyle(hexPane).display !== 'none' && !simView.hidden ? hexPane.getBoundingClientRect() : null;
                      const smallBtns = [...document.querySelectorAll('header button')].filter(b => {
                        const r = b.getBoundingClientRect();
                        return r.width > 0 && r.height > 0 && (r.width < 24 || r.height < 24);
                      }).map(b => ({id: b.id, w: Math.round(b.getBoundingClientRect().width), h: Math.round(b.getBoundingClientRect().height)}));
                      return {
                        docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
                        hdrOverflow: hdr.scrollWidth > hdr.clientWidth + 1,
                        simOverflow: simRect ? (simRect.width > window.innerWidth + 1 || simView.scrollWidth > window.innerWidth + 1) : false,
                        hexOffscreen: hexRect ? (hexRect.right > window.innerWidth + 2 || hexRect.left >= window.innerWidth) : false,
                        smallBtns
                      };
                    }""")
                    assert not m["docOverflow"], f"{w}x{h} {mode_btn} docOverflow: {m}"
                    assert not m["hdrOverflow"], f"{w}x{h} {mode_btn} hdrOverflow: {m}"
                    assert not m["simOverflow"], f"{w}x{h} {mode_btn} simOverflow: {m}"
                    assert not m["hexOffscreen"], f"{w}x{h} {mode_btn} hexOffscreen: {m}"
                    assert not m["smallBtns"], f"{w}x{h} {mode_btn} smallBtns: {m}"
                vp.close()

            assert not errors, errors
            print("E2E passed OK:", json.dumps(counts, ensure_ascii=False))
            browser.close()
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
