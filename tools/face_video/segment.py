"""Hair masks for the head window of every frame, from the model file the browser loads.

    python tools/face_video/segment.py DIR hair_segmenter.tflite

Reads DIR/video.mp4 and DIR/landmarks.json (detect.py); writes DIR/heads.json (one window per frame, the page's own
headWindow) and DIR/heads.bin (each window's picture and mask, RGBA with the mask as A).
"""
import argparse
import json
from pathlib import Path
import time

import cv2
import mediapipe as mp
import numpy as np
from mediapipe.tasks import python as tasks
from mediapipe.tasks.python import vision


def window(face, w, h, tall=420):               # web/facefit/hair.js, headWindow
    p = np.array(face[:468])
    (l, t), (r, b) = p.min(0), p.max(0)
    s, cx = (b - t) * h, (l + r) / 2 * w
    x0, x1 = max(0, int(np.floor(cx - 1.45 * s))), min(w, int(np.ceil(cx + 1.45 * s)))
    y0, y1 = max(0, int(np.floor(t * h - .8 * s))), min(h, int(np.ceil(b * h + .75 * s)))
    return x0, y0, x1, y1, min(1, tall / (y1 - y0))


def soften(im):
    return cv2.blur(cv2.blur(im, (7, 7)), (7, 7))


def stranded(rgb, calm):                            # hair_mask.js, stranded
    light = lambda a: a.astype(np.float32) @ np.float32([.3, .59, .11])
    e = np.minimum(1, soften(soften(np.minimum(255, 400 * abs(light(rgb) - light(calm)) / (light(calm) + 12)))) / 400 - .030).clip(0) / .022
    e = e.clip(0, 1)
    return e * e * (3 - 2 * e)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("dir", type=Path)
    p.add_argument("model", type=Path)
    a = p.parse_args()
    lm = json.loads((a.dir / "landmarks.json").read_text())
    task = vision.ImageSegmenter.create_from_options(vision.ImageSegmenterOptions(
        base_options=tasks.BaseOptions(model_asset_buffer=a.model.read_bytes()), output_confidence_masks=True))
    cap, rows, spent, at = cv2.VideoCapture(str(a.dir / "video.mp4")), [], [], 0
    with open(a.dir / "heads.bin", "wb") as out:
        last = None
        for face in lm["frames"]:
            im = cap.read()[1]
            face = last = face or last           # a head that has turned too far for landmarks is where it was last found
            if face is None:
                rows.append(None)
                continue
            x0, y0, x1, y1, s = window(face, lm["width"], lm["height"])
            size = int((x1 - x0) * s), int((y1 - y0) * s)
            rgb = cv2.cvtColor(cv2.resize(im[y0:y1, x0:x1], size, interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB)
            t = time.perf_counter()
            ask = lambda im: np.asarray(task.segment(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(im))).confidence_masks[-1].numpy_view()).reshape(size[1], size[0]).copy()
            calm = soften(rgb)                                       # as hair_mask.js asks it
            mask, soft = ask(rgb), ask(calm)
            mask += stranded(rgb, calm) * np.maximum(0, soft - mask)
            _, spot = cv2.connectedComponents((mask < .5).astype(np.uint8), connectivity=4)
            closed = (spot == 0) | ~np.isin(spot, np.unique(spot[(soft < .35) & (spot > 0)]))             # hair_mask.js, filled
            mask[closed] = np.maximum(mask, soft)[closed]
            spent.append(time.perf_counter() - t)
            out.write(np.dstack([rgb, np.clip(mask * 255 + .5, 0, 255).astype(np.uint8)]).tobytes())
            rows.append({"at": at, "width": size[0], "height": size[1], "x0": x0, "y0": y0, "scale": s})
            at += 4 * size[0] * size[1]
    (a.dir / "heads.json").write_text(json.dumps(rows))
    print(a.dir, len(spent), "masks,", round(1000 * float(np.median(spent)), 1), "ms each")


if __name__ == "__main__":
    main()
