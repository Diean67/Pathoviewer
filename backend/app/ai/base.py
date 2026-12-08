from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

from PIL import Image

from ..dicom_wsi import SlideIndex
from .. import tiles


@dataclass
class AnalysisContext:
    slide: SlideIndex
    # ROI in level-0 pixels [x, y, w, h]; None = whole slide
    roi: list[int] | None = None
    params: dict[str, Any] = field(default_factory=dict)

    @property
    def bounds(self) -> list[int]:
        return self.roi or [0, 0, self.slide.width, self.slide.height]

    def read(self, max_size: int = 2048) -> tuple[Image.Image, float]:
        """ROI pixels scaled to fit ``max_size``. Returns (image, level-0 px per image px)."""
        x, y, w, h = self.bounds
        return tiles.read_region_level0(self.slide, x, y, w, h, max_size)

    @property
    def mpp(self) -> float | None:
        sp = self.slide.spacing_mm
        return sp[1] * 1000 if sp else None


@dataclass
class AnalysisResult:
    text: str | None = None
    features: list[dict[str, Any]] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)
    # Opaque data the browser sends back with its next request (chat notes); the server keeps nothing
    state: dict[str, Any] = field(default_factory=dict)


class Analyzer:
    id: str = ""
    name: str = ""
    description: str = ""
    needs_roi: bool = False
    accepts_prompt: bool = False

    def available(self) -> tuple[bool, str | None]:
        return True, None

    def run(self, ctx: AnalysisContext) -> AnalysisResult:  # pragma: no cover - interface
        raise NotImplementedError

    def describe(self) -> dict[str, Any]:
        ok, why = self.available()
        return {
            "id": self.id,
            "name": self.name,
            "description": self.description,
            "needs_roi": self.needs_roi,
            "accepts_prompt": self.accepts_prompt,
            "available": ok,
            "unavailable_reason": why,
        }


def polygon_feature(coords: list[list[float]], label: str, cls: str, color: str, source: str,
                    extra: dict[str, Any] | None = None) -> dict[str, Any]:
    ring = coords if coords[0] == coords[-1] else coords + [coords[0]]
    return {
        "type": "Feature",
        "geometry": {"type": "Polygon", "coordinates": [ring]},
        "properties": {
            "objectType": "annotation",
            "kind": "polygon",
            "name": label,
            "classification": {"name": cls, "color": color},
            "source": source,
            **(extra or {}),
        },
    }
