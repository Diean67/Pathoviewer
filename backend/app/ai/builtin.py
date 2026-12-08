"""Cheap, dependency-light analyzers that run on CPU in well under a second."""
from __future__ import annotations

import numpy as np
from skimage import color, filters, measure, morphology

from .base import AnalysisContext, AnalysisResult, Analyzer, polygon_feature


class TissueDetect(Analyzer):
    id = "tissue-detect"
    name = "Tissue detection"
    description = "Finds tissue regions (Otsu on saturation) and outlines them as annotations."

    def run(self, ctx: AnalysisContext) -> AnalysisResult:
        img, scale = ctx.read(1600)
        x0, y0, _, _ = ctx.bounds
        rgb = np.asarray(img).astype(np.float32) / 255.0
        hsv = color.rgb2hsv(rgb)
        sat = filters.gaussian(hsv[..., 1], sigma=2)
        thr = max(filters.threshold_otsu(sat), 0.05)
        mask = sat > thr
        # ignore pen marks / dark debris: very dark pixels
        mask &= hsv[..., 2] > 0.15
        min_px = int(mask.size * 0.0005)
        mask = morphology.remove_small_objects(mask, min_px)
        mask = morphology.binary_closing(mask, morphology.disk(4))
        mask = morphology.remove_small_holes(mask, min_px * 4)

        labels = measure.label(mask)
        features = []
        total_area_px0 = 0.0
        regions = sorted(measure.regionprops(labels), key=lambda r: -r.area)[:25]
        for i, region in enumerate(regions, 1):
            sub = np.pad(labels == region.label, 1)
            contours = measure.find_contours(sub.astype(float), 0.5)
            if not contours:
                continue
            contour = max(contours, key=len)
            contour = measure.approximate_polygon(contour, tolerance=1.5)
            if len(contour) < 4:
                continue
            coords = [[float(x0 + (c - 1) * scale), float(y0 + (r - 1) * scale)] for r, c in contour]
            area0 = region.area * scale * scale
            total_area_px0 += area0
            features.append(polygon_feature(coords, f"Tissue {i}", "Tissue", "#22c55e", self.id))
        mpp = ctx.mpp
        metrics = {"regions": len(features)}
        if mpp:
            metrics["tissue_area_mm2"] = round(total_area_px0 * (mpp / 1000) ** 2, 3)
        text = f"Found {len(features)} tissue region(s)"
        if "tissue_area_mm2" in metrics:
            text += f", total {metrics['tissue_area_mm2']} mm²"
        return AnalysisResult(text=text + ".", features=features, metrics=metrics)


class HEStats(Analyzer):
    id = "he-stats"
    name = "H&E stain metrics"
    description = "Colour deconvolution of the ROI: hematoxylin (nuclei) vs eosin coverage."
    needs_roi = True

    def run(self, ctx: AnalysisContext) -> AnalysisResult:
        img, _ = ctx.read(1536)
        rgb = np.asarray(img).astype(np.float32) / 255.0
        hed = color.rgb2hed(rgb)
        h, e = hed[..., 0], hed[..., 1]
        tissue = color.rgb2gray(rgb) < 0.85
        n = max(1, int(tissue.sum()))
        h_pos = (h > filters.threshold_otsu(h)) & tissue
        e_pos = (e > filters.threshold_otsu(e)) & tissue
        metrics = {
            "tissue_fraction": round(float(tissue.mean()), 3),
            "hematoxylin_fraction": round(float(h_pos.sum() / n), 3),
            "eosin_fraction": round(float(e_pos.sum() / n), 3),
            "mean_hematoxylin_od": round(float(h[tissue].mean()) if tissue.any() else 0.0, 4),
            "mean_eosin_od": round(float(e[tissue].mean()) if tissue.any() else 0.0, 4),
        }
        ratio = metrics["hematoxylin_fraction"] / max(1e-6, metrics["eosin_fraction"])
        metrics["h_to_e_ratio"] = round(ratio, 2)
        text = (
            f"Tissue covers {metrics['tissue_fraction']:.0%} of the ROI. "
            f"Hematoxylin-positive {metrics['hematoxylin_fraction']:.0%}, "
            f"eosin-positive {metrics['eosin_fraction']:.0%} of tissue (H/E ratio {metrics['h_to_e_ratio']})."
        )
        return AnalysisResult(text=text, metrics=metrics)
