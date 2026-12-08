"""Remote model endpoints: plug any HTTP-served model into the viewer.

Configure with the MODEL_ENDPOINTS env var (JSON list)::

    [{"id": "nuclei", "name": "Nuclei segmentation",
      "url": "http://nuclei-model:8080/predict", "needs_roi": true}]

Request (multipart/form-data):
    image      JPEG of the ROI
    meta       JSON {"slide_id", "roi": [x, y, w, h], "scale", "mpp", "params"}

Expected response JSON (all optional):
    {"text": "...", "metrics": {...},
     "features": [GeoJSON Feature in *image* pixel coords, ...]}

Feature coordinates are mapped back to slide level-0 pixels here, so a model
never needs to know about pyramids or tiling.
"""
from __future__ import annotations

import io
import json
import logging

import httpx

from ..config import settings
from .base import AnalysisContext, AnalysisResult, Analyzer

log = logging.getLogger("pathoviewer.ai")


def _map_coords(obj, fn):
    if isinstance(obj, list) and obj and isinstance(obj[0], (int, float)):
        return fn(obj)
    if isinstance(obj, list):
        return [_map_coords(o, fn) for o in obj]
    return obj


class RemoteAnalyzer(Analyzer):
    def __init__(self, cfg: dict):
        self.id = cfg["id"]
        self.name = cfg.get("name", self.id)
        self.description = cfg.get("description", f"Remote model at {cfg['url']}")
        self.url = cfg["url"]
        self.needs_roi = bool(cfg.get("needs_roi", True))
        self.max_size = int(cfg.get("max_size", 2048))
        self.timeout = float(cfg.get("timeout", 120))

    def run(self, ctx: AnalysisContext) -> AnalysisResult:
        img, scale = ctx.read(self.max_size)
        buf = io.BytesIO()
        img.save(buf, "JPEG", quality=92)
        x0, y0, _, _ = ctx.bounds
        meta = {"slide_id": ctx.slide.id, "roi": ctx.bounds, "scale": scale, "mpp": ctx.mpp, "params": ctx.params}
        r = httpx.post(self.url, files={"image": ("roi.jpg", buf.getvalue(), "image/jpeg")},
                       data={"meta": json.dumps(meta)}, timeout=self.timeout)
        if r.is_error:  # show the model's own reason, e.g. "Region too large"
            try:
                detail = r.json().get("detail")
            except ValueError:
                detail = None
            raise RuntimeError(detail or f"HTTP {r.status_code}")
        body = r.json()
        feats = []
        for f in body.get("features", []):
            geom = f.get("geometry") or {}
            geom["coordinates"] = _map_coords(geom.get("coordinates", []),
                                              lambda p: [x0 + p[0] * scale, y0 + p[1] * scale])
            props = f.setdefault("properties", {})
            props.setdefault("source", self.id)
            feats.append(f)
        return AnalysisResult(text=body.get("text"), features=feats, metrics=body.get("metrics", {}))


def load_remote_analyzers() -> list[Analyzer]:
    try:
        cfgs = json.loads(settings.model_endpoints or "[]")
    except json.JSONDecodeError:
        log.warning("MODEL_ENDPOINTS is not valid JSON; ignoring")
        return []
    return [RemoteAnalyzer(c) for c in cfgs if c.get("id") and c.get("url")]
