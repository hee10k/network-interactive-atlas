"""Deterministic SVG renderer for graph, sequence, topology, and packet views."""
from __future__ import annotations

from html import escape
from typing import Any

TONES = {
    "blue": ("#eef5ff", "#8fb3e8", "#1e56b5"),
    "green": ("#edf9f4", "#7ec4ad", "#0f7061"),
    "amber": ("#fff7eb", "#e5b878", "#9a5b13"),
    "purple": ("#f5f0ff", "#b89ee6", "#6d28d9"),
    "slate": ("#f3f6fa", "#b4c3d4", "#334155"),
}
EDGE_COLORS = {
    "D": "#0f7061",
    "C": "#1e56b5",
    "O": "#6d28d9",
    "S": "#9a5b13",
    "L": "#475569",
}
KIND_ACCENT = {
    "Host": "#1e56b5",
    "Infrastructure": "#334155",
    "System": "#6d28d9",
    "Container": "#0f7061",
    "Data store": "#9a5b13",
    "Scope": "#1e56b5",
    "Component": "#0f7061",
    "Condition": "#9a5b13",
    "Outcome": "#0f7061",
}


def _esc(text: Any) -> str:
    return escape(str(text or ""), quote=True)


def _trim(text: str, max_chars: int) -> str:
    return text if len(text) <= max_chars else text[: max_chars - 1] + "…"


def _svg_wrap(w: int, h: int, body: list[str], extra_attrs: str = "") -> str:
    defs = (
        '<defs>'
        '<marker id="na-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">'
        '<path d="M0 0.5 L7.5 4 L0 7.5 Z" fill="context-stroke"/>'
        '</marker>'
        '</defs>'
    )
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" {extra_attrs}>'
        f'<rect width="{w}" height="{h}" fill="#ffffff"/>'
        f'{defs}{"".join(body)}</svg>'
    )


def render_graph(
    view: dict[str, Any],
    elements: dict[str, Any],
    rels: list[dict[str, Any]],
    nav: dict[str, str],
) -> str:
    groups = view.get("groups") or [{"id": "g-all", "label": view["title"], "nodes": view["nodes"], "tone": "slate"}]
    # Use horizontal columns when groups have 2-4 nodes each and <=3 groups; vertical bands for layer stacks
    is_vertical_stack = len(groups) >= 4 or (
        len(groups) >= 3 and all(len(g["nodes"]) <= 2 for g in groups)
    )
    node_w, node_h = 188, 66
    pad_x, pad_y = 20, 40
    gap_x, gap_y = 26, 22
    coords: dict[str, tuple[float, float, float, float]] = {}
    out: list[str] = []

    if is_vertical_stack:
        max_cols = max(len(g["nodes"]) for g in groups)
        band_w = max(560, pad_x * 2 + max_cols * node_w + (max_cols - 1) * 72)
        total_w = band_w + 48
        cur_y = 24
        for g in groups:
            fill, stroke, title_col = TONES.get(g.get("tone", "slate"), TONES["slate"])
            band_h = pad_y + node_h + 22
            out.append(
                f'<rect x="24" y="{cur_y}" width="{band_w}" height="{band_h}" rx="10" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="1.3"/>'
                f'<text x="40" y="{cur_y + 24}" font-size="13" font-weight="700" fill="{title_col}">'
                f'{_esc(g["label"])}</text>'
            )
            n = len(g["nodes"])
            step_x = (band_w - pad_x * 2 - n * node_w) / max(1, n - 1) if n > 1 else 0
            for idx, k in enumerate(g["nodes"]):
                nx = 24 + pad_x + idx * (node_w + (step_x if n > 1 else 0))
                if n == 1:
                    nx = 24 + (band_w - node_w) / 2
                ny = cur_y + pad_y
                coords[k] = (nx, ny, node_w, node_h)
            cur_y += band_h + 22
        total_h = cur_y + 16
    else:
        cur_x = 24
        col_heights: list[int] = []
        for g in groups:
            n = len(g["nodes"])
            cols = 2 if n >= 4 else 1
            rows = (n + cols - 1) // cols
            box_w = pad_x * 2 + cols * node_w + (cols - 1) * gap_x
            box_h = pad_y + rows * node_h + (rows - 1) * gap_y + 22
            col_heights.append(box_h)
            fill, stroke, title_col = TONES.get(g.get("tone", "slate"), TONES["slate"])
            out.append(
                f'<rect x="{cur_x}" y="24" width="{box_w}" height="{box_h}" rx="10" '
                f'fill="{fill}" stroke="{stroke}" stroke-width="1.3"/>'
                f'<text x="{cur_x + 14}" y="48" font-size="13" font-weight="700" fill="{title_col}">'
                f'{_esc(g["label"])}</text>'
            )
            for idx, k in enumerate(g["nodes"]):
                r, c = divmod(idx, cols)
                nx = cur_x + pad_x + c * (node_w + gap_x)
                ny = 24 + pad_y + r * (node_h + gap_y)
                coords[k] = (nx, ny, node_w, node_h)
            cur_x += box_w + 34
        total_w = cur_x - 10
        total_h = max(col_heights, default=260) + 54

    # Render edges first so nodes sit crisply above arrowheads
    edge_layer: list[str] = []
    for i, (src, dst, _label) in enumerate(view.get("edges", [])):
        if src not in coords or dst not in coords:
            continue
        sx, sy, sw, sh = coords[src]
        dx, dy, dw, dh = coords[dst]
        scx, scy = sx + sw / 2, sy + sh / 2
        dcx, dcy = dx + dw / 2, dy + dh / 2
        rel = rels[i] if i < len(rels) else {}
        color = EDGE_COLORS.get(rel.get("kindCode", "D"), "#334155")
        dash = ' stroke-dasharray="6 4"' if rel.get("kindCode") in ("O", "L") else ""
        label_ko = _trim(rel.get("labelKo") or _label, 22)

        if abs(dcx - scx) >= abs(dcy - scy):
            x1 = sx + sw if dcx > scx else sx
            y1 = scy
            x2 = dx if dcx > scx else dx + dw
            y2 = dcy
            mx = (x1 + x2) / 2
            path_d = f"M{x1:.1f} {y1:.1f} C{mx:.1f} {y1:.1f}, {mx:.1f} {y2:.1f}, {x2:.1f} {y2:.1f}"
            lx, ly = mx, (y1 + y2) / 2 - 8
        else:
            x1 = scx
            y1 = sy + sh if dcy > scy else sy
            x2 = dcx
            y2 = dy if dcy > scy else dy + dh
            my = (y1 + y2) / 2
            path_d = f"M{x1:.1f} {y1:.1f} C{x1:.1f} {my:.1f}, {x2:.1f} {my:.1f}, {x2:.1f} {y2:.1f}"
            lx, ly = (x1 + x2) / 2, my - 4

        lbl_w = max(72, len(label_ko) * 7.2 + 16)
        aria = f'{label_ko} · {rel.get("kind", "")} · {elements[src]["name"]} → {elements[dst]["name"]}'
        edge_layer.append(
            f'<g data-edge="{i}" tabindex="0" role="button" aria-label="{_esc(aria)}">'
            f'<path class="hit" d="{path_d}" fill="none" stroke="transparent" stroke-width="18"/>'
            f'<path d="{path_d}" fill="none" stroke="{color}" stroke-width="2.1"{dash} marker-end="url(#na-arrow)"/>'
            f'<rect x="{lx - lbl_w/2:.1f}" y="{ly - 11:.1f}" width="{lbl_w:.1f}" height="18" rx="4" '
            f'fill="#ffffff" fill-opacity="0.93" stroke="{color}" stroke-opacity="0.35"/>'
            f'<text x="{lx:.1f}" y="{ly + 2:.1f}" font-size="10.5" font-weight="600" text-anchor="middle" fill="#14283c">'
            f'{_esc(label_ko)}</text></g>'
        )

    node_layer: list[str] = []
    for k in view.get("nodes", []):
        if k not in coords:
            continue
        nx, ny, nw, nh = coords[k]
        el = elements[k]
        accent = KIND_ACCENT.get(el.get("kind", ""), "#1e56b5")
        short = _trim(el.get("short") or el.get("summary", ""), 26)
        drill = nav.get(k)
        drill_badge = ""
        if drill and drill != view["id"]:
            drill_badge = (
                f'<g pointer-events="none">'
                f'<circle cx="{nx + nw - 10:.1f}" cy="{ny + 10:.1f}" r="8" fill="#1e56b5" stroke="#fff" stroke-width="1.5"/>'
                f'<text x="{nx + nw - 10:.1f}" y="{ny + 14:.1f}" fill="#fff" font-size="11" font-weight="700" text-anchor="middle">+</text>'
                f'</g>'
            )
        aria = f'{el["name"]} · {short}'
        node_layer.append(
            f'<g data-node="{_esc(k)}" tabindex="0" role="button" aria-label="{_esc(aria)}">'
            f'<rect x="{nx:.1f}" y="{ny:.1f}" width="{nw:.1f}" height="{nh:.1f}" rx="8" '
            f'fill="#ffffff" stroke="{accent}" stroke-width="1.6"/>'
            f'<rect x="{nx:.1f}" y="{ny:.1f}" width="6" height="{nh:.1f}" rx="3" fill="{accent}"/>'
            f'<text x="{nx + 15:.1f}" y="{ny + 26:.1f}" font-size="13" font-weight="700" fill="#14283c">{_esc(_trim(el["name"], 21))}</text>'
            f'<text x="{nx + 15:.1f}" y="{ny + 47:.1f}" font-size="11" fill="#475569">{_esc(short)}</text>'
            f'{drill_badge}</g>'
        )

    return _svg_wrap(int(total_w), int(total_h), out + edge_layer + node_layer, 'class="na-graph"')


def render_sequence(view: dict[str, Any], rels: list[dict[str, Any]]) -> str:
    participants = view["participants"]
    steps = view["steps"]
    col_w = 178
    margin_x = 40
    total_w = margin_x * 2 + max(2, len(participants)) * col_w
    top_y = 26
    box_h = 46
    row_h = 54
    start_y = top_y + box_h + 36
    total_h = start_y + len(steps) * row_h + 36
    out: list[str] = []

    centers = [margin_x + i * col_w + col_w / 2 for i in range(len(participants))]

    # Vertical lifelines
    for cx in centers:
        out.append(
            f'<line x1="{cx:.1f}" y1="{top_y + box_h}" x2="{cx:.1f}" y2="{total_h - 18}" '
            f'stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="5 5"/>'
        )

    # Participant boxes
    for i, name in enumerate(participants):
        cx = centers[i]
        bw = 148
        out.append(
            f'<g data-actor="{i}" tabindex="0" role="button" aria-label="참여자 {_esc(name)}">'
            f'<rect x="{cx - bw/2:.1f}" y="{top_y}" width="{bw}" height="{box_h}" rx="8" '
            f'fill="#eef5ff" stroke="#1e56b5" stroke-width="1.6"/>'
            f'<text x="{cx:.1f}" y="{top_y + 28}" font-size="13" font-weight="700" text-anchor="middle" fill="#14283c">'
            f'{_esc(_trim(name, 16))}</text></g>'
        )

    # Steps
    for i, (a, b, label) in enumerate(steps):
        y = start_y + i * row_h
        x1, x2 = centers[a], centers[b]
        rel = rels[i] if i < len(rels) else {}
        color = EDGE_COLORS.get(rel.get("kindCode", "D"), "#1e56b5")
        label_ko = rel.get("labelKo") or label
        if x1 == x2:
            path_d = f"M{x1:.1f} {y - 8} H{x1 + 54:.1f} V{y + 12} H{x1 + 4:.1f}"
            lx, ly = x1 + 64, y + 6
            anchor = "start"
        else:
            pad = 10 if x2 > x1 else -10
            path_d = f"M{x1:.1f} {y} L{x2 - pad/2:.1f} {y}"
            lx, ly = (x1 + x2) / 2, y - 10
            anchor = "middle"
        aria = f'{i + 1}단계 · {label_ko} · {participants[a]} → {participants[b]}'
        out.append(
            f'<g data-step="{i}" tabindex="0" role="button" aria-label="{_esc(aria)}">'
            f'<path class="hit" d="{path_d}" fill="none" stroke="transparent" stroke-width="22"/>'
            f'<path d="{path_d}" fill="none" stroke="{color}" stroke-width="2.3" marker-end="url(#na-arrow)"/>'
            f'<circle cx="{x1:.1f}" cy="{y}" r="10" fill="{color}"/>'
            f'<text x="{x1:.1f}" y="{y + 4}" font-size="10.5" font-weight="700" text-anchor="middle" fill="#fff">{i + 1}</text>'
            f'<text x="{lx:.1f}" y="{ly}" font-size="12" font-weight="600" text-anchor="{anchor}" fill="#14283c">'
            f'{_esc(_trim(label_ko, 36))}</text></g>'
        )

    return _svg_wrap(int(total_w), int(total_h), out, 'class="na-sequence"')


def render_topology(view: dict[str, Any]) -> str:
    layout = view["layout"]
    zone_w = 248
    gap = 32
    margin = 24
    total_w = margin * 2 + len(layout) * zone_w + max(0, len(layout) - 1) * gap
    max_items = max(len(row[1]) for row in layout)
    zone_h = 68 + max_items * 52 + 18
    total_h = zone_h + 72
    kind_tone = {"client": "blue", "transit": "slate", "edge": "amber", "internal": "green"}
    out: list[str] = []

    for i, (zone_name, items, kind) in enumerate(layout):
        x = margin + i * (zone_w + gap)
        y = 24
        fill, stroke, title_col = TONES.get(kind_tone.get(kind, "slate"), TONES["slate"])
        out.append(
            f'<rect x="{x}" y="{y}" width="{zone_w}" height="{zone_h}" rx="10" '
            f'fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>'
            f'<g data-deploy="{i}:-1" tabindex="0" role="button" aria-label="구간 {_esc(zone_name)}">'
            f'<rect x="{x + 8}" y="{y + 8}" width="{zone_w - 16}" height="34" rx="6" fill="#ffffff" stroke="{stroke}"/>'
            f'<text x="{x + zone_w/2:.1f}" y="{y + 30}" font-size="12.5" font-weight="700" text-anchor="middle" fill="{title_col}">'
            f'{_esc(_trim(zone_name, 26))}</text></g>'
        )
        for j, item in enumerate(items):
            iy = y + 54 + j * 50
            out.append(
                f'<g data-deploy="{i}:{j}" tabindex="0" role="button" aria-label="{_esc(zone_name)} · {_esc(item)}">'
                f'<rect x="{x + 12}" y="{iy}" width="{zone_w - 24}" height="40" rx="6" '
                f'fill="#ffffff" stroke="#cbd5e1" stroke-width="1.2"/>'
                f'<text x="{x + zone_w/2:.1f}" y="{iy + 24}" font-size="11.5" font-weight="600" text-anchor="middle" fill="#14283c">'
                f'{_esc(_trim(item, 30))}</text></g>'
            )
        if i < len(layout) - 1:
            ax1 = x + zone_w + 2
            ax2 = x + zone_w + gap - 4
            ay = y + zone_h / 2
            out.append(
                f'<g data-route="{i}" tabindex="0" role="button" aria-label="구간 연결 {i + 1}">'
                f'<path class="hit" d="M{ax1} {ay:.1f} H{ax2}" fill="none" stroke="transparent" stroke-width="22"/>'
                f'<path d="M{ax1} {ay:.1f} H{ax2}" fill="none" stroke="#1e56b5" stroke-width="2.4" marker-end="url(#na-arrow)"/></g>'
            )

    out.append(
        f'<text x="{total_w/2:.1f}" y="{total_h - 16}" font-size="11.5" text-anchor="middle" fill="#475569">'
        f'각 구간 헤더, 내부 장비, 구간 연결 화살표를 클릭해 주소 변환과 보안 경계를 확인하세요.</text>'
    )
    return _svg_wrap(int(total_w), int(total_h), out, 'class="na-topology"')


def render_packet(view: dict[str, Any]) -> str:
    layers = view["layers"]
    max_fields = max((len(layer["fields"]) for layer in layers), default=1)
    total_w = max(960, max_fields * 162 + 72)
    pad_x = 24
    layer_h = 106
    gap_y = 14
    total_h = 34 + len(layers) * (layer_h + gap_y) + 20
    out: list[str] = [
        f'<text x="{pad_x}" y="22" font-size="12" font-weight="700" fill="#475569">'
        f'각 계층 헤더 필드를 클릭하면 바이트 크기, 실제 값, 홉 이동 시 변화 원리를 확인할 수 있습니다.</text>'
    ]
    cur_y = 36
    for li, layer in enumerate(layers):
        fill, stroke, title_col = TONES.get(layer.get("tone", "slate"), TONES["slate"])
        fields = layer["fields"]
        indent = li * 10
        bx = pad_x + indent
        bw = total_w - pad_x * 2 - indent * 2
        out.append(
            f'<rect x="{bx}" y="{cur_y}" width="{bw}" height="{layer_h}" rx="10" '
            f'fill="{fill}" stroke="{stroke}" stroke-width="1.5"/>'
            f'<text x="{bx + 14}" y="{cur_y + 23}" font-size="13" font-weight="700" fill="{title_col}">'
            f'{_esc(layer["title"])}</text>'
        )
        inner_x = bx + 12
        inner_w = bw - 24
        fgap = 8
        fw = (inner_w - fgap * (len(fields) - 1)) / max(1, len(fields))
        fy = cur_y + 34
        fh = 60
        name_max = max(10, int((fw - 44) / 7.2))
        sample_max = max(12, int((fw - 18) / 6.7))
        for fi, field in enumerate(fields):
            fx = inner_x + fi * (fw + fgap)
            fid = f'{li}:{field["id"]}'
            aria = f'{layer["code"]} {field["name"]} ({field["size"]}) · {field["sample"]}'
            out.append(
                f'<g data-field="{_esc(fid)}" tabindex="0" role="button" aria-label="{_esc(aria)}">'
                f'<rect x="{fx:.1f}" y="{fy}" width="{fw:.1f}" height="{fh}" rx="6" '
                f'fill="#ffffff" stroke="{title_col}" stroke-width="1.3"/>'
                f'<text x="{fx + 9:.1f}" y="{fy + 21}" font-size="11.5" font-weight="700" fill="#14283c">{_esc(_trim(field["name"], name_max))}</text>'
                f'<text x="{fx + fw - 8:.1f}" y="{fy + 20}" font-size="10" font-weight="700" text-anchor="end" fill="{title_col}">{_esc(field["size"])}</text>'
                f'<text x="{fx + 9:.1f}" y="{fy + 44}" font-size="10.5" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" fill="#475569">'
                f'{_esc(_trim(field["sample"], sample_max))}</text></g>'
            )
        cur_y += layer_h + gap_y

    return _svg_wrap(total_w, total_h, out, 'class="na-packet"')


def render_view_svg(
    view: dict[str, Any],
    elements: dict[str, Any],
    relationships: dict[str, list[dict[str, Any]]],
    nav: dict[str, str],
) -> str:
    typ = view["typ"]
    if typ == "graph":
        return render_graph(view, elements, relationships.get(view["id"], []), nav)
    if typ == "sequence":
        return render_sequence(view, relationships.get(view["id"], []))
    if typ == "topology":
        return render_topology(view)
    if typ == "packet":
        return render_packet(view)
    raise ValueError(f"Unsupported view type: {typ}")
