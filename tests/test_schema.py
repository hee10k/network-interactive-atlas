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
        self.assertGreaterEqual(len(topos), 1)
        self.assertEqual(topos[0]["id"], "web-standard")
        self.assertGreaterEqual(len(faults), 8)  # normal + 7 faults


if __name__ == "__main__":
    unittest.main()
