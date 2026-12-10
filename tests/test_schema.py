"""Unit tests for Network Atlas content schema and 4-type deterministic SVG renderer."""
from __future__ import annotations

import sys
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from render_svg import render_view_svg  # noqa: E402
from validate import load_content, validate_all  # noqa: E402


class SchemaAndSvgTest(unittest.TestCase):
    def test_content_validates_cleanly(self) -> None:
        errors = validate_all(ROOT)
        self.assertEqual(errors, [], f"Validation errors: {errors}")

    def test_curriculum_completeness_and_cross_references(self) -> None:
        data = load_content(ROOT)
        self.assertEqual(len(data["views"]), 58)
        self.assertEqual(len(data["meta"]["parts"]), 8)
        self.assertEqual(len(data["labs"]), 28)
        self.assertGreaterEqual(len(data["glossary"]["terms"]), 60)
        self.assertGreaterEqual(len(data["diagnostics"]["tables"]), 6)
        self.assertGreaterEqual(len(data["diagnostics"]["mixedDrills"]), 6)

        view_ids = set(data["meta"]["order"])
        for elem_key, target_vid in data["meta"]["nav"].items():
            self.assertIn(elem_key, data["elements"], f"nav key missing in elements: {elem_key}")
            self.assertIn(target_vid, view_ids, f"nav target missing in order: {target_vid}")

        for topo in data["topologies"]["topologies"]:
            for dev in topo["devices"]:
                if dev.get("atlasView"):
                    self.assertIn(dev["atlasView"], view_ids, f"device {dev['id']} atlasView missing: {dev['atlasView']}")

    def test_all_four_svg_types_render_valid_xml(self) -> None:
        data = load_content(ROOT)
        seen_types = set()
        for v in data["views"]:
            svg = render_view_svg(v, data["elements"], data["relationships"], data["meta"]["nav"])
            root = ET.fromstring(svg)
            self.assertTrue(root.tag.endswith("svg"))
            self.assertIn("viewBox", root.attrib)
            seen_types.add(v["typ"])
            if v["typ"] == "graph":
                self.assertIn("data-node=", svg)
                self.assertIn("data-edge=", svg)
            elif v["typ"] == "sequence":
                self.assertIn("data-step=", svg)
                self.assertIn("data-actor=", svg)
            elif v["typ"] == "topology":
                self.assertIn("data-deploy=", svg)
                self.assertIn("data-route=", svg)
            elif v["typ"] == "packet":
                self.assertIn("data-field=", svg)
        self.assertEqual(seen_types, {"graph", "sequence", "topology", "packet"})

    def test_topologies_and_fault_presets_exist(self) -> None:
        data = load_content(ROOT)
        topos = data["topologies"]["topologies"]
        faults = data["topologies"]["faultPresets"]
        self.assertEqual([t["id"] for t in topos], ["web-standard", "cloud-vpc", "vlan-dmz"])
        self.assertEqual(len(faults), 12)  # normal + 11 faults


if __name__ == "__main__":
    unittest.main()
