"""Validate content, render deterministic SVGs, and assemble single-file index.html."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from render_svg import render_view_svg
from validate import ROOT, load_content, validate_all


def _safe_json(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")


def build(root: Path = ROOT) -> Path:
    errors = validate_all(root)
    if errors:
        raise RuntimeError("Content validation failed:\n" + "\n".join(errors))

    data = load_content(root)
    meta = data["meta"]
    elements = data["elements"]
    relationships = data["relationships"]
    nav = meta.get("nav", {})

    views_rendered: list[dict[str, Any]] = []
    for v in data["views"]:
        item = dict(v)
        item["svg"] = render_view_svg(v, elements, relationships, nav)
        views_rendered.append(item)

    bundle = {
        "site": meta["site"],
        "parts": meta["parts"],
        "order": meta["order"],
        "nav": nav,
        "parentMap": meta.get("parentMap", {}),
        "references": meta.get("references", {}),
        "views": views_rendered,
        "elements": elements,
        "relationships": relationships,
        "labs": data["labs"],
        "glossary": data["glossary"],
        "diagnostics": data["diagnostics"],
        "topologies": data["topologies"],
    }

    src = root / "src"
    template = (src / "template.html").read_text(encoding="utf-8")

    css_files = ["base.css", "atlas.css", "simulator.css"]
    styles = "\n".join((src / "styles" / f).read_text(encoding="utf-8") for f in css_files)

    js_files = [
        "state.js",
        "history.js",
        "canvas.js",
        "inspector.js",
        "packet_codec.js",
        "sim_engine.js",
        "sim_ui.js",
        "app.js",
    ]
    scripts = "\n".join((src / "js" / f).read_text(encoding="utf-8") for f in js_files)

    for marker, replacement in [
        ("/*STYLE*/", styles),
        ("/*DATA*/", _safe_json(bundle)),
        ("/*APP*/", scripts),
    ]:
        if template.count(marker) != 1:
            raise ValueError(f"Template marker invalid: {marker}")
        template = template.replace(marker, replacement, 1)

    out_path = root / "index.html"
    out_path.write_text(template, encoding="utf-8")
    return out_path


if __name__ == "__main__":
    out = build()
    print(f"Generated {out} ({out.stat().st_size:,} bytes)")
