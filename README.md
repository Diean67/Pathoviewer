# PathoViewer

A web viewer for digital pathology slides. It streams DICOM whole-slide images (WSI) straight from S3 object storage into the browser. It also lets you measure, annotate and chat with a vision-language model about any region of the slide.

![React](https://img.shields.io/badge/React-18-61dafb) 
![FastAPI](https://img.shields.io/badge/FastAPI-Python_3.12-009688) 
![S3](https://img.shields.io/badge/S3-RustFS%20%7C%20MinIO%20%7C%20AWS-orange) 
![LLM](https://img.shields.io/badge/LLM-OpenAI--compatible%20%7C%20Claude-8a2be2)

![PathoViewer demo: open a slide, zoom into the vessel wall, measure it, draw a region and run H&E stain metrics on it](docs/demo.gif)

> **Status: research prototype.** PathoViewer is built for demonstration and evaluation. It is not a medical device, and nothing it shows, including AI output, is a diagnosis.

---

## Contents

- [What it does](#what-it-does)
- [Quick start](#quick-start)
- [Connecting a language model](#connecting-a-language-model)
- [Adding your own slides](#adding-your-own-slides)
- [How it works](#how-it-works)
- [Configuration](#configuration)
- [Project structure](#project-structure)
- [API](#api)
- [Development without Docker](#development-without-docker)
- [Limitations and security](#limitations-and-security)
- [Roadmap](#roadmap)

---

## What it does

| | |
| --- | --- |
| **View** | Smooth pan and zoom over gigapixel slides, with magnification presets (1.25× to 40×) based on the slide's real pixel spacing. Also: a minimap, a physical scale bar, cursor position in mm, rotation, keyboard shortcuts (press `?`), and side panels you can drag wider or narrower (double-click the edge to reset). |
| **Measure** | Ruler, area and perimeter in µm or mm (taken from the DICOM pixel spacing), updated live while you draw. |
| **Annotate** | Polygons, freehand shapes, rectangles, ellipses and points, with 6 classes, names and notes. Annotations are saved automatically to S3 as GeoJSON, and can be exported as GeoJSON (opens in QuPath) or CSV. |
| **Adjust** | Brightness, contrast, saturation and gamma, applied on the GPU without reloading tiles. |
| **Ask the AI** | Chat with a vision-language model about the selected region: *"Is there evidence of invasion?"*, *"Count the mitoses"*, then follow-up questions. The chat remembers the conversation. |
| **Analyze** | Built-in tissue detection and H&E stain metrics. Any external model served over HTTP can be plugged in. |
| **Import** | Upload your own DICOM slides from the browser. They are stored in the same bucket as the samples. |

---

## Quick start

**Requirements:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with Compose v2), about 2 GB of free disk space, and an internet connection on the first start.

```bash
git clone https://github.com/Diean67/Pathoviewer.git pathoviewer
cd pathoviewer
cp .env.example .env          # optional: edit settings, see Configuration
docker compose up --build
```

Open **http://localhost:8080**.

**What to expect on the first start**

1. Docker builds the backend and frontend images. This takes a few minutes the first time.
2. The `seed` service downloads three public DICOM sample slides (about 450 MB, from the [OpenSlide test data](https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/)) and uploads them to the local S3 bucket. This runs only once.
3. The slides appear in the left-hand list as *indexing…* and switch to a thumbnail within seconds. Click one to open it.

| URL | What |
| --- | --- |
| http://localhost:8080 | The viewer |
| http://localhost:8000/docs | Backend API (interactive OpenAPI docs) |
| http://localhost:9001 | S3 console (default login `pathoadmin` / `pathoadmin123`) |

To stop everything, run `docker compose down`. Your slides and annotations are kept in a Docker volume; `docker compose down -v` deletes them.

---

## Connecting a language model

The **AI** tab includes the **Ask about region** chat. It works with any server that offers an **OpenAI-compatible** chat API (`/v1/chat/completions`). That includes vLLM, Ollama, TGI, LiteLLM, LM Studio and most company-internal LLM gateways. The model must be able to read images (a *vision* or *VL* model) to see the slide region.

Set the connection in `.env`, then restart the backend with `docker compose up -d backend`:

```ini
INTERNAL_LLM_URL=http://<host>:<port>/v1     # base URL, including /v1
INTERNAL_LLM_MODEL=<model id>                # as listed by GET <url>/models
INTERNAL_LLM_API_KEY=                        # leave empty if the server needs no key
INTERNAL_LLM_VISION=true                     # false for text-only models
```

Until these are set, the chat shows as disabled and the rest of the viewer works normally.

### Option A: a local model on your machine (no internet, no API key)

Tested with **Qwen3-VL 4B** on an Apple-silicon Mac with 16 GB of RAM, using [LM Studio](https://lmstudio.ai) and its `lms` command-line tool:

```bash
lms get https://huggingface.co/lmstudio-community/Qwen3-VL-4B-Instruct-MLX-4bit   # ~3 GB
lms load qwen3-vl-4b-instruct-mlx
lms server start --port 1234
```

```ini
INTERNAL_LLM_URL=http://host.docker.internal:1234/v1
INTERNAL_LLM_MODEL=qwen3-vl-4b-instruct-mlx
```

Use `host.docker.internal`, not `localhost`: the backend runs inside Docker, and from inside a container `localhost` means the container itself. A follow-up question takes about 6 s on that machine. A small model like this gives plausible but generic answers, which is fine for a demo but not for clinical use.

### Option B: a company or cloud LLM

Point `INTERNAL_LLM_URL` at the gateway and put the key you were given in `INTERNAL_LLM_API_KEY`. To check the connection and find valid model IDs:

```bash
curl -H "Authorization: Bearer $KEY" https://<gateway>/v1/models
```

### Option C: Claude

Set `ANTHROPIC_API_KEY` and an extra **Ask about region (Claude)** chat appears next to the standard one. Without the key it is hidden.

---

## Adding your own slides

PathoViewer reads **DICOM WSI** slides. Other formats (Aperio SVS, Hamamatsu NDPI, …) must be converted first, for example with [wsidicomizer](https://github.com/imi-bigpicture/wsidicomizer).

**From the browser:** in the **Slides** panel, click the upload button, select all `.dcm` files of one slide, and enter a name. The files are uploaded to the bucket and the slide is indexed automatically. Non-DICOM files are rejected, and each file can be up to 4 GB.

**From the command line:** put each slide in its own folder under `./slides/` and run:

```bash
docker compose run --rm seed          # uploads every new folder in ./slides
```

**From any S3 tool:** copy the files to `s3://pathology/slides/<slide-name>/`, then press the refresh button in the slide list.

```bash
aws s3 cp --recursive case-042/ s3://pathology/slides/case-042/ --endpoint-url http://localhost:9000
```

All three routes write to the same place, so the viewer treats every slide the same way, wherever it came from.

---

## How it works

```mermaid
flowchart LR
    Browser["<b>Browser</b><br/>React + OpenLayers (WebGL)"]
    Nginx["<b>nginx</b><br/>Reverse proxy<br/>Disk tile cache"]
    API["<b>FastAPI backend</b><br/>Frame index<br/>In-memory LRU cache"]
    S3[("<b>S3 bucket</b><br/>slides/&lt;id&gt;/*.dcm<br/>Annotations (GeoJSON)")]
    LLM["<b>LLM server</b>"]

    Browser <--> Nginx <--> API
    API <--> S3
    API --> LLM
```

### Streaming tiles from S3

A whole-slide image is several gigabytes, so it is never downloaded as a whole.

1. **Indexing (once per slide).** When a slide is first opened, the backend reads only the DICOM **headers**, using HTTP range requests (never the pixel data). From the offset tables it works out the exact byte range of every tile ("frame") at every zoom level, and caches that index as JSON.
2. **Serving a tile** is then a single S3 range request for those bytes. Most scanners store JPEG tiles, and those are sent to the browser **unchanged**: no decoding and no re-encoding. JPEG 2000 and uncompressed tiles are converted to JPEG once and cached.
3. **Three cache layers:** backend memory, then nginx's disk cache, then the browser. Tiles never change, so all three can cache them forever.

Supported DICOM variants: full and sparse tiling (TILED_FULL / TILED_SPARSE), levels split across several files, multiple focal planes and optical paths (the first is shown), non-power-of-two downsampling, and JPEG, JPEG 2000, HTJ2K and uncompressed tiles.

**Why OpenLayers rather than Cornerstone3D?** Cornerstone3D's whole-slide view wraps `dicom-microscopy-viewer`, which itself renders with OpenLayers, and it needs a full DICOMweb server behind it. Using OpenLayers directly gives the same rendering engine on top of a simple tile API over S3. The data model stays DICOM-native, so adding a DICOMweb layer for OHIF later means adding to the backend, not rewriting it.

### The AI chat and its memory

The model itself **remembers nothing** between questions. Every request starts from scratch. Memory comes from the app sending the whole conversation again with every question:

1. The **browser** keeps the conversation, locked to the slide and region where it started (so earlier answers keep matching the image).
2. Each question is sent together with the conversation history. The **backend** reads the region's pixels from S3 at full detail (up to 1568 px), then builds the model's input:

   ```
   system | [image] Q1 | A1 | notes on older turns | ~20 recent messages | new question
   '---- never changes ----'  'then it ---- changes about every 5 turns ----'
   ```

3. **It stays fast in long chats.** The beginning of the input (instructions, image, first exchange) never changes. That lets the model server reuse the work it already did for it (*prefix caching*) instead of reading the image again. Once a chat grows past about 20 messages, the oldest 10 are condensed into short notes by one extra model call. Doing this in batches, rather than dropping one message per turn, keeps the beginning stable most of the time. In tests, follow-up questions stayed at about 6 s even after 15+ exchanges.
4. **The server keeps no chat state.** The notes travel back to the browser with each answer. Closing the tab or clicking **New chat** forgets the conversation.
5. **Untrusted input is cleaned.** The backend only accepts user and assistant messages from the browser, so a client cannot inject its own system instructions.

The logic lives in [`backend/app/ai/llm.py`](backend/app/ai/llm.py). The OpenAI-compatible model and Claude share it; only the "send one request" step differs between them.

### Plugging in other models

Analyzers live in [`backend/app/ai/`](backend/app/ai/). Each one receives the slide and a region of interest, can read pixels at any resolution, and returns text, metrics and GeoJSON shapes (which the viewer adds as annotations).

| Analyzer | What it does | Needs |
| --- | --- | --- |
| Ask about region | Chat with an OpenAI-compatible vision model | `INTERNAL_LLM_URL`, `INTERNAL_LLM_MODEL` |
| Ask about region (Claude) | The same chat, using Claude | `ANTHROPIC_API_KEY` |
| Tissue detection | Outlines tissue (Otsu threshold on saturation) | nothing |
| H&E stain metrics | Colour deconvolution: hematoxylin vs eosin coverage | nothing |
| Remote models | Any HTTP model listed in `MODEL_ENDPOINTS` | your model server |

A **remote model** receives the region as a JPEG (`image`) plus a `meta` field (JSON: slide ID, ROI, scale, µm per pixel), sent as `multipart/form-data`. It answers with `{"text": ..., "metrics": {...}, "features": [GeoJSON in image pixels]}`. The backend maps the shapes back onto the slide, so the model never needs to know about pyramids or tiles:

```ini
MODEL_ENDPOINTS=[{"id":"nuclei","name":"Nuclei segmentation","url":"http://host.docker.internal:9100/predict"}]
```

To add an analyzer that runs inside the backend, subclass `Analyzer` and register it in `ai/__init__.py`.

### The TIA tissue-type classifier

[`tissue-classifier/`](tissue-classifier/) is a ready-made remote model. It cuts the selected region into 112 µm patches and labels each one as tumour, stroma, immune cells, necrosis/debris, normal mucosa, mucus, smooth muscle or fat. Neighbouring patches of one class are merged into annotations. If you select a drawn or detected shape, only patches inside its outline are classified. 
The model is a ResNet18 trained on [Kather100k / NCT-CRC-HE](https://zenodo.org/records/1214456) by the [TIA Centre](https://github.com/TissueImageAnalytics/tiatoolbox) (weights: [`1aurent/resnet18.tiatoolbox-kather100k`](https://huggingface.co/1aurent/resnet18.tiatoolbox-kather100k), CC-BY-4.0). It runs on CPU and is not started by default:

```bash
docker compose --profile ml up -d --build      # builds the classifier (~1 GB image, weights included)
```

```ini
MODEL_ENDPOINTS=[{"id":"tissue-classes","name":"Tissue types (CRC model)","url":"http://tissue-classifier:8000/predict","max_size":4096,"timeout":280}]
```


## Development without Docker

```bash
docker compose up s3                          # or any S3-compatible store on :9000

cd backend
pip install -r requirements.txt
python -m app.seed                            # upload the samples
uvicorn app.main:app --reload --port 8000

cd frontend
npm install
npm run dev                                   # http://localhost:5173, proxies /api to :8000
```

---

## Limitations and security

PathoViewer is a prototype, and the following limits are deliberate:

- **No login or user accounts.** Anyone who can reach the app can view, annotate and import slides. Run it on a trusted network only.
- **Default storage credentials** are public. Change `S3_ACCESS_KEY` and `S3_SECRET_KEY`, and don't expose ports 9000/9001, outside local use.
- **Imports go through the backend.** That is fine for slides up to a few GB. For production, upload directly from the browser to S3 with presigned, resumable multipart uploads.
- **DICOM only.** Other formats need converting first.
- **AI output is not a diagnosis.** Small local models in particular produce plausible-sounding but unreliable answers. The UI labels all AI output as research use only.
- **Slide data and the AI model.** The selected region is sent to whichever model server you configure. Use a local or company-internal model for any data that must not leave your network.

---

## Roadmap

- DICOMweb facade (QIDO/WADO-RS) so the same bucket can feed OHIF's microscopy mode
- Export annotations as DICOM Microscopy Bulk Simple Annotations or SR
- User accounts, per-user annotation layers, review and approval workflow
- Presigned, resumable uploads for very large slides
- Multi-channel fluorescence and focal-plane switching

---

## Sample data

The default samples come from the OpenSlide test data collection (CC0 or "free to use and distribute"): **Leica-4** (Leica GT450, sparse tiling), **JP2K-33003-1-v2** (Aperio, JPEG 2000) and **Hamamatsu-2** (NanoZoomer S20MD). Others, such as `3DHISTECH-1`, can be added through `SEED_SLIDES`.
