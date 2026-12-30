#!/usr/bin/env python3
"""Bundle web/ + the .wasm into one self-contained dist/index.html.

The wasm is inlined as base64 (window.__WASM_BASE64); app.js uses it when
present and otherwise fetches pkg/sundial_core.wasm, so the dev version in
web/ and the single-file version run identical code.
"""
import base64
import pathlib

root = pathlib.Path(__file__).resolve().parent.parent
html = (root / "web/index.html").read_text()
css = (root / "web/style.css").read_text()
js = (root / "web/app.js").read_text()
wasm_b64 = base64.b64encode((root / "web/pkg/sundial_core.wasm").read_bytes()).decode()

html = html.replace(
    '<link rel="stylesheet" href="style.css">',
    f"<style>\n{css}\n</style>",
)
html = html.replace(
    '<script src="app.js"></script>',
    f'<script>window.__WASM_BASE64="{wasm_b64}";</script>\n<script>\n{js}\n</script>',
)
out = root / "dist/index.html"
out.parent.mkdir(exist_ok=True)
out.write_text(html)
print(f"dist/index.html: {out.stat().st_size/1024:.0f} KiB")
