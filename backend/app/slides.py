"""Slide registry: discovers slides in S3 and caches their indexes."""
from __future__ import annotations

import io
import logging
import threading
from concurrent.futures import ThreadPoolExecutor

from . import storage, tiles
from .config import settings
from .dicom_wsi import SlideIndex, build_index, fingerprint

log = logging.getLogger("pathoviewer.slides")


class SlideRegistry:
    def __init__(self) -> None:
        self._index: dict[str, SlideIndex] = {}
        self._status: dict[str, dict] = {}
        self._locks: dict[str, threading.Lock] = {}
        self._glock = threading.Lock()
        self._images: dict[tuple[str, str], bytes] = {}
        self._pool = ThreadPoolExecutor(4, thread_name_prefix="indexer")
        self._scheduled: set[str] = set()

    # -------------------------------------------------------------- discovery
    def slide_ids(self) -> list[str]:
        return sorted(p[len(settings.slides_prefix):].rstrip("/") for p in storage.list_prefixes(settings.slides_prefix))

    def _objects(self, slide_id: str) -> list[dict]:
        return [o for o in storage.list_objects(f"{settings.slides_prefix}{slide_id}/")]

    def status(self, slide_id: str) -> dict:
        if slide_id in self._index:
            return {"state": "ready"}
        return self._status.get(slide_id, {"state": "pending"})

    # ---------------------------------------------------------------- indexes
    def _lock(self, slide_id: str) -> threading.Lock:
        with self._glock:
            return self._locks.setdefault(slide_id, threading.Lock())

    def get(self, slide_id: str) -> SlideIndex:
        idx = self._index.get(slide_id)
        if idx:
            return idx
        with self._lock(slide_id):
            idx = self._index.get(slide_id)
            if idx:
                return idx
            objects = self._objects(slide_id)
            if not objects:
                raise KeyError(slide_id)
            fp = fingerprint(objects)
            cache_file = settings.cache_dir / f"{slide_id}.{fp}.json"
            if cache_file.exists():
                idx = SlideIndex.from_json(cache_file.read_text())
            else:
                self._status[slide_id] = {"state": "indexing"}
                try:
                    idx = build_index(slide_id, objects)
                except Exception as exc:
                    self._status[slide_id] = {"state": "error", "error": str(exc)}
                    raise
                cache_file.write_text(idx.to_json())
            self._index[slide_id] = idx
            self._status[slide_id] = {"state": "ready"}
            return idx

    def warm(self, slide_id: str) -> None:
        """Index in the background and pre-load the low-resolution levels."""
        if slide_id in self._scheduled:
            return
        self._scheduled.add(slide_id)

        def job():
            try:
                idx = self.get(slide_id)
                self.image(slide_id, "thumbnail")
                for lv in idx.levels[-settings.prewarm_levels:]:
                    if lv.tiles_x * lv.tiles_y > 2000:
                        continue
                    for r in range(lv.tiles_y):
                        for c in range(lv.tiles_x):
                            tiles.get_tile(idx, lv.index, c, r)
            except Exception as exc:  # pragma: no cover - background
                log.warning("warm %s failed: %s", slide_id, exc)
        self._pool.submit(job)

    def warm_all(self) -> None:
        try:
            for sid in self.slide_ids():
                self.warm(sid)
        except Exception as exc:  # storage not ready yet
            log.warning("warm_all: %s", exc)

    def invalidate(self) -> None:
        self._index.clear()
        self._status.clear()
        self._scheduled.clear()
        self._images.clear()

    # ------------------------------------------------------- derived images
    def image(self, slide_id: str, kind: str) -> bytes | None:
        """JPEG bytes of thumbnail / label / overview (cached)."""
        key = (slide_id, kind)
        if key in self._images:
            return self._images[key]
        idx = self.get(slide_id)
        if kind == "thumbnail":
            img = tiles.thumbnail(idx, 1024)
        elif kind in idx.associated:
            img = tiles.associated_image(idx.associated[kind])
            if max(img.size) > 1024:
                img.thumbnail((1024, 1024))
        else:
            return None
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=88)
        self._images[key] = buf.getvalue()
        return self._images[key]


registry = SlideRegistry()
