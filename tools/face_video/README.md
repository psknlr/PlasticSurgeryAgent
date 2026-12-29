# Face video bench

Measures the capture page's reconstruction (`web/facefit`) on videos whose true surface is known. The page's own
modules run unchanged; only decoding differs outside a browser.

| File | What it does |
|---|---|
| `render.py` | Renders a 13 s, 1080 × 1920 H.264 video of a turning head (or of a phone moving round one), with highlights, motion blur, exposure drift and sensor noise, and writes the true cameras and surface |
| `detect.py` | Finds landmarks in every frame, with the model file the page loads |
| `run.mjs` | Picks frames and reconstructs with the page's modules, as the page does (81 views, or `--fast`), or takes the stills of the guided mode (`--stills 9`) |
| `score.py` | Distance from every vertex to the true surface, after the best similarity |
| `browser_check.mjs` | The published page in a real Chrome, by file and by a pretend camera, to a downloaded model (CI job `capture-page`) |

The head is the public scan this repository already ships ("Infinite, 3D Head Scan" by Lee Perry-Smith, CC BY 3.0),
and three hand-made variants of it: a longer nose with a hump, a wide nose and cheeks with a flat tip, and an
asymmetric face. Three of the four have a different skin tone. No real person's footage is read, written or committed.

```sh
python -m pip install numpy scipy opencv-python-headless mediapipe      # or deploy/requirements-twin.txt
python tools/build_browser.py --out dist                                # brings face_landmarker.task
python tools/face_video/render.py out/a --head hump --motion turn --seed 2 --focal 1250
python tools/face_video/detect.py out/a/video.mp4 dist/static/facefit/face_landmarker.task out/a/landmarks.json
node tools/face_video/run.mjs out/a
python tools/face_video/score.py out/a/truth.npz out/a/video.json
```

## Results, 28 December 2026

Mean distance to the true surface over all 28,881 vertices, in millimetres. "Before" is commit 372de54 on the same
videos: its guided mode's 9 or 3 stills, taken where its own rules allow. "Template" is the page's average face with
nothing fitted. Settings were chosen on `d1` to `d4`; `h1` to `h4` were rendered with other seeds, lenses and
movements and only measured.

| Video | Head, movement, seed, focal | Template | Before, 3 stills | Before, 9 stills | Now, 9 stills | Now, video |
|---|---|---:|---:|---:|---:|---:|
| d1 | original, turn, 1, 1420 | 1.04 | 1.10 | 1.27 | 0.38 | **0.32** |
| d2 | hump, turn, 2, 1250 | 1.07 | 0.99 | 1.28 | 0.54 | **0.43** |
| d3 | wide, turn, 3, 1650 | 1.50 | 1.29 | 1.60 | 0.45 | **0.34** |
| d4 | asym, orbit, 4, 1420 | 1.26 | 1.07 | 1.34 | 0.69 | **0.62** |
| h1 | original, orbit, 11, 1300 | 1.04 | 1.00 | 1.36 | 0.39 | **0.34** |
| h2 | hump, orbit, 12, 1550 | 1.07 | 1.02 | 1.33 | 0.45 | **0.45** |
| h3 | wide, orbit, 13, 1480 | 1.50 | 1.39 | 1.56 | 0.40 | **0.32** |
| h4 | asym, turn, 14, 1350 | 1.26 | 1.14 | 1.48 | 0.73 | **0.73** |
| r1 | hump, turn, 31, 1380, `--move 4` (mouth and jaw move up to 4 mm) | 1.07 | 1.06 | 1.45 | 0.54 | **0.49** |
| r2 | wide, turn, 32, 1290, `--clutter` | 1.50 | 1.53 | 1.75 | 0.47 | **0.38** |
| r3 | original, turn, 33, 1500, `--dim 3` | 1.04 | 1.11 | 1.50 | 0.41 | **0.40** |

On `h1` to `h4` the 95th percentile fell from 3.56–4.25 mm (before, 9 stills) to 1.09–2.42 mm, and the nose's mean from
1.20–1.66 mm to 0.46–1.23 mm. The darkest skin tone (asym) is the least accurate: its texture is closest to the noise.
Three stills still give a rough shape, 0.8 to 1.2 mm: there is too little overlap to match skin.

**Time.** One thread of a 2.1 GHz Xeon, Node 22, decoding excluded: 3.0–3.4 s for a video's 18–20 views (landmark fit
0.2–0.3 s, matching and adjustment 2.1–2.4 s, texture 0.5 s, sliders 0.1 s). The build it replaces took 1.0–1.1 s for 9
stills. The calculation is slower; what it saves is the capture. In GitHub's Chrome, an 11 s clip took 15.4 s from
choosing the file to the model, and filming the same clip took 13.1 s, 2.7 s of them after the last frame. The guided
mode waits 1.5 s between automatic shots and half a second before each, so nine take at least 16 s before anyone
moves.

In that Chrome run the file's model was 0.38 mm from the true surface on average and the filmed one 0.43 mm.

## 81 views, 29 December 2026

The page now builds from 81 views of a video by default, and offers the earlier 17 to 20 as a quicker mode. The
calculation changed with it, for both: a vertex is compared with up to 24 views in place of 8, each 4° of direction
once before any twice; its patch is averaged with those of up to 8 views within 12°; the cameras are adjusted on more
matching vertices; a view with too few matches is left out in place of ending the refinement; and there is a fifth
round. The landmark fit still takes its shape from views at least 4° apart; the others are then placed on it, so that
all 81 reach the matching. Mean distance in millimetres; settings were chosen on `d1` to `d4` alone.

| Video | 28 December, video | Now, 9 stills | Now, quick (17–20 views) | Now, 81 views |
|---|---:|---:|---:|---:|
| d1 | 0.32 | 0.36 | 0.25 | 0.28 |
| d2 | 0.43 | 0.53 | 0.40 | 0.36 |
| d3 | 0.34 | 0.41 | 0.31 | 0.28 |
| d4 | 0.62 | 0.60 | 0.48 | 0.43 |
| h1 | 0.34 | 0.37 | 0.30 | 0.33 |
| h2 | 0.45 | 0.41 | 0.37 | 0.31 |
| h3 | 0.32 | 0.38 | 0.28 | 0.26 |
| h4 | 0.73 | 0.68 | 0.55 | 0.50 |
| r1 | 0.49 | 0.54 | 0.39 | 0.41 |
| r2 | 0.38 | 0.41 | 0.33 | 0.29 |
| r3 | 0.40 | 0.39 | 0.33 | 0.31 |
| **Mean of the seven not tuned on** | **0.44** | **0.46** (h1 to h4) | **0.36** | **0.34** |

Most of the improvement is the calculation's: it reaches 0.36 mm with about 20 views. All 81 take it to 0.34 mm, and
were closer than 20 on five of the seven and further on `h1` and `r1`. They cost 8 s of calculation on one idle
2.1 GHz thread against 3.8 s (2.5 s before), about twice as many looks at a file, and up to about 115 MB of face crops,
cut to 640 pixels tall. Whether more views help on a real face, with blinking and an unsteady hand, is not known.

## What this cannot show

- One scan and shapes derived from it are not a population. Nothing here has been checked on a real face or a real phone.
- The rendered head is bald and its eyes are closed. Hair over the forehead, glasses, beards and blinking are untested.
- The scale is unknown to the page, so size is removed before measuring. The figures say how well the shape agrees,
  never how well a length could be read.
- The distance is to the nearest true surface. A vertex that slid along the skin costs nothing.
