"""Optional browser test of the actual patient SVG against a labelled original, with synthetic data only.

Install the dev extra, Playwright and its Chromium. Run from the checkout with
python tools/check_preview_pixels.py [--chromium /path/to/chromium].
"""
import argparse
import json
import os
from pathlib import Path
import sys

from fastapi.testclient import TestClient
from playwright.sync_api import sync_playwright

# Compare the same rendered watermark on both copies, so no row or column is exempt.
COMPARE = """async ([before, after, mask, scale]) => {
    async function render(xml) {
        const im = new Image();
        im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
        await im.decode();
        const c = document.createElement("canvas");
        c.width = im.naturalWidth * scale;
        c.height = im.naturalHeight * scale;
        const g = c.getContext('2d');
        g.drawImage(im, 0, 0, c.width, c.height);
        return g.getImageData(0, 0, c.width, c.height).data;
    }
    const [a, b, m] = await Promise.all([before, after, mask].map(render));
    if (a.length !== b.length || a.length !== m.length) throw Error('size mismatch');
    let inside = 0, outside = 0;
    for (let i = 0; i < a.length; i += 4) {
        if (a[i] === b[i] && a[i+1] === b[i+1] && a[i+2] === b[i+2] && a[i+3] === b[i+3]) continue;
        if (m[i+3] > 0) inside++; else outside++;
    }
    return {scale, inside, outside};
}"""


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chromium")
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    sys.path[:0] = [str(root / "demo"), str(root)]
    for key in list(os.environ):
        if key.startswith("PLASTICRAFT_"):
            os.environ.pop(key)
    import _kit as k
    from test_review_gate import ROUTINE, answer_open_questions
    from plasticraft.api.app import create_app
    from plasticraft.synthetic.fixtures import render_record
    from plasticraft.synthetic.faces import preview_watermark
    from plasticraft.synthetic.svg import svg_doc

    ts, who, request = ROUTINE["R7"]
    system = k.system(ts)
    try:
        _, run = k.create(system, who, request)
        run = answer_open_questions(system, run)
        if k.approve(system, k.SURGEON, run)[0] != 200:
            raise RuntimeError("approval failed")
        gen = k.outputs(system, run, "R7", "generate")
        original = render_record(system.record(gen["ref"]))
        points = " ".join(f"{x},{y}" for x, y in gen["region"]["polygon"])
        mask = svg_doc(f'<polygon points="{points}"/>')
        shown = {v for p in run["draft"]["patient"]["paragraphs"] for v in p.get("previews", [])}
        if not shown or len(shown) >= len(gen["variants"]):
            raise RuntimeError("need at least one eligible and one suppressed variant")
        headers = {"Authorization": "Bearer syn-patient-10"}
        with TestClient(create_app(system=system)) as client, sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=args.chromium, headless=True)
            page = browser.new_page()
            for variant in gen["variants"]:
                vid = variant["variant_id"]
                path = f"/v1/runs/{run['run_id']}/previews/{vid}.svg"
                resp = client.get(path, headers=headers)
                if vid not in shown:
                    if resp.status_code != 404:
                        raise RuntimeError("suppressed preview was accessible")
                    continue
                resp.raise_for_status()
                label = preview_watermark(variant["label"])
                if label not in resp.text:
                    raise RuntimeError("required label missing")
                baseline = original.rsplit("</svg>", 1)[0] + label + "</svg>"
                for scale in (1, 2):
                    counts = page.evaluate(COMPARE, [baseline, resp.text, mask, scale])
                    print(json.dumps({"variant": vid, **counts}))
                    if counts["outside"] or not counts["inside"]:
                        raise RuntimeError("preview did not change only the approved region")
            browser.close()
    finally:
        system.close()


if __name__ == "__main__":
    main()
