"""How clean the skin of a reconstruction is: hair painted on the forehead, and borders between the views it came from.

    python tools/face_video/score_skin.py TEXTURE.png [...] [--hair .06] [--borders 7]

Read from the face's texture alone, in the template's layout. `hair`: the share of the forehead, brows left out, that is
streaked from side to side as thin strands are, or far darker than the cheeks. `borders`: the steepest changes of tone
(99th percentile, grey levels a millimetre) round the mouth and under the eyes, where skin has none.
"""
import argparse
import json
from pathlib import Path

import cv2
import numpy as np

MODEL = Path(__file__).parents[2] / "plasticraft" / "twin" / "data" / "canonical_face.json"
FOREHEAD = [54, 103, 67, 109, 10, 338, 297, 332, 284, 298, 293, 334, 296, 336, 9, 107, 66, 105, 63, 68]
LIPS = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]
CHEEKS = [50, 280, 101, 330, 36, 266, 205, 425]


def fill(uv, ids, size):
    m = np.zeros((size, size), np.uint8)
    cv2.fillPoly(m, [np.round(uv[ids] * size).astype(np.int32)], 1)
    return m


def measure(path):
    im = cv2.imread(str(path)).astype(np.float32)
    size, uv = im.shape[0], np.array(json.loads(MODEL.read_text())["uvs"])
    grey = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY)
    k = size / 1024
    inside = fill(uv, FOREHEAD, size)
    for i in [70, 63, 105, 66, 107, 300, 293, 334, 296, 336]:              # the brows
        cv2.circle(inside, tuple(int(v) for v in np.round(uv[i] * size)), round(38 * k), 0, -1)
    # Strands hang: they change from side to side far more than from top to bottom.
    across = np.abs(cv2.Sobel(cv2.GaussianBlur(grey, (0, 0), 1.2 * k), cv2.CV_32F, 1, 0, ksize=3)) / (grey + 20)
    down = np.abs(cv2.Sobel(cv2.GaussianBlur(grey, (0, 0), 1.2 * k), cv2.CV_32F, 0, 1, ksize=3)) / (grey + 20)
    streak = cv2.GaussianBlur(across, (0, 0), 8 * k) - cv2.GaussianBlur(down, (0, 0), 8 * k)
    cheek = np.median([grey[tuple(np.round(uv[i][::-1] * size).astype(int))] for i in CHEEKS])
    dark = cv2.GaussianBlur(grey, (0, 0), 4 * k) < .5 * cheek
    hair = float(((streak > .10) | dark)[inside > 0].mean())
    soft = cv2.GaussianBlur(im, (0, 0), 3 * k)
    step = np.sqrt((cv2.Sobel(soft, cv2.CV_32F, 1, 0, ksize=3) ** 2 + cv2.Sobel(soft, cv2.CV_32F, 0, 1, ksize=3) ** 2).sum(2)) / 8
    grown = lambda m, r: cv2.dilate(m, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * round(r * k) + 1,) * 2))
    lips, y = fill(uv, LIPS, size), np.arange(size)[:, None]
    mouth = (grown(lips, 90) > 0) & (grown(lips, 26) == 0) & (y > uv[2][1] * size + 22 * k)
    eyes = np.zeros((size, size), bool)
    for inner, outer, low in ((133, 33, 145), (362, 263, 374)):
        x = np.arange(size)[None, :]
        lo, hi = sorted((uv[inner][0] * size, uv[outer][0] * size))
        eyes |= (x > lo) & (x < hi) & (y > uv[low][1] * size + 42 * k) & (y < uv[low][1] * size + 95 * k)
    borders = float(np.percentile(step[mouth | eyes], 99) * 5 * k)
    return {"hair": round(hair, 3), "borders": round(borders, 2)}


def main():
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("texture", type=Path, nargs="+")
    p.add_argument("--hair", type=float)
    p.add_argument("--borders", type=float)
    a = p.parse_args()
    for path in a.texture:
        row = measure(path)
        print(path, json.dumps(row))
        if a.hair is not None and row["hair"] > a.hair or a.borders is not None and row["borders"] > a.borders:
            raise SystemExit("the skin is not clean")


if __name__ == "__main__":
    main()
