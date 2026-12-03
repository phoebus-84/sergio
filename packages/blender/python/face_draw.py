"""A face drawn by code, one frame at a time, on its layer.

Imported by the scripts that put a face on a head (face-make.py, rig-shot.py,
stage-shot.py). It knows nothing of Blender: it reads a face's geometry (from
its face.json, in the layer's own space, u right and v up from 0 to 1) and its
base images, and draws one frame of @av/face's parameters into two arrays: the
layer (colour and alpha) and the inside of the mouth (for measuring it).

The look is a toy's: eyes are beads with a shine, as they were painted; brows
are arcs; the mouth is a line when closed and a dark opening with teeth and
tongue when open. Every colour of ink is the one the model painted.
"""
import numpy as np

MOUTH_IN = np.array([0.22, 0.05, 0.06], np.float32)
TEETH = np.array([0.96, 0.94, 0.90], np.float32)
TONGUE = np.array([0.78, 0.36, 0.38], np.float32)
WHITE = np.ones(3, np.float32)
# How far a bead moves for a look, as a share of its own size, for 25° across and 20° up.
GAZE_REACH = (0.35, 0.30)


class Drawing:
    """A face's layer, ready to draw frames on."""

    def __init__(self, face, base, masks):
        """`base`: the skin's own colour (rgb) and what must always be covered (alpha), N × N × 4,
        rows bottom to top as Blender keeps them. `masks`: where drawing is allowed (red), and where
        the skin itself is (green)."""
        self.N = base.shape[0]
        self.PX = 1.0 / self.N
        self.yy, self.xx = np.mgrid[0:self.N, 0:self.N].astype(np.float32) / self.N + self.PX / 2
        self.skin = base[..., :3].astype(np.float32)
        self.cover = base[..., 3].astype(np.float32)
        self.allowed = masks[..., 0].astype(np.float32)
        # Where the skin itself is (green): what a feature's relief is fitted to.
        self.skin_mask = masks[..., 1].astype(np.float32)
        self.eyes = [tuple(e[k] for k in ("u", "v", "rx", "ry")) for e in face["eyes"]]
        self.brows = [None if b is None else (b["u"], b["v"], b["half"], b["thick"]) for b in face["brows"]]
        m = face["mouth"]
        self.mouth = (m["u"], m["v"], m["halfWidth"])
        inks = face["inks"]
        self.eye_ink = np.array(inks["eyes"], np.float32)
        self.brow_ink = np.array(inks["brows"], np.float32)
        self.line_ink = np.array(inks["mouth"], np.float32)

    # -- shapes, with soft edges a pixel wide -------------------------------
    def _window(self, cx, cy, rx, ry):
        m, N = 3 * self.PX, self.N
        c0, c1 = max(int((cx - rx - m) * N), 0), min(int((cx + rx + m) * N) + 1, N)
        r0, r1 = max(int((cy - ry - m) * N), 0), min(int((cy + ry + m) * N) + 1, N)
        return slice(r0, r1), slice(c0, c1)

    def _ellipse(self, x, y, cx, cy, rx, ry):
        d = np.sqrt(((x - cx) / max(rx, 1e-6)) ** 2 + ((y - cy) / max(ry, 1e-6)) ** 2)
        return np.clip(0.5 - (d - 1) * min(rx, ry) / self.PX, 0, 1)

    def _band(self, dist, half):
        return np.clip(0.5 - (np.abs(dist) - half) / self.PX, 0, 1)

    @staticmethod
    def _paint(img, alpha, sl, cov, colour):
        img[sl] = img[sl] * (1 - cov[..., None]) + colour * cov[..., None]
        alpha[sl] = np.maximum(alpha[sl], cov)

    # -- a frame ------------------------------------------------------------
    def draw(self, frame, gaze=(0.0, 0.0)):
        """The layer (N × N × 4) and the inside of the mouth (N × N) for one FaceFrame.
        `gaze`: degrees right and up added to the frame's own, where its target is."""
        xx, yy, PX = self.xx, self.yy, self.PX
        img = self.skin.copy()
        alpha = self.cover.copy()
        hole = np.zeros((self.N, self.N), np.float32)
        brows, lids, mouth = frame["brows"], frame["lids"], frame["mouth"]
        gx, gy = frame["gaze"]["x"] + gaze[0], frame["gaze"]["y"] + gaze[1]
        shut = min(1.0, lids["upper"])
        lower_lid = lids["lower"]
        for side, (u, v, rx, ry) in enumerate(self.eyes):
            sl = self._window(u, v + ry * 1.2, rx * 1.6, ry * 2.6)
            x, y = xx[sl], yy[sl]
            # Skin over the painted eye, then the bead where the eye looks, within its lids.
            self._paint(img, alpha, sl, self._ellipse(x, y, u, v, rx * 1.25, ry * 1.25), self.skin[sl])
            bx = u + np.clip(gx / 25, -1.2, 1.2) * rx * GAZE_REACH[0]
            by = v + np.clip(gy / 20, -1.2, 1.2) * ry * GAZE_REACH[1]
            bead = self._ellipse(x, y, bx, by, rx, ry)
            top = v + ry * 1.02 - max(shut, 0.0) * 2.04 * ry
            low = v - ry * 1.02 + lower_lid * ry * 0.9 + lower_lid * ry * 0.5 * ((x - u) / rx) ** 2
            seen = bead * np.clip(0.5 + (top - y) / PX, 0, 1) * np.clip(0.5 + (y - low) / PX, 0, 1)
            self._paint(img, alpha, sl, seen, self.eye_ink)
            shine = self._ellipse(x, y, bx + rx * 0.3, by + ry * 0.35, rx * 0.28, ry * 0.26) * seen * (1 - max(shut, 0.0))
            self._paint(img, alpha, sl, shine, WHITE)
            if shut > 0.6:
                # A shut eye is a line, curved down a little, where the lid met the lower edge.
                line = self._band(y - (top - ry * 0.25 * (1 - ((x - u) / rx) ** 2)), PX * 2.2 + ry * 0.07) * (np.abs(x - u) <= rx * 1.05)
                self._paint(img, alpha, sl, line * min(1.0, (shut - 0.6) / 0.3), self.eye_ink)
            # The brow: an arc where the painted one was, raised and tilted by the feeling.
            inner = 1 if side == 0 else -1  # its inner end is towards the middle of the face
            if self.brows[side] is not None:
                bc, bv0, length, half = self.brows[side]
                bv = bv0 - ry * 0.25 + brows["raise"] * ry * 0.9
            else:
                bc, bv, length, half = u, v + ry * 2.1 + brows["raise"] * ry * 0.9, rx * 1.15, ry * 0.11 + PX
            sl2 = self._window(bc, bv, length * 1.2, ry * 1.6)
            x2, y2 = xx[sl2], yy[sl2]
            s = np.clip((x2 - bc) / length, -1, 1)
            curve = bv + ry * 0.25 * (1 - s ** 2) + brows["inner"] * ry * 0.6 * (s * inner)
            arc = self._band(y2 - curve, half) * np.clip(0.5 + (length - np.abs(x2 - bc)) / PX, 0, 1)
            self._paint(img, alpha, sl2, arc * self.allowed[sl2], self.brow_ink)
        # The mouth: closed, a line bent at the corners; open, a dark hole with teeth and tongue.
        mu, mv, mw = self.mouth
        W = mw * mouth["width"]
        H = mw * 0.95 * mouth["open"]
        sl = self._window(mu, mv, mw * 1.3, mw * 1.2)
        x, y = xx[sl], yy[sl]
        X = (x - mu) / W
        Yw = (y - mv) - frame["corners"] * 0.28 * W * np.clip(X, -1.3, 1.3) ** 2
        self._paint(img, alpha, sl, self._ellipse(x, y, mu, mv, mw * 1.15, mw * 0.55), self.skin[sl])
        if H < PX * 2.5:
            thick = PX * 1.8 + W * (0.045 + 0.04 * mouth["press"])
            ends = np.clip(0.5 + (1 - np.abs(X)) * W / PX, 0, 1)
            self._paint(img, alpha, sl, self._band(Yw, thick / 2) * ends, self.line_ink)
        else:
            rx = W * (1 - 0.35 * mouth["round"])
            Yc = Yw + H * 0.15  # the top lip flatter than the bottom
            rim = self._ellipse(x - mu, Yc, 0, 0, rx + PX * 2 + W * 0.04, H + PX * 2 + W * 0.04)
            inside = self._ellipse(x - mu, Yc, 0, 0, rx, H)
            self._paint(img, alpha, sl, rim, self.line_ink)
            self._paint(img, alpha, sl, inside, MOUTH_IN)
            if mouth["teeth"] > 0.01:
                th = H * 0.42 * mouth["teeth"]
                self._paint(img, alpha, sl, inside * np.clip(0.5 + (Yc - (H - th)) / PX, 0, 1), TEETH)
            if mouth["tongue"] > 0.01:
                self._paint(img, alpha, sl, inside * self._ellipse(x - mu, Yc, 0, -H * 0.75, rx * 0.62, H * 0.55 * mouth["tongue"]), TONGUE)
            hole[sl] = inside
        alpha *= self.allowed
        return np.dstack([img, alpha]).astype(np.float32), hole * self.allowed
