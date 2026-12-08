"""Load slides into the S3 bucket.

Usage::

    python -m app.seed                       # public OpenSlide samples (SEED_SLIDES)
    python -m app.seed --dir /slides         # every sub-folder of /slides is one slide
    python -m app.seed --dir ~/scans/case42 --name case42

A slide is a folder of DICOM files (one pyramid, plus optional label/overview).
It is uploaded to s3://$S3_BUCKET/$SLIDES_PREFIX<name>/.
Folders that already exist in the bucket are skipped, so re-running is cheap.
"""
from __future__ import annotations

import argparse
import hashlib
import os
import sys
import tempfile
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import yaml

from . import storage
from .config import settings

BASE_URL = "https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/"
DEFAULT = "Leica-4,JP2K-33003-1-v2,Hamamatsu-2"
DOWNLOAD_DIR = Path(os.environ.get("SEED_DOWNLOAD_DIR", tempfile.gettempdir())) / "openslide-dicom"


def log(msg: str) -> None:
    print(f"[seed] {msg}", flush=True)


def exists(name: str) -> bool:
    return bool(storage.list_objects(f"{settings.slides_prefix}{name}/"))


def upload_folder(folder: Path, name: str) -> None:
    files = [p for p in folder.rglob("*") if p.is_file() and p.name.upper() != "DICOMDIR" and not p.name.startswith(".")]
    if not files:
        log(f"{folder}: no files, skipping")
        return
    log(f"uploading {name}: {len(files)} files")

    def up(p: Path):
        key = f"{settings.slides_prefix}{name}/{p.relative_to(folder).as_posix()}"
        storage.client().upload_file(str(p), settings.s3_bucket, key)

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(up, files))


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def seed_samples(names: list[str]) -> None:
    DOWNLOAD_DIR.mkdir(parents=True, exist_ok=True)
    try:
        index = yaml.safe_load(urllib.request.urlopen(BASE_URL + "index.yaml", timeout=30).read())["slides"]
    except Exception as exc:
        log(f"could not read index.yaml ({exc}); checksums will not be verified")
        index = {}
    for name in names:
        if exists(name):
            log(f"{name}: already in bucket")
            continue
        zpath = DOWNLOAD_DIR / f"{name}.zip"
        expected = (index.get(f"{name}.zip") or {}).get("sha256")
        if not zpath.exists() or (expected and _sha256(zpath) != expected):
            log(f"downloading {name}.zip ...")
            tmp = zpath.with_suffix(".part")
            urllib.request.urlretrieve(BASE_URL + f"{name}.zip", tmp)
            tmp.rename(zpath)
            if expected and _sha256(zpath) != expected:
                log(f"{name}: checksum mismatch, skipping")
                continue
        with tempfile.TemporaryDirectory() as td:
            with zipfile.ZipFile(zpath) as z:
                z.extractall(td)
            upload_folder(Path(td), name)
    log("done")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", help="folder with your own slides")
    ap.add_argument("--name", help="slide name when --dir is a single slide")
    ap.add_argument("--samples", default=os.environ.get("SEED_SLIDES", DEFAULT),
                    help="comma separated OpenSlide DICOM sample names, or 'none'")
    args = ap.parse_args()
    storage.ensure_bucket()

    if args.dir:
        root = Path(args.dir).expanduser()
        if args.name:
            if not exists(args.name):
                upload_folder(root, args.name)
        else:
            subdirs = [d for d in sorted(root.iterdir()) if d.is_dir()]
            for d in subdirs:
                if exists(d.name):
                    log(f"{d.name}: already in bucket")
                else:
                    upload_folder(d, d.name)
        if not args.samples or args.samples == "none":
            return 0

    if args.samples and args.samples.lower() != "none":
        seed_samples([s.strip() for s in args.samples.split(",") if s.strip()])
    return 0


if __name__ == "__main__":
    sys.exit(main())
