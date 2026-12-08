"""Annotation persistence: one GeoJSON FeatureCollection per slide, stored in S3.

Coordinates are level-0 pixel coordinates with y pointing down, which is the
convention QuPath uses, so exported files import directly into QuPath.
"""
from __future__ import annotations

import json
import time
from typing import Any

from . import storage
from .config import settings


def _key(slide_id: str) -> str:
    return f"{settings.annotations_prefix}{slide_id}.geojson"


def load(slide_id: str) -> dict[str, Any]:
    raw = storage.get_bytes(_key(slide_id))
    if not raw:
        return {"type": "FeatureCollection", "features": [], "properties": {"slide": slide_id}}
    return json.loads(raw)


def save(slide_id: str, fc: dict[str, Any]) -> dict[str, Any]:
    if fc.get("type") != "FeatureCollection" or not isinstance(fc.get("features"), list):
        raise ValueError("expected a GeoJSON FeatureCollection")
    for f in fc["features"]:
        if f.get("type") != "Feature" or "geometry" not in f:
            raise ValueError("every item must be a GeoJSON Feature with geometry")
    fc.setdefault("properties", {})
    fc["properties"].update({"slide": slide_id, "saved_at": time.time()})
    storage.put_bytes(_key(slide_id), json.dumps(fc).encode(), "application/geo+json")
    return fc
