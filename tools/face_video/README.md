# Face video bench

Measures the capture page's reconstruction (`web/facefit`) on videos whose true surface is known. The page's own
modules run unchanged; only decoding differs outside a browser.

| File | What it does |
|---|---|
| `render.py` | Renders a 13 s, 1080 × 1920 H.264 video of a turning head (or of a phone moving round one), with highlights, motion blur, exposure drift and sensor noise, and writes the true cameras and surface |
| `detect.py` | Finds landmarks in every frame, with the model file the page loads |
| `run.mjs` | Picks frames and reconstructs with the page's modules, as the page does (81 views, `--finest` for 162, or `--fast`), or takes the stills of the guided mode (`--stills 9`) |
| `hair.py`, `segment.py`, `score_hair.py` | Synthetic hair of known shape, its masks from the page's model, and how far the model's hair is from it |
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

## 162 views and a smoother surface, 29 December 2026

`--finest` keeps up to 162 views. With more than 100, each vertex compares 40 of them instead of 24 and neighbouring
vertices take different ones; before that, about 18 of the 162 were held by too few points and dropped. All runs below
also end with a light fairing (`fair` in `photometric.js`), chosen on `d1`, `d2` and `d4`.

| Video | 81, no fairing | 81 | 162 |
|---|---:|---:|---:|
| h1 | 0.330 | 0.330 | 0.312 |
| h2 | 0.310 | 0.311 | 0.309 |
| h3 | 0.255 | 0.258 | 0.271 |
| h4 | 0.498 | 0.497 | 0.488 |
| r1 | 0.406 | 0.405 | 0.412 |
| r2 | 0.295 | 0.298 | 0.305 |
| r3 | 0.307 | 0.304 | 0.317 |
| **Mean** | **0.343** | **0.343** | **0.345** |

So 162 views are no closer than 81 here, nor sharper: the median angle to the true surface was 8.8 degrees with both
before fairing, and the texture's fine contrast was the same. They cost about 2.3 times the calculation (24 against 10.6 s,
two runs side by side) and twice the memory. A real video is noisier than these; whether it gains is not known. The
page starts with 162 on a computer and with 81 on a phone.

The fairing moves the surface by 0.1 mm on average. On `d1` and `d4` it took the median angle from 7.8 to 7.4 and from
10.5 to 10.1 degrees without changing the distance, and over the seven videos above from 8.75 to 8.25; ten times as much brought the distance up by 0.01 to 0.02 mm, a
hundred times by 0.12 to 0.14 mm.

## Hair, 29 December 2026

`render.py --hair short|bob|long|curly` grows strands from the scan's own scalp (`hair.py`, made up here, no library
and no person), so that the outer surface of the hair is known. `segment.py` runs the page's hair model on every frame,
`run.mjs` then builds the hair as the page does, and `score_hair.py` measures it after aligning the face alone.

Millimetres to the true outer surface. "Seen" is what at least one view saw, "guessed" the rest, mostly the back of
the head. "Reached" is the share of the true hair surface with a model surface within 10 mm. Settings were chosen on
`k1` and `k2`; the others were only measured.

| Video | Head, movement, hair, distance | Seen, mean | Seen, 90 % below | Guessed, mean | Reached, front and sides | Reached, back |
|---|---|---:|---:|---:|---:|---:|
| k1 | original, turn, short, 480 mm | 3.5 | 6.2 | 3.9 | 77 % | 65 % |
| k2 | hump, turn, long, 560 mm | 4.2 | 9.9 | 6.5 | 68 % | 55 % |
| j1 | wide, turn, bob, 520 mm | 3.6 | 6.9 | 6.0 | 67 % | 57 % |
| j2 | asym, orbit, curly, 560 mm | 3.1 | 6.0 | 3.6 | 69 % | 71 % |
| j3 | hump, orbit, short, 560 mm | 2.8 | 5.6 | 4.0 | 77 % | 64 % |
| j4 | original, turn, long, 600 mm | 3.9 | 7.9 | 6.4 | 71 % | 55 % |

Over `j1` to `j4` that is 3.3 mm where the video saw the hair and 5.0 mm where it did not (3.8 and 6.5 before small
holes behind the ears were closed, the surface smoothed further and its edge let down onto the skin; that was judged on
pictures of these same videos). A little less of the back is reached. Long hair is ragged below the
chin, where shoulders and the edge of the picture cut its outline.

It takes about 2 to 2.4 s of calculation on one 2.1 GHz thread and 32 looks of the 0.8 MB hair model at 25 ms each. Three
bald heads gave no hair, as they should.

The face is computed first and never changed by the hair. But skin that hair covers is not seen: with hair the forehead
was 0.7 to 3 mm off, against 0.4 to 0.7 mm on two bald heads. Leaving hair-covered points out of the matching made no
real difference (0.60 against 0.64 mm on `k2`, 0.48 against 0.45 mm on `j1`) and was not kept.

What it does not do: single strands, fringes thinner than a few millimetres, hollows no outline shows, or anything outside the
picture. The skull under it is generic (`web/facefit/head.js`). Real hair has not been tried.

## Ears and neck, 29 December 2026

`render.py --parts out|large|small` gives the scan other ears and another neck, and `--hair crop` leaves its ears bare.
`run.mjs` writes the head it built and the plain one it started from; `score_sides.py` measures both, after aligning the
face alone. Millimetres from the true skin of the ears, and of the front and sides of the neck, mean of all points.

| Video | Head, parts, movement, hair | Ears, plain | Ears, measured | Neck, plain | Neck, measured |
|---|---|---:|---:|---:|---:|
| g2 | original, own, orbit, crop | 7.1 | 1.2 | 7.4 | 1.5 |
| g3 | asym, small, turn, crop | 5.9 | 1.3 | 5.1 | 2.8 |
| g4 | hump, own, turn, none | 7.5 | 1.5 | 7.5 | 2.1 |
| g5 | asym, large, orbit, none | 9.0 | 1.3 | 11.8 | 2.1 |

Settings were chosen on eight other videos (`h1`, `e1`, `e2`, `f1` to `f4`, `g1`). One of `g3`'s ears was first
turned down as hidden, and the limit for that was then lowered, so `g3` is not quite unseen. The worst of the eight,
`f2`, has ears that stand far out: 2.7 mm against 9.1.

An ear mostly under hair counts as hidden. On `f3`, `j1` to `j4`, `k1` and `k2` none was called measured, and such an ear stays
an estimate, 4 to 8 mm off. The step takes about 6 s of calculation on one 2.1 GHz thread. The face is not changed by it.

The ears' finer folds are not measured: place, size, turn and a slight bend are. The part of the lower neck that no two directions
agree on is smooth guesswork. A real neck twists as the head turns, collars and jewellery hide parts of it, and none of
that is in these videos.

## What this cannot show

- One scan and shapes derived from it are not a population. Nothing here has been checked on a real face or a real phone.
- The rendered eyes are closed. Real hair, glasses, beards and blinking are untested.
- The scale is unknown to the page, so size is removed before measuring. The figures say how well the shape agrees,
  never how well a length could be read.
- The distance is to the nearest true surface. A vertex that slid along the skin costs nothing.

## Adaptive sampling trial

See the [selection rules and paired synthetic results](ADAPTIVE.md).

Select 自适应 (Adaptive) on the video panel. Existing defaults, guided modes, FAST, DENSE and FINEST stay available.
The three trial budgets cap retained views at 40, 56 or 81 depending on device hints.
The 6° sectors protect a horizontal path when the pool is full. Sides get closer spacing. A live strong stop
requires both tilts, a front, and sharp paths with gaps at most 11° to both profiles (at least 63°).
The ordinary patience fallback can finish a less complete sweep. A file gets at most one extra pass into gaps.
No posterior camera is synthesized. The unobserved head still depends on the template.

Run from the root with Node 22+, ffmpeg with libx264, Python, NumPy and SciPy.

```sh
bash tools/face_video/adaptive_bench.sh out-adaptive
# Optional, Python Playwright with Chromium and ffmpeg with libvpx. No camera or detector.
python tools/face_video/check_sampler.py out-adaptive/101
# Existing scan fixture DIR from render.py and detect.py, optionally segment.py
node tools/face_video/run.mjs DIR --adaptive phone
python tools/face_video/score.py DIR/truth.npz DIR/adaptive_phone.json
# Full published-page test on the original portrait fixture with separately built assets
node tools/face_video/browser_check.mjs --site dist --dir DIR --ways auto,autoLive
```

The Node options are `--adaptive small|phone|desktop`, or add `--selectOnly` to inspect selection alone.
The Node comparison keeps the existing native-resolution face crops for all modes. Only the browser enforces crop
height limits. Crop bytes exclude head windows, decoder, pyramids, worker and GPU memory. Timings printed by
reconstruct exclude seeking, decoding, detection, frame selection and export. Read actual kept and fitted counts.
A short clip with `--finest` may have far fewer than 162. The paired fixture uses `--look 30` for that baseline.

The standalone check uses one model-family mesh with projected noisy landmarks, two noise seeds, grayscale
texture and no hair. It bypasses MediaPipe. Do not pool it with the scan benchmark above. The slice check
compares the front silhouette at ±75° and ±90° over 61 heights after a face similarity alignment.
The repeat check compares convex supports of the completed head across two recordings at 36 azimuths and 24
in-plane directions each. A stable template can score well on this check even when the back is wrong.
Neither real faces nor physical phones have been validated by these checks.
