"""PathoViewer API."""
from __future__ import annotations

import logging
import re
import tempfile
import time

from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from fastapi.concurrency import run_in_threadpool

from . import annotations, storage, tiles
from .ai import REGISTRY, AnalysisContext
from .config import settings
from .slides import registry

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("pathoviewer")

app = FastAPI(title="PathoViewer API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_methods=["*"], allow_headers=["*"],
                   expose_headers=["Server-Timing", "X-Tile-Source"])
app.add_middleware(GZipMiddleware, minimum_size=2048)

IMMUTABLE = "public, max-age=31536000, immutable"


@app.on_event("startup")
def startup() -> None:
    try:
        storage.ensure_bucket()
    except Exception as exc:  # storage may still be booting
        log.warning("bucket check failed: %s", exc)
    registry.warm_all()


def _slide(slide_id: str):
    try:
        return registry.get(slide_id)
    except KeyError:
        raise HTTPException(404, f"slide '{slide_id}' not found")
    except ValueError as exc:
        raise HTTPException(422, str(exc))


# ------------------------------------------------------------------ health
@app.get("/api/health")
def health():
    return {"ok": True, "bucket": settings.s3_bucket, "endpoint": settings.s3_endpoint, "cache": tiles.cache.stats()}


# ------------------------------------------------------------------ slides
@app.get("/api/slides")
def list_slides():
    out = []
    for sid in registry.slide_ids():
        item = {"id": sid, "status": registry.status(sid)}
        if item["status"]["state"] == "pending":
            registry.warm(sid)  # slide appeared after startup (e.g. seeding)
        idx = registry._index.get(sid)
        if idx:
            s = idx.summary()
            item.update({k: s[k] for k in ("width", "height", "mpp", "objective_power", "associated")})
            item["metadata"] = s["metadata"]
            item["level_count"] = len(s["levels"])
        out.append(item)
    return out


@app.post("/api/slides/rescan")
def rescan():
    registry.invalidate()
    registry.warm_all()
    return {"ok": True}


@app.get("/api/slides/{slide_id}")
def slide_info(slide_id: str):
    return _slide(slide_id).summary()


SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$")


@app.put("/api/slides/{slide_id}/files/{filename}")
async def upload_slide_file(slide_id: str, filename: str, request: Request):
    """Import: one DICOM file per request, streamed into slides/<slide_id>/ in S3.

    shortcut: goes through the backend; for big multi-GB slides switch to
    presigned multipart uploads straight from the browser to S3.
    """
    if not SAFE_NAME.match(slide_id) or not SAFE_NAME.match(filename):
        raise HTTPException(422, "names may only use letters, digits, '.', '_' and '-'")
    with tempfile.SpooledTemporaryFile(max_size=64 << 20) as f:
        async for chunk in request.stream():
            f.write(chunk)
        f.seek(128)
        if f.read(4) != b"DICM":  # DICOM part 10 magic after the 128-byte preamble
            raise HTTPException(415, f"{filename} is not a DICOM file")
        f.seek(0)
        key = f"{settings.slides_prefix}{slide_id}/{filename}"
        await run_in_threadpool(storage.client().upload_fileobj, f, settings.s3_bucket, key)
    return {"ok": True, "key": key}


@app.get("/api/slides/{slide_id}/images/{kind}")
def slide_image(slide_id: str, kind: str):
    if kind not in ("thumbnail", "label", "overview"):
        raise HTTPException(404)
    _slide(slide_id)
    data = registry.image(slide_id, kind)
    if data is None:
        raise HTTPException(404, f"no {kind} image")
    return Response(data, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=3600"})


@app.get("/api/slides/{slide_id}/tiles/{level}/{col}/{row}")
def tile(slide_id: str, level: int, col: int, row: int):
    idx = _slide(slide_id)
    if level < 0 or level >= len(idx.levels):
        raise HTTPException(404)
    t0 = time.perf_counter()
    data, media, timing = tiles.get_tile(idx, level, col, row)
    total = (time.perf_counter() - t0) * 1000
    return Response(data, media_type=media, headers={
        "Cache-Control": IMMUTABLE,
        "ETag": f'"{idx.fingerprint}-{level}-{col}-{row}"',
        "X-Tile-Source": timing.source,
        "Server-Timing": f"s3;dur={timing.s3_ms:.1f}, decode;dur={timing.decode_ms:.1f}, total;dur={total:.1f}",
    })


@app.get("/api/cache")
def cache_stats():
    return tiles.cache.stats()


# -------------------------------------------------------------- annotations
@app.get("/api/slides/{slide_id}/annotations")
def get_annotations(slide_id: str):
    return annotations.load(slide_id)


@app.put("/api/slides/{slide_id}/annotations")
def put_annotations(slide_id: str, fc: dict = Body(...)):
    _slide(slide_id)
    try:
        saved = annotations.save(slide_id, fc)
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    return {"ok": True, "count": len(saved["features"]), "saved_at": saved["properties"]["saved_at"]}


# ----------------------------------------------------------------------- AI
@app.get("/api/ai/analyzers")
def list_analyzers():
    return [a.describe() for a in REGISTRY.values()]


@app.post("/api/ai/analyzers/{analyzer_id}/run")
async def run_analyzer(analyzer_id: str, payload: dict = Body(default={})):
    a = REGISTRY.get(analyzer_id)
    if not a:
        raise HTTPException(404, "unknown analyzer")
    ok, why = a.available()
    if not ok:
        raise HTTPException(409, why)
    slide_id = payload.get("slide_id")
    if not slide_id:
        raise HTTPException(422, "slide_id required")
    idx = _slide(slide_id)
    roi = payload.get("roi")
    if a.needs_roi and not roi:
        raise HTTPException(422, "this analyzer needs a region: select an annotation first")
    if roi:
        x, y, w, h = [int(v) for v in roi]
        x, y = max(0, x), max(0, y)
        roi = [x, y, max(1, min(w, idx.width - x)), max(1, min(h, idx.height - y))]
    ctx = AnalysisContext(slide=idx, roi=roi, params=payload.get("params") or {})
    t0 = time.perf_counter()
    try:
        result = await run_in_threadpool(a.run, ctx)
    except Exception as exc:
        log.exception("analyzer %s failed", analyzer_id)
        raise HTTPException(500, f"{analyzer_id} failed: {exc}")
    return {
        "analyzer": analyzer_id,
        "text": result.text,
        "features": result.features,
        "metrics": result.metrics,
        "state": result.state,
        "seconds": round(time.perf_counter() - t0, 2),
    }


@app.exception_handler(Exception)
async def unhandled(_: Request, exc: Exception):  # pragma: no cover
    log.exception("unhandled error")
    return JSONResponse({"detail": str(exc)}, status_code=500)
