#!/usr/bin/env python3
"""Build the diagrams in docs/ from their sources in docs/diagrams/, with every <text> turned
into outlines drawn from the brand kit fonts in docs/brand/fonts/. The built files then look
the same everywhere (GitHub Markdown, viewers without the fonts) and depend on no installed or
web font. Edit the source, never the built file, then rebuild:

  uv run --no-project --with fonttools==4.63.0 --with brotli==1.2.0 --with uharfbuzz==0.57.0 \\
    python scripts/diagrams.py            # rewrite docs/<name>.svg
  ... python scripts/diagrams.py --check  # exit 1 if a built file is out of date

Sources are plain SVG with live text. Supported: one <style> block of simple rules (".a",
".a .b", "tag", ".a text"; later rules win, as all have one class), presentation attributes and
custom properties declared on "svg" and used as var(--name) anywhere. <text> takes x, y and
transform; <tspan> only changes style. Text properties: font-family (the first of "Space
Grotesk", "DM Sans", "IBM Plex Mono"), font-size, font-weight, letter-spacing, fill,
text-anchor. Characters the fonts lack (arrows, check marks, dots) are drawn from SYMBOLS.
"""

from __future__ import annotations

import argparse
import io
import re
import sys
import xml.etree.ElementTree as ET
from functools import lru_cache
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "docs" / "diagrams"
OUT = ROOT / "docs"
FONTS = ROOT / "docs" / "brand" / "fonts"
DIAGRAMS = ["system-architecture", "turn-pipeline", "storyboard"]

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"  # xlink:href, for renderers older than SVG 2
ET.register_namespace("", SVG_NS)
ET.register_namespace("xlink", XLINK_NS)

# family -> [(weight, file)]; one entry with weight None means a variable font.
FAMILIES = {
    "Space Grotesk": [(None, "space-grotesk-var.woff2")],
    "DM Sans": [(None, "dm-sans-var.woff2")],
    "IBM Plex Mono": [(400, "ibm-plex-mono-400.woff2"), (600, "ibm-plex-mono-600.woff2")],
}
TEXT_PROPS = ("font-family", "font-size", "font-weight", "letter-spacing", "fill", "text-anchor")


def num(v: float) -> str:
    s = f"{v:.2f}".rstrip("0").rstrip(".")
    return "0" if s == "-0" else s


# ---------------------------------------------------------------- fonts


class Face:
    def __init__(self, file: str, weight: int, size: float):
        tt, data = load_font(file)
        self.tt = tt
        self.upem = tt["head"].unitsPerEm
        self.cmap = tt.getBestCmap()
        self.order = tt.getGlyphOrder()
        self.hb = hb.Font(hb.Face(data))
        loc = {}
        if "fvar" in tt:
            for axis in tt["fvar"].axes:
                if axis.axisTag == "wght":
                    loc["wght"] = min(max(weight, axis.minValue), axis.maxValue)
                elif axis.axisTag == "opsz":  # font-optical-sizing: auto
                    loc["opsz"] = min(max(size, axis.minValue), axis.maxValue)
            self.hb.set_variations(loc)
        self.glyphs = tt.getGlyphSet(location=loc or None)


@lru_cache(maxsize=None)
def load_font(file: str):
    tt = TTFont(FONTS / file)
    tt.flavor = None
    buf = io.BytesIO()
    tt.save(buf)
    data = buf.getvalue()
    return TTFont(io.BytesIO(data)), data


@lru_cache(maxsize=None)
def face(family: str, weight: int, size: float) -> Face:
    files = FAMILIES[family]
    if files[0][0] is None:
        return Face(files[0][1], weight, size)
    w, f = min(files, key=lambda wf: (abs(wf[0] - weight), -wf[0]))
    return Face(f, w, size)


# ------------------------------------------------- symbols the fonts lack
# Drawn in em units, y up from the baseline, centred on the font's math axis (~0.33 em).
# Each: (advance, [(path d, "fill" | stroke width in em)]).
A = 0.33


def _symbols(weight: int):
    t = 0.085 if weight >= 600 else 0.07
    return {
        "→": (0.78, [(f"M0.08 {A}H0.64M0.44 {A + 0.2}L0.66 {A}L0.44 {A - 0.2}", t)]),
        "✓": (0.76, [(f"M0.08 {A + 0.02}L0.29 0.1L0.68 0.64", t * 1.3)]),
        "✕": (0.72, [("M0.12 0.08L0.6 0.56M0.6 0.08L0.12 0.56", t * 1.3)]),
        "●": (0.62, [(f"M0.06 {A}a0.25 0.25 0 1 0 0.5 0a0.25 0.25 0 1 0 -0.5 0z", "fill")]),
        "○": (0.62, [(f"M0.09 {A}a0.22 0.22 0 1 0 0.44 0a0.22 0.22 0 1 0 -0.44 0z", t * 0.85)]),
    }


SYMBOL_CHARS = set(_symbols(400))


def symbol_paths(ch: str, weight: int, size: float, x: float, y: float):
    adv, parts = _symbols(weight)[ch]
    out = []
    for d, mode in parts:
        # Map em units (y up) to user units at (x, y), y down.
        tokens = re.findall(r"[A-Za-z]|-?[\d.]+", d)
        res, cmd, i = [], None, 0
        for tok in tokens:
            if tok.isalpha():
                cmd = tok
                res.append(tok)
                i = 0
                continue
            v = float(tok)
            if cmd in "ML":
                v = x + v * size if i % 2 == 0 else y - v * size
            elif cmd == "H":
                v = x + v * size
            elif cmd == "a":  # rx ry rot large sweep dx dy
                k = i % 7
                v = v * size if k in (0, 1, 5) else (-v * size if k == 6 else v)
            res.append(num(v))
            i += 1
        out.append((" ".join(res), mode if mode == "fill" else mode * size))
    return adv * size, out


# ------------------------------------------------------------------ CSS


def parse_css(text: str):
    rules, custom = [], {}
    for sel, body in re.findall(r"([^{}]+)\{([^}]*)\}", re.sub(r"/\*.*?\*/", "", text, flags=re.S)):
        decls = {}
        for d in body.split(";"):
            if ":" in d:
                k, v = d.split(":", 1)
                decls[k.strip()] = v.strip()
        for s in sel.split(","):
            s = s.strip()
            if s in ("svg", ":root"):
                custom.update({k: v for k, v in decls.items() if k.startswith("--")})
            rules.append((s.split(), decls))
    return rules, custom


def simple_match(part: str, el) -> bool:
    if part.startswith("."):
        return set(part[1:].split(".")) <= set((el.get("class") or "").split())
    return el.tag.split("}")[-1] == part


def matches(sel, el, ancestors) -> bool:
    if not simple_match(sel[-1], el):
        return False
    i = len(ancestors) - 1
    for part in reversed(sel[:-1]):
        while i >= 0 and not simple_match(part, ancestors[i]):
            i -= 1
        if i < 0:
            return False
        i -= 1
    return True


def resolve_var(v: str, custom) -> str:
    return re.sub(r"var\((--[\w-]+)\)", lambda m: custom[m.group(1)], v)


def computed(el, ancestors, rules, custom, inherited):
    own = {p: el.get(p) for p in TEXT_PROPS if el.get(p) is not None}
    for sel, decls in rules:
        if matches(sel, el, ancestors):
            own.update({k: v for k, v in decls.items() if k in TEXT_PROPS})
    for d in (el.get("style") or "").split(";"):
        if ":" in d:
            k, v = d.split(":", 1)
            if k.strip() in TEXT_PROPS:
                own[k.strip()] = v.strip()
    style = dict(inherited)
    style.update({k: resolve_var(v, custom) for k, v in own.items()})
    return style


# --------------------------------------------------------------- layout


def family_of(value: str) -> str:
    for name in (n.strip().strip("'\"") for n in value.split(",")):
        if name in FAMILIES:
            return name
    raise SystemExit(f"no kit font in font-family: {value!r}")


def px(v: str, size: float = 0) -> float:
    v = v.strip()
    if v.endswith("em"):
        return float(v[:-2]) * size
    return float(v.removesuffix("px"))


def weight_of(v: str) -> int:
    return {"normal": 400, "bold": 700}.get(v, None) or int(v)


def collect_runs(text_el, text_style, ancestors, rules, custom):
    """[(string, style)] with SVG's default white-space handling applied."""
    raw = [(text_el.text or "", text_style)]
    for ch in text_el:
        if ch.tag != f"{{{SVG_NS}}}tspan":
            raise SystemExit(f"unsupported element in <text>: {ch.tag}")
        if any(ch.get(a) is not None for a in ("x", "y", "dx", "dy")):
            raise SystemExit("tspan positioning is not supported")
        st = computed(ch, ancestors + [text_el], rules, custom, text_style)
        raw.append((ch.text or "", st))
        raw.append((ch.tail or "", text_style))
    runs, prev_space = [], True
    for s, st in raw:
        s = s.replace("\n", "").replace("\t", " ")
        out = []
        for c in s:
            if c == " ":
                if prev_space:
                    continue
                prev_space = True
            else:
                prev_space = False
            out.append(c)
        if out:
            runs.append(["".join(out), st])
    while runs and runs[-1][0].endswith(" "):
        runs[-1][0] = runs[-1][0][:-1]
        if not runs[-1][0]:
            runs.pop()
    return runs


def shape_run(s: str, style, x: float, y: float):
    """Returns (advance, [(d, fill-or-stroke-width)])."""
    family = family_of(style["font-family"])
    weight = weight_of(style.get("font-weight", "400"))
    size = px(style.get("font-size", "16"))
    spacing = px(style.get("letter-spacing", "0"), size) if style.get("letter-spacing", "normal") != "normal" else 0
    f = face(family, weight, size)
    # Split into pieces the font covers and symbols it lacks.
    pieces, cur = [], ""
    for c in s:
        if ord(c) in f.cmap:
            cur += c
        elif c in SYMBOL_CHARS:
            if cur:
                pieces.append(cur)
                cur = ""
            pieces.append(("sym", c))
        else:
            raise SystemExit(f"{family} has no glyph for {c!r} and SYMBOLS has none either")
    if cur:
        pieces.append(cur)

    start, items, scale = x, [], size / f.upem
    for piece in pieces:
        if isinstance(piece, tuple):
            adv, ps = symbol_paths(piece[1], weight, size, x, y)
            items += [("path", d, mode) for d, mode in ps]
            x += adv + spacing
            continue
        buf = hb.Buffer()
        buf.add_str(piece)
        buf.guess_segment_properties()
        hb.shape(f.hb, buf, {"liga": False, "clig": False} if spacing else {})
        for info, pos in zip(buf.glyph_infos, buf.glyph_positions):
            ref = glyph_ref(f, size, f.order[info.codepoint])
            if ref:
                items.append(("use", ref, x + pos.x_offset * scale, y - pos.y_offset * scale))
            x += pos.x_advance * scale + spacing
    return x - start, items


# Each glyph is drawn once per font and size in <defs> and placed with <use>.
GLYPHS: dict = {}


def glyph_ref(f: Face, size: float, name: str):
    key = (id(f), size, name)
    if key not in GLYPHS:
        pen = SVGPathPen(f.glyphs, ntos=num)
        scale = size / f.upem
        f.glyphs[name].draw(TransformPen(pen, (scale, 0, 0, -scale, 0, 0)))
        d = pen.getCommands()
        GLYPHS[key] = (f"g{len(GLYPHS)}", d) if d else (None, "")
    return GLYPHS[key][0]


def outline_text(el, ancestors, rules, custom, inherited):
    style = computed(el, ancestors, rules, custom, inherited)
    runs = collect_runs(el, style, ancestors, rules, custom)
    x0, y0 = float(el.get("x", 0)), float(el.get("y", 0))
    # Lay out once at x = 0 to measure, then shift for text-anchor.
    total = 0.0
    for s, st in runs:
        adv, _ = shape_run(s, st, 0, 0)
        total += adv
    anchor = style.get("text-anchor", "start")
    x = x0 - {"start": 0, "middle": total / 2, "end": total}[anchor]
    g = ET.Element(f"{{{SVG_NS}}}g")
    if el.get("transform"):
        g.set("transform", el.get("transform"))
    for s, st in runs:
        adv, items = shape_run(s, st, x, y0)
        x += adv
        fill = st.get("fill", "#000000")
        run = ET.SubElement(g, f"{{{SVG_NS}}}g", {"fill": fill})
        for item in items:
            if item[0] == "use":
                _, ref, gx, gy = item
                ET.SubElement(run, f"{{{SVG_NS}}}use", {f"{{{XLINK_NS}}}href": f"#{ref}", "x": f"{gx:.1f}".removesuffix(".0"), "y": f"{gy:.1f}".removesuffix(".0")})
            elif item[2] == "fill":
                ET.SubElement(run, f"{{{SVG_NS}}}path", {"d": item[1]})
            else:
                ET.SubElement(run, f"{{{SVG_NS}}}path", {
                    "d": item[1], "fill": "none", "stroke": fill, "stroke-width": num(item[2]),
                    "stroke-linecap": "round", "stroke-linejoin": "round"})
        if len(runs) == 1:  # no need for a nested group
            g.remove(run)
            g.set("fill", fill)
            g.extend(list(run))
    g.tail = el.tail
    return g


# ---------------------------------------------------------------- build


def build(name: str) -> str:
    src = SRC / f"{name}.svg"
    root = ET.parse(src, ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))).getroot()
    css = "".join(s.text or "" for s in root.iter(f"{{{SVG_NS}}}style"))
    rules, custom = parse_css(css)

    def walk(el, ancestors, inherited):
        style = computed(el, ancestors, rules, custom, inherited)
        for i, ch in enumerate(list(el)):
            if not isinstance(ch.tag, str):
                continue
            if ch.tag == f"{{{SVG_NS}}}text":
                el[i] = outline_text(ch, ancestors + [el], rules, custom, style)
            elif ch.tag not in (f"{{{SVG_NS}}}title", f"{{{SVG_NS}}}desc", f"{{{SVG_NS}}}style"):
                walk(ch, ancestors + [el], style)

    GLYPHS.clear()
    walk(root, [], {})
    defs = ET.Element(f"{{{SVG_NS}}}defs")
    defs.text = "\n    "
    for ref, d in sorted((v for v in GLYPHS.values() if v[0]), key=lambda v: int(v[0][1:])):
        p = ET.SubElement(defs, f"{{{SVG_NS}}}path", {"id": ref, "d": d})
        p.tail = "\n    "
    if len(defs):
        defs[-1].tail = "\n  "
        defs.tail = "\n  "
        root.insert(next(i for i, c in enumerate(root) if c.tag == f"{{{SVG_NS}}}desc" or c.tag == f"{{{SVG_NS}}}title") + 2, defs)
    # Text is outlined, so drop text styling; resolve custom properties so renderers without
    # CSS variables draw the same colours.
    for st in root.iter(f"{{{SVG_NS}}}style"):
        kept = []
        for sel, body in re.findall(r"([^{}]+)\{([^}]*)\}", st.text or ""):
            if sel.strip() in ("svg", ":root"):
                continue
            decls = [d.strip() for d in body.split(";") if d.strip()]
            decls = [resolve_var(d, custom) for d in decls if d.split(":")[0].strip() not in TEXT_PROPS or d.split(":")[0].strip() == "fill"]
            if decls:
                kept.append(f"      {sel.strip()} {{ {'; '.join(decls)}; }}")
        st.text = "\n" + "\n".join(kept) + "\n    " if kept else ""
    for el in root.iter():
        for k, v in el.attrib.items():
            if "var(" in v:
                el.set(k, resolve_var(v, custom))
    root.attrib.pop("font-family", None)
    note = ET.Comment(f" Built by scripts/diagrams.py from docs/diagrams/{name}.svg: edit that file and rebuild. ")
    note.tail = "\n  "
    root.insert(0, note)
    return ET.tostring(root, encoding="unicode") + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--check", action="store_true", help="exit 1 if a built file is out of date")
    args = ap.parse_args()
    stale = []
    for name in DIAGRAMS:
        out = OUT / f"{name}.svg"
        svg = build(name)
        if args.check:
            if not out.exists() or out.read_text(encoding="utf-8") != svg:
                stale.append(out.relative_to(ROOT))
        else:
            out.write_text(svg, encoding="utf-8")
            print(f"wrote {out.relative_to(ROOT)} ({len(svg.encode()) // 1024} KB)")
    if stale:
        print("out of date, run scripts/diagrams.py:", *stale, sep="\n  ")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
