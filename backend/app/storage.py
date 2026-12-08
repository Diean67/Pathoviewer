"""Thin S3 layer: ranged reads, streaming, listing and a seekable lazy file object.

Everything the viewer shows is read straight from object storage with HTTP
range requests. Nothing is ever copied to local disk except small JSON
indexes (see ``dicom_wsi.py``).
"""
from __future__ import annotations

import io
import threading
from functools import lru_cache
from typing import Iterator

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError

from .config import settings


@lru_cache(maxsize=1)
def client():
    return boto3.client(
        "s3",
        endpoint_url=settings.s3_endpoint,
        aws_access_key_id=settings.s3_access_key,
        aws_secret_access_key=settings.s3_secret_key,
        region_name=settings.s3_region,
        config=Config(
            s3={"addressing_style": "path"},
            max_pool_connections=96,
            retries={"max_attempts": 4, "mode": "standard"},
            tcp_keepalive=True,
        ),
    )


def ensure_bucket(bucket: str = settings.s3_bucket) -> None:
    s3 = client()
    try:
        s3.head_bucket(Bucket=bucket)
    except ClientError:
        s3.create_bucket(Bucket=bucket)


def list_prefixes(prefix: str, bucket: str = settings.s3_bucket) -> list[str]:
    """Immediate 'sub folders' of ``prefix``."""
    out: list[str] = []
    paginator = client().get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix, Delimiter="/"):
        for cp in page.get("CommonPrefixes", []):
            out.append(cp["Prefix"])
    return out


def list_objects(prefix: str, bucket: str = settings.s3_bucket) -> list[dict]:
    out: list[dict] = []
    paginator = client().get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
        out.extend(page.get("Contents", []))
    return out


def read_range(key: str, start: int, end: int, bucket: str = settings.s3_bucket) -> bytes:
    """Read bytes [start, end) of an object."""
    if end <= start:
        return b""
    resp = client().get_object(Bucket=bucket, Key=key, Range=f"bytes={start}-{end - 1}")
    return resp["Body"].read()


def stream(key: str, start: int = 0, chunk: int = 8 << 20, bucket: str = settings.s3_bucket) -> Iterator[bytes]:
    resp = client().get_object(Bucket=bucket, Key=key, Range=f"bytes={start}-")
    body = resp["Body"]
    while True:
        data = body.read(chunk)
        if not data:
            break
        yield data


def get_bytes(key: str, bucket: str = settings.s3_bucket) -> bytes | None:
    try:
        return client().get_object(Bucket=bucket, Key=key)["Body"].read()
    except ClientError as e:
        if e.response.get("Error", {}).get("Code") in ("NoSuchKey", "404"):
            return None
        raise


def put_bytes(key: str, data: bytes, content_type: str = "application/octet-stream",
              bucket: str = settings.s3_bucket) -> None:
    client().put_object(Bucket=bucket, Key=key, Body=data, ContentType=content_type)


def delete(key: str, bucket: str = settings.s3_bucket) -> None:
    client().delete_object(Bucket=bucket, Key=key)


class S3File(io.RawIOBase):
    """Seekable, read-only file over an S3 object using block-cached range reads.

    Used to parse DICOM headers with pydicom without downloading the pixel
    data. Block size grows while reading sequentially, so a 15 MB
    per-frame-functional-groups header costs a handful of requests.
    """

    def __init__(self, key: str, size: int, bucket: str = settings.s3_bucket, block: int = 256 << 10):
        self.key, self.size, self.bucket = key, size, bucket
        self._pos = 0
        self._buf = b""
        self._buf_start = 0
        self._block = block
        self._lock = threading.Lock()

    def readable(self) -> bool:  # noqa: D401
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self._pos

    def seek(self, offset: int, whence: int = 0) -> int:
        if whence == 0:
            self._pos = offset
        elif whence == 1:
            self._pos += offset
        else:
            self._pos = self.size + offset
        return self._pos

    def read(self, n: int = -1) -> bytes:
        with self._lock:
            if n is None or n < 0:
                n = self.size - self._pos
            n = max(0, min(n, self.size - self._pos))
            if n == 0:
                return b""
            buf_end = self._buf_start + len(self._buf)
            if not (self._buf_start <= self._pos and self._pos + n <= buf_end):
                # sequential access -> grow the block (up to 16 MB)
                if self._pos == buf_end and self._buf:
                    self._block = min(self._block * 2, 16 << 20)
                want = max(n, self._block)
                end = min(self.size, self._pos + want)
                self._buf = read_range(self.key, self._pos, end, self.bucket)
                self._buf_start = self._pos
            off = self._pos - self._buf_start
            out = self._buf[off: off + n]
            self._pos += len(out)
            return out

    def readinto(self, b) -> int:  # pragma: no cover - io plumbing
        data = self.read(len(b))
        b[: len(data)] = data
        return len(data)
