"""Runtime configuration, read once from environment variables."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _env(name: str, default: str) -> str:
    return os.environ.get(name, default)


@dataclass(frozen=True)
class Settings:
    # S3-compatible storage (RustFS / MinIO / SeaweedFS / AWS S3 ...)
    s3_endpoint: str = _env("S3_ENDPOINT", "http://localhost:9000")
    s3_public_endpoint: str = _env("S3_PUBLIC_ENDPOINT", "")
    s3_access_key: str = _env("S3_ACCESS_KEY", "pathoadmin")
    s3_secret_key: str = _env("S3_SECRET_KEY", "pathoadmin123")
    s3_region: str = _env("S3_REGION", "us-east-1")
    s3_bucket: str = _env("S3_BUCKET", "pathology")
    slides_prefix: str = _env("SLIDES_PREFIX", "slides/")
    annotations_prefix: str = _env("ANNOTATIONS_PREFIX", "annotations/")

    # Caching
    cache_dir: Path = Path(_env("CACHE_DIR", "/tmp/pathoviewer-cache"))
    tile_cache_mb: int = int(_env("TILE_CACHE_MB", "512"))
    jpeg_quality: int = int(_env("TRANSCODE_JPEG_QUALITY", "88"))
    prewarm_levels: int = int(_env("PREWARM_LEVELS", "2"))

    # AI / model extension point
    # Standard chat model: any OpenAI-compatible endpoint, base URL incl. /v1
    internal_llm_url: str = _env("INTERNAL_LLM_URL", "")
    internal_llm_model: str = _env("INTERNAL_LLM_MODEL", "")
    internal_llm_api_key: str = _env("INTERNAL_LLM_API_KEY", "")
    # Set to "false" for text-only models: the ROI image is then not sent
    internal_llm_vision: bool = _env("INTERNAL_LLM_VISION", "true").lower() == "true"
    # Optional: Claude as an extra analyzer, shown only when the key is set
    anthropic_api_key: str = _env("ANTHROPIC_API_KEY", "")
    anthropic_model: str = _env("ANTHROPIC_MODEL", "claude-opus-5-5")
    # JSON list of remote model endpoints, e.g.
    # [{"id":"nuclei","name":"Nuclei segmentation","url":"http://my-model:8080/predict"}]
    model_endpoints: str = _env("MODEL_ENDPOINTS", "[]")

    cors_origins: list[str] = field(
        default_factory=lambda: [o for o in _env("CORS_ORIGINS", "*").split(",") if o]
    )


settings = Settings()
settings.cache_dir.mkdir(parents=True, exist_ok=True)
