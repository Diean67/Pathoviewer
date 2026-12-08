"""Tile delivery: zero-copy JPEG passthrough, transcoding fallback, LRU cache."""
from __future__ import annotations

import io
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass

import numpy as np
from PIL import Image

from . import storage
from .config import settings
from .dicom_wsi import J2K_TS, JPEG_TS, AssociatedImage, Level, SlideIndex, parse_items

Image.MAX_IMAGE_PIXELS = None


# ------------------------------------------------------------------ LRU cache
class ByteLRU:
    def __init__(self, max_bytes: int):
        self.max_bytes = max_bytes
        self._d: OrderedDict[tuple, tuple[bytes, str]] = OrderedDict()
        self._size = 0
        self._lock = threading.Lock()
        self.hits = 0
        self.misses = 0

    def get(self, key):
        with self._lock:
            v = self._d.get(key)
            if v is None:
                self.misses += 1
                return None
            self._d.move_to_end(key)
            self.hits += 1
            return v

    def put(self, key, value: tuple[bytes, str]) -> None:
        with self._lock:
            if key in self._d:
                return
            self._d[key] = value
            self._size += len(value[0])
            while self._size > self.max_bytes and self._d:
                _, (b, _) = self._d.popitem(last=False)
                self._size -= len(b)

    def stats(self) -> dict:
        with self._lock:
            total = self.hits + self.misses
            return {
                "entries": len(self._d),
                "bytes": self._size,
                "max_bytes": self.max_bytes,
                "hits": self.hits,
                "misses": self.misses,
                "hit_ratio": round(self.hits / total, 3) if total else None,
            }


cache = ByteLRU(settings.tile_cache_mb << 20)


@dataclass
class TileTiming:
    s3_ms: float = 0.0
    decode_ms: float = 0.0
    source: str = "s3"


# --------------------------------------------------------------- decoding
def _fix_rgb_jpeg(data: bytes) -> bytes:
    """DICOM 'RGB' JPEGs without an Adobe APP14 marker are mis-rendered by
    browsers (they assume YCbCr). Insert APP14 with transform=0."""
    if b"Adobe" in data[:2048]:
        return data
    # component ids 'R','G','B' are already understood by libjpeg/browsers
    sof = data.find(b"\xff\xc0")
    if sof < 0:
        sof = data.find(b"\xff\xc1")
    if sof > 0 and data[sof + 10: sof + 11] == b"R":
        return data
    app14 = b"\xff\xee\x00\x0eAdobe\x00\x64\x00\x00\x00\x00\x00"
    return data[:2] + app14 + data[2:]


def _j2k_subsampled(data: bytes) -> bool:
    i = data.find(b"\xff\x51", 0, 64)
    if i < 0:
        return False
    try:
        csiz = int.from_bytes(data[i + 38: i + 40], "big")
        comps = [data[i + 40 + 3 * k: i + 43 + 3 * k] for k in range(csiz)]
        return any(c[1] > 1 or c[2] > 1 for c in comps)
    except Exception:
        return False


def _native_to_image(raw: bytes, w: int, h: int, samples: int, bits: int, planar: int, photometric: str) -> Image.Image:
    dtype = np.uint8 if bits <= 8 else np.uint16
    arr = np.frombuffer(raw, dtype=dtype)
    if samples == 1:
        arr = arr[: w * h].reshape(h, w)
        if dtype != np.uint8:
            arr = (arr / max(1, arr.max()) * 255).astype(np.uint8)
        if photometric == "MONOCHROME1":
            arr = 255 - arr
        return Image.fromarray(arr, "L").convert("RGB")
    if planar:
        arr = arr[: w * h * 3].reshape(3, h, w).transpose(1, 2, 0)
    else:
        arr = arr[: w * h * 3].reshape(h, w, 3)
    if dtype != np.uint8:
        arr = (arr >> (bits - 8)).astype(np.uint8)
    img = Image.fromarray(np.ascontiguousarray(arr), "RGB")
    if photometric.startswith("YBR_FULL"):
        img = Image.frombytes("YCbCr", img.size, img.tobytes()).convert("RGB")
    return img


def decode(raw_frame: bytes, ts: str, photometric: str, w: int, h: int, samples: int,
           bits: int, planar: int, native: bool) -> Image.Image:
    if native:
        return _native_to_image(raw_frame, w, h, samples, bits, planar, photometric)
    data = parse_items(raw_frame)
    if ts in JPEG_TS and photometric == "RGB":
        data = _fix_rgb_jpeg(data)
    img = Image.open(io.BytesIO(data))
    img.load()
    if ts in J2K_TS and photometric in ("YBR_FULL", "YBR_FULL_422") and img.mode == "RGB" \
            and not _j2k_subsampled(data):
        # J2K without multi-component transform keeps YCbCr samples. (OpenJPEG
        # already converts sYCC itself when chroma is subsampled.)
        img = Image.frombytes("YCbCr", img.size, img.tobytes()).convert("RGB")
    if img.mode != "RGB":
        img = img.convert("RGB")
    return img


def encode_jpeg(img: Image.Image, quality: int | None = None) -> bytes:
    out = io.BytesIO()
    img.save(out, "JPEG", quality=quality or settings.jpeg_quality, optimize=False, subsampling="4:2:0")
    return out.getvalue()


_blank: dict[tuple[int, int], bytes] = {}


def blank_tile(w: int, h: int) -> bytes:
    if (w, h) not in _blank:
        _blank[(w, h)] = encode_jpeg(Image.new("RGB", (w, h), (243, 243, 246)), 70)
    return _blank[(w, h)]


# ------------------------------------------------------------------ tiles
def get_tile(idx: SlideIndex, level_i: int, col: int, row: int) -> tuple[bytes, str, TileTiming]:
    timing = TileTiming()
    ck = (idx.id, idx.fingerprint, level_i, col, row)
    hit = cache.get(ck)
    if hit:
        timing.source = "memory"
        return hit[0], hit[1], timing
    lv: Level = idx.levels[level_i]
    ref = lv.frame(col, row)
    if ref is None:
        timing.source = "blank"
        return blank_tile(lv.tile_width, lv.tile_height), "image/jpeg", timing
    ki, start, end = ref
    t = time.perf_counter()
    raw = storage.read_range(lv.keys[ki], start, end)
    timing.s3_ms = (time.perf_counter() - t) * 1000
    if lv.transfer_syntax in JPEG_TS and not lv.native:
        data = parse_items(raw)
        if lv.photometric == "RGB":
            data = _fix_rgb_jpeg(data)
        out = (data, "image/jpeg")
        timing.source = "s3-passthrough"
    else:
        t = time.perf_counter()
        img = decode(raw, lv.transfer_syntax, lv.photometric, lv.tile_width, lv.tile_height,
                     lv.samples, lv.bits, lv.planar, lv.native)
        out = (encode_jpeg(img), "image/jpeg")
        timing.decode_ms = (time.perf_counter() - t) * 1000
        timing.source = "s3-transcoded"
    cache.put(ck, out)
    return out[0], out[1], timing


def tile_image(idx: SlideIndex, level_i: int, col: int, row: int) -> Image.Image | None:
    lv = idx.levels[level_i]
    if lv.frame(col, row) is None:
        return None
    data, _, _ = get_tile(idx, level_i, col, row)
    img = Image.open(io.BytesIO(data))
    img.load()
    return img.convert("RGB")


def read_region(idx: SlideIndex, level_i: int, x: int, y: int, w: int, h: int,
                background=(243, 243, 246)) -> Image.Image:
    """Read a region in *level* pixel coordinates."""
    lv = idx.levels[level_i]
    out = Image.new("RGB", (w, h), background)
    c0, c1 = max(0, x // lv.tile_width), min(lv.tiles_x - 1, (x + w - 1) // lv.tile_width)
    r0, r1 = max(0, y // lv.tile_height), min(lv.tiles_y - 1, (y + h - 1) // lv.tile_height)
    from concurrent.futures import ThreadPoolExecutor

    coords = [(c, r) for r in range(r0, r1 + 1) for c in range(c0, c1 + 1)]
    with ThreadPoolExecutor(16) as pool:
        imgs = list(pool.map(lambda cr: tile_image(idx, level_i, cr[0], cr[1]), coords))
    for (c, r), img in zip(coords, imgs):
        if img is not None:
            out.paste(img, (c * lv.tile_width - x, r * lv.tile_height - y))
    return out


def best_level_for_downsample(idx: SlideIndex, downsample: float) -> int:
    best = 0
    for lv in idx.levels:
        if lv.downsample <= downsample * 1.01:
            best = lv.index
    return best


def read_region_level0(idx: SlideIndex, x: int, y: int, w: int, h: int, max_size: int = 2048) -> tuple[Image.Image, float]:
    """Read a level-0 region, scaled so its long side is <= max_size.

    Returns (image, effective downsample relative to level 0)."""
    target_ds = max(1.0, max(w, h) / max_size)
    li = best_level_for_downsample(idx, target_ds)
    lv = idx.levels[li]
    sx = lv.width / idx.width
    sy = lv.height / idx.height
    img = read_region(idx, li, int(x * sx), int(y * sy), max(1, int(w * sx)), max(1, int(h * sy)))
    if max(img.size) > max_size:
        img.thumbnail((max_size, max_size), Image.LANCZOS)
    return img, w / img.size[0]


def associated_image(img: AssociatedImage) -> Image.Image:
    raw = storage.read_range(img.key, img.start, img.end)
    return decode(raw, img.transfer_syntax, img.photometric, img.width, img.height,
                  img.samples, img.bits, img.planar, img.native)


def thumbnail(idx: SlideIndex, max_size: int = 1024) -> Image.Image:
    """Render a thumbnail from the smallest pyramid level that is >= max_size."""
    li = len(idx.levels) - 1
    for lv in reversed(idx.levels):
        if max(lv.width, lv.height) >= max_size:
            li = lv.index
            break
    lv = idx.levels[li]
    if lv.tiles_x * lv.tiles_y > 400:  # too big; fall back to smallest
        li = len(idx.levels) - 1
        lv = idx.levels[li]
    img = read_region(idx, li, 0, 0, lv.width, lv.height)
    img.thumbnail((max_size, max_size), Image.LANCZOS)
    return img
