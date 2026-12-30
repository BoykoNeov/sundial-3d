#!/usr/bin/env python3
"""Bundle web/ + the .wasm into one self-contained dist/index.html.

The ES modules in web/js/ are joined into one classic script, in the order a
browser would run them, because modules cannot be loaded from file://. The
wasm is inlined as base64 (window.__WASM_BASE64); core.js uses it when present
and otherwise fetches pkg/sundial_core.wasm.

This is not a general bundler. Modules may only use
    import { a, b } from './x.js';     export const|let|function|async function
and all their top-level names share one scope, so they must be unique; it
stops with an error otherwise.
"""
import base64
import pathlib
import re
import sys

root = pathlib.Path(__file__).resolve().parent.parent
IMPORT = re.compile(r"^import \{[^}]*\} from '\./([\w-]+\.js)';\n", re.M)
EXPORT = re.compile(r"^export (?=(?:const|let|function|async function) )", re.M)
DECLARED = re.compile(r"^(?:const|let|class|function|async function) (\w+)", re.M)


def join_modules(entry):
    """Depth-first, dependencies first: the evaluation order of ES modules."""
    seen, parts, owner = set(), [], {}

    def visit(name):
        if name in seen:
            return
        seen.add(name)
        source = (root / "web/js" / name).read_text()
        for dependency in IMPORT.findall(source):
            visit(dependency)
        code = EXPORT.sub("", IMPORT.sub("", source))
        left = re.search(r"^(?:import|export)\b.*", code, re.M)
        if left:
            sys.exit(f"bundle.py: {name}: unsupported syntax: {left[0]}")
        for declared in DECLARED.findall(code):
            if declared in owner:
                sys.exit(f"bundle.py: {declared} is declared in both {owner[declared]} and {name}")
            owner[declared] = name
        parts.append(f"// ---- {name} ----\n{code}")

    visit(entry)
    unused = {p.name for p in (root / "web/js").glob("*.js")} - seen
    if unused:
        sys.exit(f"bundle.py: never imported: {', '.join(sorted(unused))}")
    return "'use strict';\n" + "\n".join(parts)


def replace_once(text, old, new):
    if text.count(old) != 1:
        sys.exit(f"bundle.py: web/index.html should contain exactly one {old}")
    return text.replace(old, new)


html = (root / "web/index.html").read_text()
css = (root / "web/style.css").read_text()
wasm_b64 = base64.b64encode((root / "web/pkg/sundial_core.wasm").read_bytes()).decode()

html = replace_once(html, '<link rel="stylesheet" href="style.css">', f"<style>\n{css}\n</style>")
html = replace_once(
    html,
    '<script type="module" src="js/main.js"></script>',
    f'<script>window.__WASM_BASE64="{wasm_b64}";</script>\n<script>\n{join_modules("main.js")}\n</script>',
)
out = root / "dist/index.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html)
print(f"dist/index.html: {out.stat().st_size/1024:.0f} KiB")
