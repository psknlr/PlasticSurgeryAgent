"""The twin bench: synthetic phone captures of the reference head, with exact ground truth.

``python -m plasticraft.twin.bench --out DIR`` renders a capture (``DIR/capture``: JPEG frames and the manifest a
phone would upload) and its ground truth (``DIR/truth``: cameras, the head's surface in millimetres, the cards).
The reconstruction reads only ``capture``; the bench's evaluation reads ``truth``.

Rendering needs Node with Playwright and Chromium (the scene is three.js, with the studio's skin); developing the
frames needs NumPy and OpenCV.
"""
