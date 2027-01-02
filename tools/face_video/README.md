# Face video bench

Measures the capture page's reconstruction (`web/facefit`) on videos whose true surface is known. The page's own
modules run unchanged; only decoding differs outside a browser.

| File | What it does |
|---|---|
| `render.py` | Renders a 13 s, 1080 × 1920 H.264 video of a turning head (or of a phone moving round one), with highlights, motion blur, exposure drift and sensor noise, and writes the true cameras and surface |
| `detect.py` | Finds landmarks in every frame, with the model file the page loads |
| `run.mjs` | Picks frames and reconstructs with the page's modules, as the page does (81 views, `--finest` for 162, `--fullest` for 326, or `--fast`), takes the stills of the guided mode (`--stills 9`) or a single one (`--one`); `--live` ends as filming does, `--guide` with the outline as well; `--plain` leaves the compiled loops out |
| `hair.py`, `segment.py`, `score_hair.py` | Synthetic hair of known shape, its masks from the page's model, and how far the model's hair is from it |
| `score.py` | Distance from every vertex to the true surface, after the best similarity |
| `studio.py`, `skin.py` | The same film as close to a real one as this bench gets: 4K, skin with furrows, pores, wrinkles and freckles down to 0.1 mm, tens of thousands of fine hairs, a lit room, an unsteady hand (needs numba) |
| `score_fine.py` | How much of the skin's fine relief and colour is right, by the size of the detail (0.2 to 6 mm) |
| `score_profile.py` | From the side: how far the line of the profile is from the true one, part by part, the shape of nose, mouth, cheek, jaw, ears and neck, and the skin and its marks beside the face |
| `score_strands.py` | The angle between the model's strands and the true ones |
| `score_skin.py` | Whether hair is painted on the forehead, and how steep the borders between views are, from the texture alone |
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

`render.py` can also make the conditions that spoil a home recording: `--hair fringe` hangs bangs over the forehead,
`--light hard` puts one lamp high and to a side, with shadows, `--eyes` opens the eyes, which then blink and glance
aside, and `--below DEGREES` keeps the camera under the face, so that no picture shows the crown.

`--light side` puts a window beside the head and a lamp behind it, `--shine 3` makes the skin oily enough to clip to
white, and `--brows light|thin` gives fairer or thinner eyebrows.

## Hair that looks like hair, half-hidden ears, eyes, and other people, 2 January 2027

Beside the film, the model's hair looked like a helmet. Most of that was not its shape (it is within 3 mm of the true hair where the film shows it, then
and now) but the way the page drew it:

- **No perspective.** The film is taken from half a metre, and what lies 10 cm behind the face is a sixth smaller in it. The page drew both alike. It now
  looks from 58 cm (`viewer.js`), and zooming changes the lens, not the place.
- **No shine.** Shine had been taken out of the hair's colour and never put back. Hair is now lit along its strands (`sheen.js`), which are ribbons at least a
  pixel wide and no longer lines; the light stays with the viewer, so the shine moves as the head turns. Only single hairs take
  the light's own colour, between half and all of it by how much shine the film had (`extras.shine`): with it on the gaps between them too, a near-black fringe
  came out gray in Chrome (70 of 255, against 35 in its film). Skin gets a soft light as well (`gaze.js`).
- **Edges.** A few hairs stand off the outline, in turns where the hair is coily (`strands.js`). Long hair ended in a lid and spread over the shoulders that
  hide it; it now ends in its strands (`hair.js`). The neck fades out instead of ending in a cut.
- **Ears half under hair.** An ordinary ear is moved, turned and sized until what is seen of it lies on what the film shows as skin (`seated` in `sides.js`),
  and what the film shows under hair is left out while that hair is on (`underHair`, `_HID` in the file). It carries the filmed skin.
- **Eyes.** The page finds each iris and the lids' edges in the finished picture, takes out the highlight the film froze there and puts in one that moves
  (`gaze.js`). Where it does not find them, the eye stays as it is. The eye's shape is not changed.

None of this changes the face's shape or the picture in the file.

**Other people.** Every head so far was made from one scan. `studio.py --people asian_f|asian_m|african_m|african_f|european_f|european_old` gives the scan
another person's head: `people.npz` holds how far each of its corners moves, taken from the shapes of MakeHuman (CC0; read from the data of
the package `anny` 0.6.2, `data/mpfb2`). They share nothing with the face model the page fits with. The skin's picture is still the one scan's, in another tone.

Distance of the drawn picture to the film (mean difference in CIE Lab over seven sides; before is the page of 1 January as it drew its own file), ears in mm
over what shows of them (left / right), and the hair's outer surface against the true one where a view saw it. 326 photos each.

| Head | Picture, before → now | From the front | Shown ear, before → now | Hair surface, before → now |
|---|---|---|---|---|
| **not tuned on** | | | | |
| N5 African woman, curly | 12.9 → 11.1 | 14.1 → 10.9 | 7.0 / 9.0 → 6.1 / 6.7 | 2.64 → 2.64 |
| N6 older European, gray | 10.1 → 10.3 | 11.2 → 12.2 | 4.0 / 2.4 → 3.7 / 2.3 | 3.25 → 3.25 |
| N4 Asian man, short near black * | 13.2 → 10.3 | 15.1 → 10.7 | 3.3 / 6.4 → 2.9 / 2.4 | 2.69 → 2.69 |
| **tuned on** | | | | |
| N1 Asian woman, long near black | 12.9 → 10.9 | 11.3 → 10.9 | 1.5 / 1.5 → 1.7 / 1.5 | 3.15 → 3.12 |
| N2 African man, coily | 17.7 → 15.4 | 19.4 → 15.1 | 2.1 / 2.2 → 2.2 / 2.3 | 2.13 → 2.14 |
| N3 European woman, long dark yellow | 10.3 → 9.5 | 9.4 → 10.4 | 2.7 / 1.4 → 2.2 / 1.6 | 2.76 → 2.75 |
| H1 black, glossy, bob | 13.8 → 11.5 | 11.6 → 11.4 | 2.7 / 2.1 → 2.3 / 1.5 | 2.76 → 2.74 |
| H2 black, coily | 14.1 → 11.7 | 16.3 → 12.0 | 3.0 / 2.6 → 2.4 / 2.2 | 1.97 → 1.98 |

\* N4 was held out, and showed an ear put on a skin-coloured wall and straight hair taken for coils. Both were mended afterwards, so its figures are not an untouched test. N6 set one weight of the view without own hair, which is not in these figures.

- **The face is unchanged** (0.20 to 0.32 mm), and so, by these figures, is the hair's surface: what is new is how it is drawn, its ends, its single hairs and its ears.
- **Worse:** gray hair from the front (N6) and dark yellow hair from the front (N3) lie a little further from the film. An ear's hidden part, now an ordinary ear's, can lie further off
  than before (whole ear, right: H1 4.7 → 8.0 mm, H2 3.3 → 5.3; left: N5 3.5 → 5.6; but N4 right 11.2 → 6.0); it does not show while the own hair is on, and does when it is off. The back of the hair is covered a little less (N4 .67 → .63, H1 .57 → .54), because the ends are strands.
- **Still weak:** spiky outlines (N6) stay a smooth shape; long hair has a step high at the back that no film shows; fringes have a thick lower edge;
  ears of which only a lobe shows (N5) are a guess; black hair is drawn darker than a pale film shows it; the eye's shape; no shoulders.
- **Not tried:** a real person, or this on a real phone. Drawing in the pictures above is a program's copy of the page's; Chrome in CI draws the page itself.
- **Tried and dropped:** smoothing the unseen back over a longer way, and giving it the thickness of the last place seen, to be rid of the step
  (the guessed part went from 7.97 to 8.25 and 9.83 mm off on N1). A first way to keep own hair off the plain ear, in the picture itself, gave way to fading it in the page.

## Hair of every colour, and the front view, 1 January 2027

Black hair came out charcoal or silver-gray, and dark yellow hair drab. Two causes:

- **Haze and shine were painted as colour.** A phone's lens lays a veil of light over the picture and lifts its shadows, and smooth hair mirrors the
  light. The mean of all that was painted. Now each view's veil is estimated from its darkest hair, the shine is taken off by what it is, colourless,
  and a place gets what is left (`hair_paint.js`).
- **Sharp film hid the hair.** The model that finds hair was trained on softer pictures. In sharp film it missed most of gray and fair hair, and one gray
  head came out bald. It is asked a second time on a softened picture, and what only that one calls hair must show strands or lie within hair (`hair_mask.js`).

`studio.py` takes `--light top|window|cool|warm`, `--phone` (how strongly a phone treats the picture), `--gloss`, `--iris`, `--lids plain|single|double` and
the styles `coily`, `waves` and `fine`. `--bare` renders the hair alone without shine or veil: that is the true colour below. Differences
in CIE Lab: `dL` is lightness, above 0 too light; `dC` is colour.

| Hair | Light | before, dL / dC | now, dL / dC |
|---|---|---|---|
| **not tuned on** | | | |
| H1 black, glossy, bob * | cool | +13.1 / 1.2 | +5.0 / 1.1 |
| H2 black, coily | lamp above | +9.3 / 1.2 | +1.6 / 1.2 |
| H3 dark yellow, waves | window behind | -3.2 / 7.3 | -1.6 / 2.8 |
| H4 gray, fine | warm | -1.2 / 1.2 | +0.5 / 1.1 |
| H5 near black, very short | room | +10.3 / 0.4 | +9.4 / 0.3 |
| **tuned on** | | | |
| c0 black | lamp above | +9.5 / 1.1 | +3.8 / 1.6 |
| c1 black, glossy | lamp above | +10.8 / 1.4 | +1.7 / 1.6 |
| c2 black | window behind | +15.3 / 1.1 | +6.5 / 0.6 |
| c3 dark yellow | window behind | -4.0 / 8.9 | -1.3 / 4.0 |
| c4 dark blond | cool | +3.3 / 4.9 | -1.1 / 3.3 |
| c5 gray | lamp above | no hair | -1.0 / 1.2 |
| c6 black, curls | room | +10.1 / 1.5 | +6.2 / 2.5 |

\* `H1` was new when first measured, but its broken hair and crumpled ear led to two corrections. Very short near-black hair stays too light: it has
no deep gaps from which to tell haze from hair.

**Detail.** The picture of the hair is up to twice as fine and nearly every place comes from one view, so strands stay sharp and a parting shows
skin. Where no view looked, filmed curls are carried on. `hairline.js` paints the film on the forehead beside the hair, single hairs
included; that is a second picture, shown under the person's own hair only, so that another hairstyle gets a clean forehead. In 4K the picture of the face is 1536 pixels wide on a computer, which clears the edges of pupils and highlights; lashes and the iris were already at the
limit of the film, so eyes gain little else.

**Ears half under hair** are an estimate. How far they stand out is now read from the front views (`sides.js`, `flare`). Mean error over both ears in
millimetres, live and new: on the four heads it was tuned on 7.1 and 5.0; on `H1` to `H4` 5.1 and 5.5 (3.9 and 3.9, 3.0 and 2.6, 7.9 and 8.6, 5.5 and 7.1). So on new heads it is no gain
on average. Ears in full view stay at 1 to 2 mm (`H5`: 1.7 and 1.6).

All of this is rendered hair on shapes made from one scanned head, with other skin, lids and irises. No real person, and no real variety of faces, has been measured.

## Seen from the side, and 326 photographs, 1 January 2027

The detector of faces loses a turning head about 70 degrees from the front. Until now the film ended there for the page, so it
never saw a true profile. `render.py` and `studio.py` turn as far as asked with `--turn 86`; `score_profile.py` measures what is seen
from the side: `line`, millimetres between the true line of the profile and the model's, and its parts; `shape`, from the
true skin to the model; `skin`, how much of the marks 0.5 to 3 mm wide is right (1 is the same).

Views past the last landmarks are kept by time (`sweep.js`, `aside`) and placed by the skin (`photometric.js`, `onward`): all 48 of
48 on `p1` and on `p2`, which has one hard lamp, 0.3 to 0.9 degrees from the true direction.

Five rendered heads, made for this comparison (`v1` to `v5`: short hair, bald under one hard lamp, two with long hair, light from
a side; with clutter, shake, and a camera that moves):

| mean of 5 heads | before | 162 | 326 |
|---|---|---|---|
| Line of the profile: forehead, mm | 0.25 | 0.26 | 0.27 |
| bridge of the nose, mm | 0.15 | 0.16 | 0.14 |
| tip of the nose, mm | 0.21 | 0.15 | 0.14 |
| lips, mm | 0.21 | 0.16 | 0.16 |
| chin, mm | 0.16 | 0.16 | 0.17 |
| under the jaw, mm | 1.43 | 0.40 | 0.41 |
| Shape: nose, mm | 0.60 | 0.61 | 0.62 |
| mouth, mm | 0.17 | 0.17 | 0.17 |
| cheek, mm | 0.26 | 0.26 | 0.25 |
| jaw, mm | 0.42 | 0.32 | 0.32 |
| neck, mm | 1.46 | 1.31 | 1.30 |
| ears (not hidden by hair), mm | 1.82 | 1.60 | 1.76 |
| Skin detail: face, 0 to 1 | 0.75 | 0.81 | 0.81 |
| beside the face, 0 to 1 | 0.05 | 0.50 | 0.49 |
| ears (not hidden by hair), 0 to 1 | 0.03 | 0.34 | 0.33 |

Faults seen on `v1` to `v4` were mended afterwards, so for those heads the figures are no longer blind: hair was seen on the shaded cheek of the bald
`v2`; beside the long hair of `v3` the detector put landmarks up to 22 degrees wrong, which carried the profile views with them (the skin now says
where every view from 53 degrees on stands); the dark line under the jaw is now drawn to its outline in the side views; an ear took the
shadow behind it for its rim, or stood out far more than the other; what was matched beside the face left bumps at the jaw and a step at the skull, and is now
taken in broad forms; and the outline of an ear half under hair carried it onto the cheek. `v5` was first measured after the first of these, and its ears are under hair.

326 photographs are no better than 162 on these heads. What counts is that the profile is seen at all. The ears carry the film's skin now, but their shape is
no closer than before: nearer on one of the three heads that show them, further off on two. No real person has been measured.

**326 on every device.** The page starts with 326 on phones and computers. Pictures are kept small from the camera on (`compact.js`), what is matched of
their colours is read when asked for, a picture goes as soon as nothing more is read from it, what finds the faces is closed before the building,
and a phone does one step after the other. In Chrome on a CI machine set up like a phone, the whole page peaked at 2.0 GB for a 4K file (2.2 before; 81 photographs
took 1.9 to 2.0 before) and at 1.7 to 2.1 GB for a full HD camera, built in 53 and 45 seconds. Where there is no room for all photographs every second one is used, then every
fourth, and the result says so. A browser that closes the page for want of memory loses the recording, because none is stored; only the number of photographs in
work is noted in the browser while the page is at it, and the next visit starts one step lower and says so. No real phone has been tried.

## Four times the pixels: single hairs and fine skin, 31 December 2026

The page asks the camera for 4K, four times the pixels of the full HD it asked for before, and takes what it gets. The matching
of the face stays on crops 640 pixels tall. From every 4.5 degrees one larger picture of the face (up to 1280 tall) and one of
the head's light and dark (up to 1600 tall) are kept as well, in the way a video holds them (`compact.js`), for two new steps:

- **Single hairs** (`strands.js`). Each view shows a line where a lock runs; two views' lines give its direction in space. 20,000 thin
  strands are drawn along it over the painted shell, whose cut edge now ends 6 mm before the hair does. Where pictures show
  no direction, the hair is curly and the strands wind.
- **Fine relief of the skin** (`relief.js`). While the head turns under a lamp that stays, the walls of a wrinkle change from light to dark
  and a freckle does not. The slopes this gives become a normal map, seen in the plain view under its light. A phone carried round a still
  head changes nothing in the light, and then there is no relief. An appearance, not a measured shape.

Two mistakes in the hair's shape went with it, whatever the camera: masks that missed or invented hair are settled by the colours all the views
agree on (`agreedMasks` in `hair.js`), and a crown no view saw was a cone, because it was taken as seen from the side by cameras that
looked up at it.

**The films.** `studio.py` renders 4K films with skin detail down to 0.1 mm and fine hairs; `render.py`'s heads have none below 0.65 mm, so
they could never show what more pixels do. Settings were chosen on `q1` to `q4` (and the older hair videos were a check). `u1` to `u5`
were rendered afterwards and only measured, with one exception: `u3` showed that relief from a grainy film is worse than none, and it now holds back there
by a rule chosen on `q3`. "Before" is 2579b1b on the same film in full HD, as the live page would have filmed it.

Mean of the five, distances in millimetres:

| | Before, full HD | Now, same full HD film | Now, 4K |
| --- | --- | --- | --- |
| Face | 0.35 | 0.35 | **0.31** |
| Nose | 0.48 | 0.48 | **0.41** |
| Hair the film shows | 5.2 | 4.0 | **3.8** |
| Hair it does not show (a guess) | 6.6 | 5.6 | 5.3 |
| True hair with the model within 10 mm of it, front / back | 59 / 44 % | 59 / 56 % | 65 / 56 % |
| Skin relief 1.2 to 3 mm wide, likeness to the true one (1 is the same) | 0.19 | 0.27 | 0.29 |
| Skin relief 0.5 to 1.2 mm wide | 0.00 | 0.09 | 0.10 |

Hair the film shows, head by head, and how far the strands' direction is from the true one (57 degrees is chance):

| | Before | Now, full HD | Now, 4K | Direction, HD / 4K |
| --- | --- | --- | --- | --- |
| `u1` long, soft light, busy room | 6.6 | 2.9 | 2.9 | 11 / 11 |
| `u2` cropped, hard lamp | 3.5 | 3.2 | 3.2 | 66 / 66 |
| `u3` blond fringe, dim and grainy, side light | 5.1 | 6.5 | 5.2 | 68 / 29 |
| `u4` curly, lit room | 3.3 | 3.1 | 3.1 | 59 / 60 |
| `u5` shoulder length, hard lamp, phone carried round | 7.5 | 4.3 | 4.6 | 22 / 23 |

So most of the hair's gain is the method's and comes with a full HD camera too. 4K itself brings the face 5 to 25 % closer on every one of the five and
rescues the grainy film, whose blond fringe in full HD comes out worse than before.

What does **not** help: larger crops for the matching (1280 tall in place of 640) and more views (162 or 324) leave the face where it was, 0.17 to 0.19 mm on `q1`,
because the views' own agreement limits it. Fine relief stays faint: a likeness of 0.1 to 0.3 shows where the deeper lines run, not their true depth. Curly hair (`u4`) and
cropped hair that stands off the head (`u2`) keep directions no better than chance (57 degrees); the first has none to find, and for the second, views from one height cannot tell standing hair
from lying hair where both run level. The unseen back of the head stays a guess.

**Time and memory.** In GitHub's Chrome the calculation takes about a fifth longer (24 against 20 s for 81 views on machines of the same speed), at
about the same peak memory (1.8 against 1.7 GB for the page's process; 2.0 GB with a 4K file). Reading a 4K file there takes 55 s against
16 s, as it is decoded without a graphics chip. The model file is 11 MB against 3.5 MB.

**Beside a professional scanner.** According to PubMed, a review of face scanners gives mean errors of 0.09 to 0.86 mm for stationary systems and 0.46 to 1.40 mm for
smartphones ([doi:10.3390/children9091390](https://doi.org/10.3390/children9091390)), and two clinical systems differed by 0.43 mm on 26 adults
([doi:10.1016/j.ijom.2017.08.008](https://doi.org/10.1016/j.ijom.2017.08.008)). Those are people; the figures here are rendered heads after a best fit that includes
scale, so the two cannot be compared. What would settle it: the same people scanned in a clinic and filmed with a phone, twice each, surfaces compared.

## The outline for filming oneself, 30 December 2026

`web/facefit/guide.js`, off unless ticked at first and on to begin with since 31 December. It shows where the face should be, begins once it has been there for 0.7 s, and
while filming says to come closer, move back, move to the middle or turn more slowly (above 60 degrees a second). Filming
goes on without a break meanwhile; views taken too fast or too far off are kept only until better ones come, and their
direction is asked for again.

What it is there to prevent, on three heads (`original`, `wide`, `hump`; seeds 51 to 53, `--eyes`), 81 views, mean of the
three in millimetres:

| Recording | Face | Nose | |
| --- | --- | --- | --- |
| As the outline asks: 430 mm, in the middle, 13 s | 0.22 | 0.32 | |
| Too far off, 740 mm, just near enough for the page to accept (`--away 740`) | 0.40 | 0.62 | outline: come closer, does not begin |
| Too fast, 5 s (`--seconds 5`) | 0.32 | 0.45 | outline: turn more slowly |
| 85 mm beside the middle (`--aside 85`) | 0.27 | 0.40 | one side is cut off: two of the three are refused, the figures are the third's; outline: move to the middle, does not begin |

One film that begins too fast and goes on calmly, ended as the page ends it: 0.29 without the outline (`run.mjs --live`), which
stops as soon as every direction has been passed, and 0.24 with it (`--guide`), which asks for the fast ones again. A good
recording gives the same model with and without it.

This shows what bad placing and turning cost, and that the outline notices them. It does not show how well people follow
it: that needs people. The distance it asks for was chosen for a phone's picture of 1080 pixels; the limit of 60 degrees a
second lies between the calm film's fastest moment (52) and the fast film's (110); at 8 s, a little over
it, one head came out at 0.24.

In Chrome (`browser_check.mjs --ways guide`, and `--phone` for a phone's screen) a pretend camera shows someone too far off, then
beside the middle, then well, who turns away too fast and then calmly: the outline says all four, begins by itself and the
model is built.

## Results, 30 December 2026, second round: learned faces, moving light, one photograph

Before is 1b989ed. The two meshes end in slightly different places, so both are compared over the same true skin, where
both have some (`score.py --same`). Mean distance in millimetres.

| | Before | Now |
| --- | --- | --- |
| Face, 162 views, ten heads (`z1` to `z4`, `w1` to `w4`, `g2`, `h1`; settings were chosen on these) | 0.414 | 0.339 |
| Nose, the same | 0.801 | 0.590 |
| Farthest 5 %, the same | 1.50 | 1.13 |
| Face, the seven of them under a hard lamp or side light | 0.477 | 0.388 |
| Face and nose, 81 views, the ten | 0.422, 0.799 | 0.357, 0.628 |
| **Face and nose, 81 views, six videos kept out of it (`h2` `h3` `h4` `r1` `r2` `r3`)** | **0.299, 0.630** | **0.241, 0.401** |
| Face, head turned only 35° to each side (`z1` `w1` `w4` `h1`) | 0.448 | 0.340 |
| Face, only 22° | 0.494 | 0.369 |
| Face, film blurred and grainy (`z1` `w3`) | 0.857 | 0.815 |
| Ears, mean of ten heads | 4.03 | 3.70 |
| Neck, the same | 2.55 | 2.44 |
| One photograph (`run.mjs --one`, four heads, `score.py`) | not possible | 0.80 to 1.17 |

All ten and all six come from one scan and its three variants. How the learned model does on other people is not known
from this, nor whether this scan is among those it was built from.

In GitHub's Chrome, old and new one after the other on the same machine, from the last picture to the model: 162 views took
22.2 s against 30.8, 81 views 19.3 against 22.4; the page held 1.76 GB at most against 2.04 with 162 views and 1.74 against
1.82 with 81. Matching alone went from 13.7 to 7.1 s and from 6.6 to 4.3. That machine has two cores with two threads each;
with four real ones the texture and the hair, side by side, take 5.5 s in Node against 8.8 one after the other.

What did what, on the ten heads with 81 views (`score.py`): 0.454 before; 0.396 with the light and outline changes; 0.374
with the learned faces too.

- **Learned faces** (`prior.js`, `face_prior.bin`, made by `tools/learned_face`): 100 kinds of difference between people and
  16 of expression from Google's GNM Head 3.0 (Apache-2.0). After each round of matching the likeliest such face is
  found; it takes the template's place as what the surface keeps to where the views say little.
- **Light that moves is no skin.** The edge of a shadow or a highlight looks like a mark but stays with the lamp.
  A place whose brightness changes from view to view more than its angle explains counts for less.
- **The outline** of nose and cheeks was read 0.3 to 1.5 mm too far out. It is read in linear
  light now, at the depth where the skin really turns away, and counts for less.
- **An ear mostly under hair** is placed but no longer passes on the size and lean of the part that shows.
- **Speed**: the matching, the adjustment and the visibility test are compiled (`tools/kernel`, WebAssembly with SIMD);
  without it the same loops run as before, to the same face. Pictures move to the worker and are not copied; the texture
  is made in a second worker on machines with four cores.

Tried and not kept, because it did not bring the face closer here: only 32 views by default (as the research kit
proposes; they are spread well, but 81 or 162 were closer); normals from shading; matching in colour differences that
shine does not reach; one patch averaged over all views; several starting depths; trusting the learned face more or less
by vertex; more rounds. Depth networks such as MoGe or Depth Anything are 30 to 140 MB to download before the first
face, and were not tried.

## Results, 30 December 2026: side light, oily skin, fair brows, soft film

Four new heads (`z1` to `z4`: fringe, crop, short hair and fringe again; side light on three) show what real films did: a
two-tone cap, rings at the back, brows wiped off with the bangs, a ridge beside the nose, a white spot by the ear. 162
views each. Millimetres; face: mean over all vertices; ears: mean over the true ears' skin (`score_sides.py`).

| | Before | Now |
| --- | --- | --- |
| Face, six heads settings were chosen on (`z1` `z2` `z3` `g2` `h1` `w4`) | 0.445 | 0.397 |
| Face, four others (`z4` `w1` `w2` `w3`) | 0.649 | 0.567 |
| Nose, the same six and four | 0.707, 0.970 | 0.621, 0.864 |
| Ears in full view (`g2`, `w4`) | 1.12, 1.23 | 1.04, 1.14 |
| Ears that stand far out (`z2`) | 5.23 | 5.03 |
| Ears half under hair (`z1`, `z3`, `z4`) | 6.50, 6.45, 8.25 | 2.71, 6.23, 6.39 |
| Views used of 162, `z1` blurred and grainy | 126 | 162 |

The part of an ear that shows below the hair is now 1 to 4 mm off (4 to 12 before); its hidden upper end is a guess.

## Results, 29 December 2026: bangs, a hard lamp, moving eyes, no crown

Four videos made with those options (seeds 81 to 84), before (f021183) and after. The first two columns are
`score_skin.py`'s; ears count only where they are not under hair.

| Head | Forehead streaked | Steepest border, levels/mm | Face, mm | Ears, mm |
|---|---|---|---|---|
| Original, bangs | 42% → 0% | 33 → 25 | 0.47 → 0.45 | hidden |
| Hump, bangs | 46% → 0% | 23 → 17 | 0.51 → 0.49 | hidden |
| Asymmetric, bangs | 47% → 0% | 22 → 16 | 0.74 → 0.71 | hidden |
| Wide, cropped | 0% → 0% | 31 → 24 | 0.46 → 0.48 | 1.5 → 1.3 |

About 16 to 24 levels remain at the edge of the lips and in the folds of the lids, which are real. The four heads share
one scan's skin, and none is a person's recording.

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
page then started with 162 on a computer and with 81 on a phone; since 1 January 2027 it starts with 326 on both.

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
