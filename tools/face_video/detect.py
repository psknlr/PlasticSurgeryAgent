"""Face landmarks for every frame of a video, from the same model file the browser loads.

    python tools/face_video/detect.py VIDEO face_landmarker.task OUT.json [--video-mode]

The browser runs this model through MediaPipe's web build, this script through its Python build (Apache-2.0).
"""
import argparse
import json
from pathlib import Path
import time

import cv2
import mediapipe as mp
from mediapipe.tasks import python as tasks
from mediapipe.tasks.python import vision


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("video", type=Path)
    p.add_argument("model", type=Path)
    p.add_argument("out", type=Path)
    p.add_argument("--video-mode", action="store_true", help="track between frames, as a live preview does")
    p.add_argument("--side", type=int, default=1080, help="long side given to the detector")
    a = p.parse_args()
    mode = vision.RunningMode.VIDEO if a.video_mode else vision.RunningMode.IMAGE
    options = vision.FaceLandmarkerOptions(
        base_options=tasks.BaseOptions(model_asset_buffer=a.model.read_bytes()), running_mode=mode, num_faces=1 if a.video_mode else 2,
        min_face_detection_confidence=.26, min_face_presence_confidence=.34)
    rows, spent = [], 0.
    with vision.FaceLandmarker.create_from_options(options) as task:
        cap = cv2.VideoCapture(str(a.video))
        fps = cap.get(cv2.CAP_PROP_FPS)
        while True:
            ok, im = cap.read()
            if not ok:
                break
            h, w = im.shape[:2]
            s = min(1, a.side / max(h, w))
            small = cv2.resize(im, (round(w * s), round(h * s)), interpolation=cv2.INTER_AREA)
            image = mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(small, cv2.COLOR_BGR2RGB))
            t = time.perf_counter()
            r = task.detect_for_video(image, round(len(rows) * 1000 / fps)) if a.video_mode else task.detect(image)
            spent += time.perf_counter() - t
            faces = r.face_landmarks
            rows.append([[round(q.x, 6), round(q.y, 6)] for q in faces[0]] if len(faces) == 1 else None)
    a.out.write_text(json.dumps({"fps": fps, "width": w, "height": h, "mode": mode.name,
                                 "msPerFrame": round(1000 * spent / max(1, len(rows)), 2), "frames": rows}))
    print(a.out, len(rows), "frames", sum(r is not None for r in rows), "with a face",
          f"{1000 * spent / max(1, len(rows)):.1f} ms each")


if __name__ == "__main__":
    main()
