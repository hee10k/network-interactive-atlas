"""Verify RFC byte packet codec (IPv4/TCP checksums, byte ranges, TLS ciphertext vs decrypt)."""
from __future__ import annotations

from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CODEC_JS = (ROOT / "src/js/packet_codec.js").read_text(encoding="utf-8")


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        page.add_script_tag(content=CODEC_JS)
        res = page.evaluate("""() => {
          const c = window.NA.codec;
          // 1. HTTPS TCP frame: verify IPv4 checksum == 0 over completed header, TCP checksum valid, TLS ciphertext differs from plaintext, decryptedBytes has HTTP text
          const frame = c.buildFrame({
            kind: 'tcp',
            dstMac: '02:aa:bb:00:01:01',
            srcMac: '02:aa:bb:00:01:10',
            srcIp: '192.168.1.10',
            dstIp: '203.0.113.10',
            ttl: 64,
            srcPort: 51432,
            dstPort: 443,
            seq: 1001,
            ack: 5001,
            flags: { PSH: true, ACK: true },
            http: { isResponse: false, method: 'POST', path: '/api/orders', headers: { Host: 'shop.example.test' }, body: '{"qty":2}' },
            encryptedTls: true
          });
          const ipHdr = frame.bytes.slice(14, 34);
          const ipVerify = c.onesComplementChecksum(ipHdr);
          const tcpSeg = frame.bytes.slice(34);
          const tcpVerify = c.tcpChecksum(new Uint8Array(c.parseIp('192.168.1.10')), new Uint8Array(c.parseIp('203.0.113.10')), tcpSeg);
          const wireText = new TextDecoder().decode(frame.bytes);
          const decText = new TextDecoder().decode(frame.decryptedBytes);
          const badRanges = frame.ranges.filter(r => r.start < 0 || r.end > frame.bytes.length || r.start >= r.end);
          const badDecRanges = frame.decryptedRanges.filter(r => r.start < 0 || r.end > frame.decryptedBytes.length || r.start >= r.end);

          // 2. Verify hop diff detects MAC, TTL, NAT IP, and Checksum changes
          const frame2 = c.buildFrame({
            kind: 'tcp',
            dstMac: '02:cc:dd:00:02:01',
            srcMac: '02:cc:dd:00:02:25',
            srcIp: '198.51.100.25',
            dstIp: '203.0.113.10',
            ttl: 63,
            srcPort: 42000,
            dstPort: 443,
            seq: 1001,
            ack: 5001,
            flags: { PSH: true, ACK: true },
            http: { isResponse: false, method: 'POST', path: '/api/orders', headers: { Host: 'shop.example.test' }, body: '{"qty":2}' },
            encryptedTls: true
          });
          const diffed = c.computeHopDiff(frame.ranges, frame2.ranges);
          const changedIds = diffed.filter(r => r.changed).map(r => r.id);

          // 3. Verify 802.1Q VLAN tag shifts EtherType by 4 bytes
          const vlanFrame = c.buildFrame({
            kind: 'arp',
            dstMac: 'ff:ff:ff:ff:ff:ff',
            srcMac: '02:aa:bb:00:01:10',
            vlanId: 10,
            arp: { oper: 1, sha: '02:aa:bb:00:01:10', spa: '10.30.10.15', tha: '00:00:00:00:00:00', tpa: '10.30.10.1' }
          });
          const vlanTpid = (vlanFrame.bytes[12] << 8) | vlanFrame.bytes[13];

          return {
            ipVerify,
            tcpVerify,
            wireHasPlainHttp: wireText.includes('/api/orders'),
            decHasPlainHttp: decText.includes('/api/orders'),
            badRanges: badRanges.length,
            badDecRanges: badDecRanges.length,
            changedIds,
            vlanTpid,
            vlanLen: vlanFrame.bytes.length
          };
        }""")
        browser.close()
        assert res["ipVerify"] == 0, res
        assert res["tcpVerify"] == 0, res
        assert not res["wireHasPlainHttp"], "Wire TLS bytes must be encrypted"
        assert res["decHasPlainHttp"], "Decrypted bytes must reveal HTTP"
        assert res["badRanges"] == 0 and res["badDecRanges"] == 0, res
        for expected in ["l2-dst-mac", "l2-src-mac", "l3-ttl", "l3-csum", "l3-src", "l4-sport"]:
            assert expected in res["changedIds"], res
        assert res["vlanTpid"] == 0x8100 and res["vlanLen"] == 18 + 28, res
        print("Packet codec verified OK:", res)


if __name__ == "__main__":
    main()
