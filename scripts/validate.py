"""Validate Network Atlas content JSON files for schema, links, and coverage."""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
VALID_TYPES = {"graph", "sequence", "topology", "packet"}
VALID_KIND_CODES = {"D", "O", "C", "S", "L"}


def load_content(root: Path = ROOT) -> dict[str, Any]:
    content_dir = root / "content"
    meta = json.loads((content_dir / "meta.json").read_text(encoding="utf-8"))
    elements = json.loads((content_dir / "elements.json").read_text(encoding="utf-8"))["records"]
    relationships = json.loads((content_dir / "relationships.json").read_text(encoding="utf-8"))["records"]
    labs = json.loads((content_dir / "labs.json").read_text(encoding="utf-8"))
    glossary = json.loads((content_dir / "glossary.json").read_text(encoding="utf-8"))
    diagnostics = json.loads((content_dir / "diagnostics.json").read_text(encoding="utf-8"))
    topologies = json.loads((content_dir / "topologies.json").read_text(encoding="utf-8"))

    views: list[dict[str, Any]] = []
    for path in sorted((content_dir / "views").glob("*.json")):
        views.extend(json.loads(path.read_text(encoding="utf-8")))

    return {
        "meta": meta,
        "views": views,
        "elements": elements,
        "relationships": relationships,
        "labs": labs,
        "glossary": glossary,
        "diagnostics": diagnostics,
        "topologies": topologies,
    }


def validate_all(root: Path = ROOT) -> list[str]:
    data = load_content(root)
    errors: list[str] = []
    meta = data["meta"]
    views = data["views"]
    elements = data["elements"]
    relationships = data["relationships"]
    labs = data["labs"]
    topologies = data["topologies"]

    view_by_id: dict[str, dict[str, Any]] = {}
    for v in views:
        vid = v.get("id")
        if not vid:
            errors.append("View missing id")
            continue
        if vid in view_by_id:
            errors.append(f"Duplicate view id: {vid}")
        view_by_id[vid] = v

    order = meta.get("order", [])
    if len(order) != len(set(order)):
        errors.append("Duplicate ids in meta.order")
    if set(order) != set(view_by_id):
        missing = sorted(set(order) - set(view_by_id))
        extra = sorted(set(view_by_id) - set(order))
        errors.append(f"meta.order mismatch: missing={missing}, extra={extra}")

    lab_views = {lab["view"] for lab in labs}
    topo_ids = {t["id"] for t in topologies.get("topologies", [])}
    fault_ids = {f["id"] for f in topologies.get("faultPresets", [])}
    valid_sim_presets = topo_ids | fault_ids

    for vid in order:
        v = view_by_id[vid]
        typ = v.get("typ")
        if typ not in VALID_TYPES:
            errors.append(f"{vid}: invalid typ {typ!r}")
        chap = v.get("chapter", "")
        if "#### 동작과 관계" not in chap or "#### 핵심 구분" not in chap:
            errors.append(f"{vid}: chapter missing required headings (동작과 관계 / 핵심 구분)")
        if "\r" in chap or "\t" in chap:
            errors.append(f"{vid}: chapter contains forbidden control characters")
        if not v.get("docsKeyword"):
            errors.append(f"{vid}: missing docsKeyword")
        if vid not in lab_views and not v.get("conceptCheck"):
            errors.append(f"{vid}: must have either a lab or conceptCheck")
        for ref in v.get("refs", "").split():
            if ref not in meta.get("references", {}):
                errors.append(f"{vid}: unknown reference {ref!r}")
        for rel_id in v.get("related", []):
            if rel_id not in view_by_id:
                errors.append(f"{vid}: unknown related view {rel_id!r}")
        sim_preset = v.get("simPreset")
        if sim_preset and sim_preset not in valid_sim_presets:
            errors.append(f"{vid}: unknown simPreset {sim_preset!r}")

        if typ == "graph":
            nodes = v.get("nodes", [])
            edges = v.get("edges", [])
            for k in nodes:
                if k not in elements:
                    errors.append(f"{vid}: unknown node element {k!r}")
            rels = relationships.get(vid, [])
            if len(rels) != len(edges):
                errors.append(f"{vid}: edge count {len(edges)} != relationships {len(rels)}")
            for i, (src, dst, label) in enumerate(edges):
                if src not in nodes or dst not in nodes:
                    errors.append(f"{vid}: edge {i} endpoints ({src}, {dst}) not in nodes")
                if i < len(rels):
                    r = rels[i]
                    if (r.get("source"), r.get("target"), r.get("label")) != (src, dst, label):
                        errors.append(f"{vid}: relationship {i} mismatch")
                    if len(r.get("explanation", "")) < 45:
                        errors.append(f"{vid}: relationship {i} explanation too short (<45 chars)")
                    if r.get("kindCode") not in VALID_KIND_CODES:
                        errors.append(f"{vid}: relationship {i} invalid kindCode {r.get('kindCode')!r}")
        elif typ == "sequence":
            steps = v.get("steps", [])
            participants = v.get("participants", [])
            if len(participants) < 2:
                errors.append(f"{vid}: sequence needs >=2 participants")
            rels = relationships.get(vid, [])
            if len(rels) != len(steps):
                errors.append(f"{vid}: step count {len(steps)} != relationships {len(rels)}")
            for i, (a, b, label) in enumerate(steps):
                if not (0 <= a < len(participants) and 0 <= b < len(participants)):
                    errors.append(f"{vid}: step {i} participant index out of bounds")
                if i < len(rels):
                    r = rels[i]
                    if (str(r.get("source")), str(r.get("target")), r.get("label")) != (str(a), str(b), label):
                        errors.append(f"{vid}: step relationship {i} mismatch")
                    if len(r.get("explanation", "")) < 45:
                        errors.append(f"{vid}: step {i} explanation too short (<45 chars)")
        elif typ == "topology":
            if not v.get("layout"):
                errors.append(f"{vid}: topology missing layout")
        elif typ == "packet":
            layers = v.get("layers", [])
            if not layers:
                errors.append(f"{vid}: packet missing layers")
            for li, layer in enumerate(layers):
                if not layer.get("fields"):
                    errors.append(f"{vid}: packet layer {li} missing fields")

    for k, rec in elements.items():
        if len(rec.get("explanation", "")) < 45:
            errors.append(f"element {k}: explanation too short (<45 chars)")
        for field in ("name", "kind", "summary", "location", "detail", "contrast"):
            if not rec.get(field):
                errors.append(f"element {k}: missing {field}")

    # Verify lab ordering matches curriculum order
    lab_indices = [order.index(lab["view"]) for lab in labs if lab["view"] in order]
    if lab_indices != sorted(lab_indices):
        errors.append("labs.json order does not match meta.order")
    for lab in labs:
        if lab["view"] not in view_by_id:
            errors.append(f"lab references unknown view {lab['view']!r}")

    return errors


if __name__ == "__main__":
    errs = validate_all()
    if errs:
        for e in errs:
            print("ERROR:", e)
        raise SystemExit(1)
    data = load_content()
    print(
        f"Validation OK: {len(data['views'])} views, {len(data['elements'])} elements, "
        f"{sum(len(v) for v in data['relationships'].values())} relationships, {len(data['labs'])} labs."
    )
