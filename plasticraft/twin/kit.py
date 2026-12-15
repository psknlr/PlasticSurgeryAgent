"""The capture kit: a ChArUco scale card and a separate check bar, as printed and as seen.

The card fixes metric scale and a world frame; the check bar, printed and mounted separately, verifies them on a
second known length ("calibrate with one known length and verify with another"). Both use the 4×4 ArUco dictionary,
with disjoint marker ids, so one detector pass finds both.

Board coordinates are OpenCV's: millimetres from the board's top-left corner, x to the right, y down the page.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

from .camera import line_intersection_centre


@dataclass(frozen=True)
class ScaleCard:
    squares: tuple[int, int] = (7, 5)
    square_mm: float = 15.0
    marker_mm: float = 11.0
    margin_mm: float = 10.0
    dictionary: str = "DICT_4X4_50"

    @property
    def board_mm(self) -> tuple[float, float]:
        return self.squares[0] * self.square_mm, self.squares[1] * self.square_mm

    @property
    def card_mm(self) -> tuple[float, float]:
        w, h = self.board_mm
        return w + 2 * self.margin_mm, h + 2 * self.margin_mm

    def board(self):
        d = cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, self.dictionary))
        return cv2.aruco.CharucoBoard(self.squares, self.square_mm, self.marker_mm, d)

    def corners_mm(self) -> np.ndarray:
        """The inner chessboard corners in board coordinates (N × 3, z = 0), indexed by ChArUco corner id."""
        return np.asarray(self.board().getChessboardCorners(), dtype=np.float64).reshape(-1, 3)

    def image(self, px_per_mm: float = 12.0) -> np.ndarray:
        w, h = self.card_mm
        size = (round(w * px_per_mm), round(h * px_per_mm))
        return self.board().generateImage(size, marginSize=round(self.margin_mm * px_per_mm))

    def spec(self) -> dict:
        return {"type": "charuco", "dictionary": self.dictionary, "squares": list(self.squares),
                "square_mm": self.square_mm, "marker_mm": self.marker_mm, "margin_mm": self.margin_mm}


@dataclass(frozen=True)
class CheckBar:
    """Two markers on a tall card, their centres a known distance apart along the card's long axis."""
    ids: tuple[int, int] = (40, 41)
    marker_mm: float = 20.0
    centre_distance_mm: float = 120.0
    card_mm: tuple[float, float] = (36.0, 160.0)
    dictionary: str = "DICT_4X4_50"

    def centres_page_mm(self) -> list[tuple[float, float]]:
        """Marker centres on the page: millimetres from the card's top-left corner, y down."""
        w, h = self.card_mm
        return [(w / 2, h / 2 - self.centre_distance_mm / 2), (w / 2, h / 2 + self.centre_distance_mm / 2)]

    def image(self, px_per_mm: float = 12.0) -> np.ndarray:
        w, h = self.card_mm
        img = np.full((round(h * px_per_mm), round(w * px_per_mm)), 255, np.uint8)
        d = cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, self.dictionary))
        side = round(self.marker_mm * px_per_mm)
        for mid, (cx, cy) in zip(self.ids, self.centres_page_mm()):
            m = cv2.aruco.generateImageMarker(d, mid, side)
            x0, y0 = round(cx * px_per_mm - side / 2), round(cy * px_per_mm - side / 2)
            img[y0:y0 + side, x0:x0 + side] = m
        return img

    def spec(self) -> dict:
        return {"type": "aruco-pair", "dictionary": self.dictionary, "ids": list(self.ids), "marker_mm": self.marker_mm,
                "centre_distance_mm": self.centre_distance_mm, "card_mm": list(self.card_mm)}


@dataclass
class Detection:
    """What the kit looks like in one frame. Pixel coordinates follow COLMAP: pixel centres at +0.5."""
    charuco_ids: np.ndarray = field(default_factory=lambda: np.zeros(0, np.int32))
    charuco_px: np.ndarray = field(default_factory=lambda: np.zeros((0, 2)))
    check_px: dict[int, np.ndarray] = field(default_factory=dict)   # marker id → its centre (diagonals' meet)
    check_corners: dict[int, np.ndarray] = field(default_factory=dict)  # marker id → 4 corners


def detector(card: ScaleCard, bar: CheckBar):
    params = cv2.aruco.DetectorParameters()
    params.cornerRefinementMethod = cv2.aruco.CORNER_REFINE_SUBPIX
    charuco = cv2.aruco.CharucoDetector(card.board())
    aruco = cv2.aruco.ArucoDetector(cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, bar.dictionary)), params)
    return charuco, aruco


def detect(gray: np.ndarray, card: ScaleCard, bar: CheckBar, dets=None) -> Detection:
    charuco, aruco = dets or detector(card, bar)
    out = Detection()
    cc, ci, _, _ = charuco.detectBoard(gray)
    if ci is not None and len(ci) >= 4:
        px = cc.reshape(-1, 2).astype(np.float64)
        px = cv2.cornerSubPix(gray, px.astype(np.float32).reshape(-1, 1, 2), (5, 5), (-1, -1),
                              (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 40, 0.01)).reshape(-1, 2)
        out.charuco_ids = ci.ravel().astype(np.int32)
        out.charuco_px = px.astype(np.float64) + 0.5
    corners, ids, _ = aruco.detectMarkers(gray)
    if ids is not None:
        for c, i in zip(corners, ids.ravel()):
            if int(i) in bar.ids:
                q = c.reshape(4, 2).astype(np.float64) + 0.5
                out.check_corners[int(i)] = q
                out.check_px[int(i)] = line_intersection_centre(q)
    return out
