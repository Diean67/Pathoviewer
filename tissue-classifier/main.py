"""Tissue-type classifier for PathoViewer, plugged in through MODEL_ENDPOINTS.

Cuts the region into 112 µm patches, classifies each with a ResNet18 trained on
Kather100k / NCT-CRC-HE (colorectal H&E, 9 classes; weights by the TIA Centre,
CC-BY-4.0), and merges neighbouring patches of one class into polygons.

Research use only. The model only knows colorectal tissue: other organs get
confident but meaningless labels.
"""
import json

import numpy as np
import timm
import torch
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from PIL import Image
from skimage import measure

MODEL_ID = "hf-hub:1aurent/resnet18.tiatoolbox-kather100k"
LABELS = ["BACK", "NORM", "DEB", "TUM", "ADI", "MUC", "MUS", "STR", "LYM"]  # order of the model's outputs (config.json)
PATCH_UM = 112.0     # training patches: 224 px at 0.5 µm/px
TRAIN_UM_PX = 0.5
MAX_FEATURES = 150
# model label -> (shown name, viewer annotation class, colour)
CLASSES = {
    "TUM": ("Tumor", "Tumor", "#ef4444"),
    "STR": ("Stroma", "Stroma", "#f59e0b"),
    "LYM": ("Immune cells", "Immune cells", "#3b82f6"),
    "DEB": ("Necrosis/debris", "Necrosis", "#a855f7"),
    "NORM": ("Normal mucosa", "Other", "#14b8a6"),
    "MUC": ("Mucus", "Other", "#a3e635"),
    "MUS": ("Smooth muscle", "Other", "#f472b6"),
    "ADI": ("Fat", "Other", "#fde047"),
}

model = timm.create_model(MODEL_ID, pretrained=True).eval()
assert model.num_classes == len(LABELS)
app = FastAPI(title="Tissue classifier")


@app.get("/health")
def health():
    return {"model": MODEL_ID}


def grid_polygons(mask: np.ndarray, p: float):
    """Connected patch groups of one class -> (outline in image px, patch count), largest first."""
    out = []
    for reg in measure.regionprops(measure.label(mask, connectivity=1)):
        r0, c0 = reg.bbox[:2]
        sub = np.pad(np.kron(reg.image, np.ones((4, 4))), 1)  # 4x upsampling keeps corners square
        ring = max(measure.find_contours(sub, 0.5), key=len)
        ring = measure.approximate_polygon(ring, tolerance=0.1)  # drops only points on straight runs
        # contour index t lies on the border at (t - 0.5) sub-cells; a sub-cell is p/4 image px
        out.append(([[(c0 + (c - 0.5) / 4) * p, (r0 + (r - 0.5) / 4) * p] for r, c in ring], int(reg.area)))
    return sorted(out, key=lambda o: -o[1])


@app.post("/predict")
def predict(image: UploadFile = File(...), meta: str = Form(...)):
    m = json.loads(meta)
    mpp, scale = m.get("mpp"), float(m.get("scale") or 1)
    if not mpp:
        raise HTTPException(422, "This slide has no pixel spacing, so the 112 µm patch size is unknown.")
    um_px = mpp * scale
    p = PATCH_UM / um_px  # patch side in image px
    if p < 32:
        raise HTTPException(422, f"Region too large: it arrives at {um_px:.1f} µm/px. Select a smaller area.")
    img = Image.open(image.file).convert("RGB")
    rows, cols = int(img.height // p), int(img.width // p)
    if not rows or not cols:
        raise HTTPException(422, "Region is smaller than one 112 µm patch.")

    centres = np.array([[(c + 0.5) * p, (r + 0.5) * p] for r in range(rows) for c in range(cols)])
    inside = np.ones(len(centres), bool)
    geom = (m.get("params") or {}).get("geometry") or {}
    if geom.get("type") == "Polygon":  # only patches whose centre lies inside the selected outline
        x0, y0 = m["roi"][:2]
        ring = [[(x - x0) / scale, (y - y0) / scale] for x, y in geom["coordinates"][0]]
        inside = measure.points_in_poly(centres, ring)

    sat = np.asarray(img.convert("HSV"))[..., 1]
    todo = []
    for i, (cx, cy) in enumerate(centres):
        if not inside[i]:
            continue
        box = (round(cx - p / 2), round(cy - p / 2), round(cx + p / 2), round(cy + p / 2))
        if (sat[box[1]:box[3], box[0]:box[2]] > 25).mean() < 0.3:
            continue  # mostly bare glass
        todo.append((i, box))

    grid = np.full(rows * cols, -1)
    with torch.inference_mode():
        for k in range(0, len(todo), 64):
            chunk = todo[k:k + 64]
            batch = np.stack([np.asarray(img.crop(b).resize((224, 224), Image.BICUBIC)) for _, b in chunk])
            x = torch.from_numpy(batch).permute(0, 3, 1, 2).float() / 255  # the model expects 0..1, no mean/std
            grid[[i for i, _ in chunk]] = model(x).argmax(1).numpy()
    grid = grid.reshape(rows, cols)

    tissue = int(sum((grid == LABELS.index(k)).sum() for k in CLASSES))
    features, shares = [], {}
    for key, (name, cls, color) in CLASSES.items():
        mask = grid == LABELS.index(key)
        if not mask.any():
            continue
        shares[name] = round(100 * mask.sum() / tissue, 1)
        for n, (ring, count) in enumerate(grid_polygons(mask, p), 1):
            features.append({
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": [ring + ring[:1]]},
                "properties": {
                    "objectType": "annotation", "kind": "polygon", "name": f"{name} {n}",
                    "classification": {"name": cls, "color": color}, "color": color,
                    "note": f"{name}: {count} patch(es) of 112 µm",
                },
                "_patches": count,
            })
    # shortcut: largest groups only and holes are not cut out; enough for a review overlay
    features = sorted(features, key=lambda f: -f.pop("_patches"))[:MAX_FEATURES]

    ranked = sorted(shares.items(), key=lambda kv: -kv[1])
    text = (f"Classified {tissue} tissue patches (112 µm each) at {um_px:.2f} µm/px: "
            + (", ".join(f"{k} {v}%" for k, v in ranked) or "no tissue found") + ".")
    if um_px > 2 * TRAIN_UM_PX:
        text += f" The model was trained at {TRAIN_UM_PX} µm/px; select a smaller area for more reliable results."
    text += " Trained on colorectal H&E only. Research use, not a diagnosis."
    return {"text": text, "features": features,
            "metrics": {"patches": tissue, "um_per_px": round(um_px, 2), **{f"{k} %": v for k, v in ranked}}}
