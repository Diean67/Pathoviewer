"""DICOM Whole Slide Imaging (Supplement 145) reader over S3.

Design goals
------------
* **Zero-copy tiles.** For JPEG-encoded slides (the vast majority) a tile request
  is a single S3 ranged GET of the frame's bytes, which are sent to the browser
  unchanged. No decode, no re-encode.
* **Index once.** Each instance header is parsed once with ranged reads, and the
  byte range of every frame is resolved (Basic Offset Table, Extended Offset
  Table, or a single streaming scan when neither exists). The result is cached
  as compact JSON, so re-opening a slide costs nothing.
* **Handles real-world variants**: TILED_FULL and TILED_SPARSE, concatenations
  (a level split over several SOP instances), multiple focal planes / optical
  paths (first is used), native (uncompressed) and JPEG 2000 frames (transcoded).
"""
from __future__ import annotations

import hashlib
import json
import logging
import struct
import time
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass, field
from typing import Any

import pydicom
from pydicom.dataset import Dataset

from . import storage
from .config import settings

log = logging.getLogger("pathoviewer.dicom")

INDEX_VERSION = 4

PIXEL_DATA_TAG = b"\xe0\x7f\x10\x00"
ITEM_TAG = (0xFFFE, 0xE000)
SEQ_DELIM_TAG = (0xFFFE, 0xE0DD)

JPEG_TS = {"1.2.840.10008.1.2.4.50", "1.2.840.10008.1.2.4.51"}
J2K_TS = {
    "1.2.840.10008.1.2.4.90", "1.2.840.10008.1.2.4.91",
    "1.2.840.10008.1.2.4.201", "1.2.840.10008.1.2.4.202", "1.2.840.10008.1.2.4.203",
}
NATIVE_TS = {"1.2.840.10008.1.2", "1.2.840.10008.1.2.1", "1.2.840.10008.1.2.2"}
WSI_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.77.1.6"


# --------------------------------------------------------------------------- model
@dataclass
class Level:
    index: int
    width: int
    height: int
    tile_width: int
    tile_height: int
    tiles_x: int
    tiles_y: int
    downsample: float
    spacing_mm: list[float]
    transfer_syntax: str
    photometric: str
    samples: int
    bits: int
    planar: int
    native: bool
    tiling: str
    keys: list[str]
    # flat row-major grid: [key_index, start, end] or None (sparse holes)
    tiles: list[list[int] | None] = field(repr=False)

    def frame(self, col: int, row: int) -> list[int] | None:
        if col < 0 or row < 0 or col >= self.tiles_x or row >= self.tiles_y:
            return None
        return self.tiles[row * self.tiles_x + col]


@dataclass
class AssociatedImage:
    kind: str  # label | overview | thumbnail
    key: str
    width: int
    height: int
    transfer_syntax: str
    photometric: str
    samples: int
    bits: int
    planar: int
    native: bool
    start: int
    end: int
    spacing_mm: list[float] | None = None


@dataclass
class SlideIndex:
    id: str
    version: int
    fingerprint: str
    width: int
    height: int
    spacing_mm: list[float] | None
    levels: list[Level]
    associated: dict[str, AssociatedImage]
    metadata: dict[str, Any]
    indexed_at: float = 0.0
    index_seconds: float = 0.0

    # ---------------------------------------------------------------- json io
    def to_json(self) -> str:
        return json.dumps(asdict(self), separators=(",", ":"))

    @classmethod
    def from_json(cls, raw: str) -> "SlideIndex":
        d = json.loads(raw)
        d["levels"] = [Level(**lv) for lv in d["levels"]]
        d["associated"] = {k: AssociatedImage(**v) for k, v in d["associated"].items()}
        return cls(**d)

    def summary(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "width": self.width,
            "height": self.height,
            "spacing_mm": self.spacing_mm,
            "mpp": round(self.spacing_mm[1] * 1000, 4) if self.spacing_mm else None,
            "objective_power": objective_power(self.spacing_mm),
            "levels": [
                {
                    "index": lv.index,
                    "width": lv.width,
                    "height": lv.height,
                    "tile_width": lv.tile_width,
                    "tile_height": lv.tile_height,
                    "tiles_x": lv.tiles_x,
                    "tiles_y": lv.tiles_y,
                    "downsample": lv.downsample,
                    "tiling": lv.tiling,
                    "transfer_syntax": ts_name(lv.transfer_syntax),
                    "passthrough": lv.transfer_syntax in JPEG_TS,
                    "tile_count": sum(1 for t in lv.tiles if t),
                }
                for lv in self.levels
            ],
            "associated": sorted(self.associated.keys()),
            "metadata": self.metadata,
            "index_seconds": round(self.index_seconds, 2),
        }


def ts_name(uid: str) -> str:
    try:
        return pydicom.uid.UID(uid).name
    except Exception:  # pragma: no cover
        return uid


def objective_power(spacing_mm: list[float] | None) -> float | None:
    """Approximate equivalent objective magnification (10x ~ 1.0 um/px)."""
    if not spacing_mm:
        return None
    mpp = spacing_mm[1] * 1000
    if mpp <= 0:
        return None
    return round(10.0 / mpp, 1)


# --------------------------------------------------------------- byte helpers
def parse_items(buf: bytes) -> bytes:
    """Concatenate the values of encapsulated items found in ``buf``."""
    out = []
    pos = 0
    n = len(buf)
    while pos + 8 <= n:
        group, elem, length = struct.unpack_from("<HHI", buf, pos)
        pos += 8
        if (group, elem) == SEQ_DELIM_TAG:
            break
        if (group, elem) != ITEM_TAG:
            break
        out.append(buf[pos: pos + length])
        pos += length
    return b"".join(out)


def _frame_starts_new_image(head: bytes) -> bool:
    # JPEG SOI, J2K codestream SOC+SIZ, JP2 signature box
    return head[:2] == b"\xff\xd8" or head[:4] == b"\xff\x4f\xff\x51" or head[4:8] == b"jP  "


def _scan_fragments(key: str, first_item_pos: int, n_frames: int) -> list[tuple[int, int]]:
    """Stream the pixel data once and record [start, end) of every frame.

    Used when an instance has neither Basic nor Extended Offset Table.
    Only item headers are inspected; fragment payloads are skipped.
    """
    frags: list[tuple[int, int, bytes]] = []  # (item_start, item_end, first bytes)
    next_item = first_item_pos
    stream_pos = first_item_pos
    buf = bytearray()
    buf_start = first_item_pos
    done = False

    def consume(final: bool) -> bool:
        nonlocal next_item
        while True:
            rel = next_item - buf_start
            need = 8 if final else 16
            if rel + need > len(buf):
                return False
            group, elem, length = struct.unpack_from("<HHI", buf, rel)
            if (group, elem) != ITEM_TAG:
                return True  # sequence delimiter (or garbage): stop
            frags.append((next_item, next_item + 8 + length, bytes(buf[rel + 8: rel + 16])))
            next_item += 8 + length

    for chunk in storage.stream(key, first_item_pos):
        cs = stream_pos
        stream_pos += len(chunk)
        if stream_pos <= next_item:
            continue  # chunk lies entirely inside a fragment payload
        if not buf:
            buf = bytearray(chunk[max(0, next_item - cs):])
            buf_start = max(cs, next_item)
        else:
            buf += chunk
        if consume(False):
            done = True
            break
        rel = next_item - buf_start
        if rel >= len(buf):
            buf = bytearray()
        else:
            del buf[:rel]
            buf_start = next_item
    if not done and buf:
        consume(True)

    if len(frags) == n_frames:
        return [(s, e) for s, e, _ in frags]
    # several fragments per frame: group by codestream start markers
    frames: list[list[int]] = []
    for s, e, head in frags:
        if not frames or _frame_starts_new_image(head):
            frames.append([s, e])
        else:
            frames[-1][1] = e
    return [(s, e) for s, e in frames][:n_frames]


def _frame_ranges(key: str, size: int, ds: Dataset, pixel_pos: int, header: bytes) -> tuple[list[tuple[int, int]], bool]:
    """Return byte ranges for each frame plus whether data is native (uncompressed)."""
    ts = str(ds.file_meta.TransferSyntaxUID)
    n_frames = int(ds.get("NumberOfFrames", 1) or 1)
    if ts in NATIVE_TS:
        frame_size = int(ds.Rows) * int(ds.Columns) * int(ds.SamplesPerPixel) * (int(ds.BitsAllocated) // 8)
        # explicit VR OB/OW header = 12 bytes
        data_start = pixel_pos + 12
        return [(data_start + i * frame_size, data_start + (i + 1) * frame_size) for i in range(n_frames)], True

    # encapsulated: tag(4) VR(2) reserved(2) undefined length(4) then BOT item
    bot_pos = pixel_pos + 12
    g, e, bot_len = struct.unpack_from("<HHI", header, 0)
    assert (g, e) == ITEM_TAG, "malformed encapsulated pixel data"
    first_frag = bot_pos + 8 + bot_len

    offsets: list[int] | None = None
    if "ExtendedOffsetTable" in ds and ds.ExtendedOffsetTable:
        raw = ds.ExtendedOffsetTable
        offsets = list(struct.unpack(f"<{len(raw) // 8}Q", raw))
    elif bot_len:
        raw = storage.read_range(key, bot_pos + 8, bot_pos + 8 + bot_len)
        offsets = list(struct.unpack(f"<{bot_len // 4}I", raw))
        # 32-bit BOT overflows for > 4 GB pixel data: detect non-monotonic offsets
        if any(b < a for a, b in zip(offsets, offsets[1:])):
            offsets = None
    if offsets and len(offsets) == n_frames:
        starts = [first_frag + o for o in offsets]
        ends = starts[1:] + [size]
        return list(zip(starts, ends)), False
    return _scan_fragments(key, first_frag, n_frames), False


def _spacing(ds: Dataset) -> list[float] | None:
    try:
        sp = ds.SharedFunctionalGroupsSequence[0].PixelMeasuresSequence[0].PixelSpacing
        return [float(sp[0]), float(sp[1])]
    except Exception:
        pass
    if "ImagedVolumeWidth" in ds and "TotalPixelMatrixColumns" in ds:
        try:
            w = float(ds.ImagedVolumeWidth) / int(ds.TotalPixelMatrixColumns)
            h = float(ds.ImagedVolumeHeight) / int(ds.TotalPixelMatrixRows)
            return [h, w]
        except Exception:
            return None
    return None


def _image_kind(ds: Dataset) -> str:
    it = [str(v).upper() for v in ds.get("ImageType", [])]
    flavor = it[2] if len(it) > 2 else "VOLUME"
    return {"LABEL": "label", "OVERVIEW": "overview", "THUMBNAIL": "thumbnail", "VOLUME": "volume"}.get(flavor, "other")


def _read_header(key: str, size: int) -> tuple[Dataset, int, bytes]:
    f = storage.S3File(key, size)
    ds = pydicom.dcmread(f, stop_before_pixels=True, force=True)
    pos = f.tell()
    probe = storage.read_range(key, pos, min(size, pos + 64))
    if probe[:4] != PIXEL_DATA_TAG:
        idx = probe.find(PIXEL_DATA_TAG)
        if idx < 0:
            raise ValueError(f"PixelData not found in {key}")
        pos += idx
        probe = storage.read_range(key, pos, min(size, pos + 64))
    return ds, pos, probe[12:]


# ------------------------------------------------------------------ indexing
def fingerprint(objects: list[dict]) -> str:
    h = hashlib.sha1()
    for o in sorted(objects, key=lambda o: o["Key"]):
        h.update(f'{o["Key"]}|{o["Size"]}|{o.get("ETag", "")}'.encode())
    h.update(str(INDEX_VERSION).encode())
    return h.hexdigest()[:16]


def build_index(slide_id: str, objects: list[dict]) -> SlideIndex:
    t0 = time.time()
    instances = []
    for obj in objects:
        key, size = obj["Key"], obj["Size"]
        if size < 256 or key.rsplit("/", 1)[-1].upper() == "DICOMDIR":
            continue
        try:
            ds, pixel_pos, after_pixel_tag = _read_header(key, size)
        except Exception as exc:  # not a DICOM image, skip
            log.info("skip %s: %s", key, exc)
            continue
        if str(ds.get("SOPClassUID", "")) != WSI_SOP_CLASS:
            continue
        instances.append((key, size, ds, pixel_pos, after_pixel_tag))
    if not instances:
        raise ValueError(f"No DICOM WSI instances found for slide '{slide_id}'")

    # Pick the pyramid: the series holding the largest VOLUME image.
    def area(item):
        ds = item[2]
        return int(ds.get("TotalPixelMatrixColumns", ds.Columns)) * int(ds.get("TotalPixelMatrixRows", ds.Rows))

    volumes = [i for i in instances if _image_kind(i[2]) == "volume"]
    if not volumes:
        raise ValueError("No VOLUME images in slide")
    main_series = str(max(volumes, key=area)[2].SeriesInstanceUID)

    groups: dict[tuple[int, int], list] = defaultdict(list)
    associated: dict[str, AssociatedImage] = {}
    for item in instances:
        key, size, ds, pixel_pos, after = item
        kind = _image_kind(ds)
        if kind == "volume":
            if str(ds.SeriesInstanceUID) != main_series:
                continue
            groups[(int(ds.TotalPixelMatrixColumns), int(ds.TotalPixelMatrixRows))].append(item)
        elif kind != "other" and kind not in associated:
            ranges, native = _frame_ranges(key, size, ds, pixel_pos, after)
            associated[kind] = AssociatedImage(
                kind=kind, key=key,
                width=int(ds.get("TotalPixelMatrixColumns", ds.Columns)),
                height=int(ds.get("TotalPixelMatrixRows", ds.Rows)),
                transfer_syntax=str(ds.file_meta.TransferSyntaxUID),
                photometric=str(ds.PhotometricInterpretation),
                samples=int(ds.SamplesPerPixel), bits=int(ds.BitsAllocated),
                planar=int(ds.get("PlanarConfiguration", 0) or 0), native=native,
                start=ranges[0][0], end=ranges[0][1], spacing_mm=_spacing(ds),
            )
            # a multi-tile associated image: only keep it if single frame
            if int(ds.get("NumberOfFrames", 1) or 1) > 1:
                associated.pop(kind)

    sizes = sorted(groups.keys(), key=lambda s: -s[0] * s[1])
    base_w, base_h = sizes[0]
    levels: list[Level] = []
    for li, (w, h) in enumerate(sizes):
        items = groups[(w, h)]
        ref = items[0][2]
        tw, th = int(ref.Columns), int(ref.Rows)
        tx, ty = -(-w // tw), -(-h // th)
        grid: list[list[int] | None] = [None] * (tx * ty)
        keys: list[str] = []
        native_any = False
        for key, size, ds, pixel_pos, after in items:
            ranges, native = _frame_ranges(key, size, ds, pixel_pos, after)
            native_any = native_any or native
            ki = len(keys)
            keys.append(key)
            _place_frames(ds, ranges, ki, grid, tx, ty, tw, th)
        levels.append(Level(
            index=li, width=w, height=h, tile_width=tw, tile_height=th, tiles_x=tx, tiles_y=ty,
            downsample=base_w / w, spacing_mm=_spacing(ref) or [],
            transfer_syntax=str(ref.file_meta.TransferSyntaxUID),
            photometric=str(ref.PhotometricInterpretation),
            samples=int(ref.SamplesPerPixel), bits=int(ref.BitsAllocated),
            planar=int(ref.get("PlanarConfiguration", 0) or 0), native=native_any,
            tiling=str(ref.get("DimensionOrganizationType", "TILED_FULL")),
            keys=keys, tiles=grid,
        ))

    ref = groups[sizes[0]][0][2]
    idx = SlideIndex(
        id=slide_id, version=INDEX_VERSION, fingerprint=fingerprint(objects),
        width=base_w, height=base_h, spacing_mm=levels[0].spacing_mm or None,
        levels=levels, associated=associated, metadata=_metadata(ref),
        indexed_at=time.time(), index_seconds=time.time() - t0,
    )
    log.info("indexed %s: %d levels, %.1fs", slide_id, len(levels), idx.index_seconds)
    return idx


def _place_frames(ds: Dataset, ranges, ki: int, grid, tx: int, ty: int, tw: int, th: int) -> None:
    n = len(ranges)
    pffg = ds.get("PerFrameFunctionalGroupsSequence")
    tiling = str(ds.get("DimensionOrganizationType", "TILED_FULL"))
    if tiling == "TILED_FULL" or not pffg:
        offset = int(ds.get("ConcatenationFrameOffsetNumber", 0) or 0)
        plane = tx * ty
        for i, (s, e) in enumerate(ranges):
            g = offset + i
            if g >= plane:  # other focal planes / optical paths
                break
            grid[g] = [ki, s, e]
        return

    # TILED_SPARSE: explicit per-frame positions
    zs, ops = [], []
    for item in pffg:
        z = 0.0
        try:
            z = float(item.PlanePositionSlideSequence[0].get("ZOffsetInSlideCoordinateSystem", 0) or 0)
        except Exception:
            pass
        zs.append(round(z, 4))
        op = ""
        try:
            op = str(item.OpticalPathIdentificationSequence[0].OpticalPathIdentifier)
        except Exception:
            pass
        ops.append(op)
    z_pick = Counter(zs).most_common(1)[0][0] if zs else 0.0
    op_pick = ops[0] if ops else ""
    for i, item in enumerate(pffg[:n]):
        if zs[i] != z_pick or ops[i] != op_pick:
            continue
        try:
            pos = item.PlanePositionSlideSequence[0]
            c = (int(pos.ColumnPositionInTotalImagePixelMatrix) - 1) // tw
            r = (int(pos.RowPositionInTotalImagePixelMatrix) - 1) // th
        except Exception:
            continue
        if 0 <= c < tx and 0 <= r < ty:
            s, e = ranges[i]
            grid[r * tx + c] = [ki, s, e]


def _metadata(ds: Dataset) -> dict[str, Any]:
    def g(name):
        v = ds.get(name)
        if v in (None, ""):
            return None
        if isinstance(v, (list, tuple)) or type(v).__name__ == "MultiValue":
            return ", ".join(str(x) for x in v if str(x)) or None
        return str(v)

    md = {
        "manufacturer": g("Manufacturer"),
        "model": g("ManufacturerModelName"),
        "software": g("SoftwareVersions"),
        "study_date": g("StudyDate"),
        "study_description": g("StudyDescription"),
        "series_description": g("SeriesDescription"),
        "container_id": g("ContainerIdentifier"),
        "patient_id": g("PatientID"),
        "study_uid": g("StudyInstanceUID"),
        "series_uid": g("SeriesInstanceUID"),
        "frame_of_reference_uid": g("FrameOfReferenceUID"),
    }
    try:
        spec = ds.SpecimenDescriptionSequence[0]
        md["specimen"] = str(spec.get("SpecimenShortDescription") or spec.get("SpecimenIdentifier") or "") or None
    except Exception:
        md["specimen"] = None
    try:
        md["focus_method"] = g("FocusMethod")
        md["optical_paths"] = int(ds.get("NumberOfOpticalPaths", 1) or 1)
        md["focal_planes"] = int(ds.get("TotalPixelMatrixFocalPlanes", 1) or 1)
    except Exception:
        pass
    return {k: v for k, v in md.items() if v is not None}
