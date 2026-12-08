"""AI extension point.

Every analyzer implements :class:`Analyzer` and is registered in ``REGISTRY``.
The frontend lists them via ``GET /api/ai/analyzers`` and runs one with
``POST /api/ai/analyzers/{id}/run`` on a slide (optionally restricted to an ROI).

An analyzer receives an :class:`AnalysisContext` (slide index plus helpers to
read pixels at any resolution) and returns an :class:`AnalysisResult`: free
text and/or GeoJSON features in level-0 pixel coordinates, which the viewer
adds as annotations.

Four kinds ship with the prototype:

* ``tissue-detect``   local classical CV (no GPU, no model weights)
* ``he-stats``        H&E colour deconvolution metrics for an ROI
* ``llm-internal``    the standard chat model: ROI image to an OpenAI-compatible endpoint (INTERNAL_LLM_URL)
* ``llm-describe``    sends the ROI image to Claude (listed only if ANTHROPIC_API_KEY is set)

and any number of **remote model endpoints** configured with ``MODEL_ENDPOINTS``
(see ``remote.py``), so a segmentation model served elsewhere plugs in without
touching viewer code.
"""
from __future__ import annotations

from .base import AnalysisContext, AnalysisResult, Analyzer
from .builtin import HEStats, TissueDetect
from ..config import settings
from .llm import InternalLLM, LLMDescribe
from .remote import load_remote_analyzers

REGISTRY: dict[str, Analyzer] = {}


def register(a: Analyzer) -> None:
    REGISTRY[a.id] = a


_optional = [LLMDescribe()] if settings.anthropic_api_key else []
for _a in (InternalLLM(), TissueDetect(), HEStats(), *_optional, *load_remote_analyzers()):
    register(_a)

__all__ = ["AnalysisContext", "AnalysisResult", "Analyzer", "REGISTRY", "register"]
