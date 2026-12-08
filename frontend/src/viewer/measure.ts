import type Geometry from "ol/geom/Geometry";
import LineString from "ol/geom/LineString";
import Polygon from "ol/geom/Polygon";
import Point from "ol/geom/Point";
import type { Coordinate } from "ol/coordinate";

/** Pixel spacing in mm: [row (y), column (x)], as in DICOM PixelSpacing. */
export type Spacing = [number, number] | null;

export interface Measurement {
  length_mm?: number;
  area_mm2?: number;
  perimeter_mm?: number;
  length_px?: number;
  area_px?: number;
}

function lineLengthMm(coords: Coordinate[], sp: Spacing): number {
  const [sy, sx] = sp ?? [1, 1];
  let len = 0;
  for (let i = 1; i < coords.length; i++) {
    const dx = (coords[i][0] - coords[i - 1][0]) * sx;
    const dy = (coords[i][1] - coords[i - 1][1]) * sy;
    len += Math.hypot(dx, dy);
  }
  return len;
}

function ringAreaPx(ring: Coordinate[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  }
  return Math.abs(a / 2);
}

export function measure(geom: Geometry | undefined, sp: Spacing): Measurement {
  if (!geom) return {};
  if (geom instanceof LineString) {
    const coords = geom.getCoordinates();
    return { length_mm: sp ? lineLengthMm(coords, sp) : undefined, length_px: lineLengthMm(coords, null) };
  }
  if (geom instanceof Polygon) {
    const rings = geom.getCoordinates();
    let areaPx = ringAreaPx(rings[0]);
    for (const hole of rings.slice(1)) areaPx -= ringAreaPx(hole);
    const sy = sp?.[0] ?? 1;
    const sx = sp?.[1] ?? 1;
    return {
      area_px: areaPx,
      area_mm2: sp ? areaPx * sx * sy : undefined,
      perimeter_mm: sp ? lineLengthMm(rings[0], sp) : undefined,
    };
  }
  if (geom instanceof Point) return {};
  return {};
}

export function fmtLength(mm?: number, px?: number): string {
  if (mm === undefined) return px !== undefined ? `${px.toFixed(0)} px` : "";
  if (mm >= 1) return `${mm.toFixed(mm >= 10 ? 1 : 2)} mm`;
  const um = mm * 1000;
  return `${um.toFixed(um >= 100 ? 0 : 1)} µm`;
}

export function fmtArea(mm2?: number, px?: number): string {
  if (mm2 === undefined) return px !== undefined ? `${px.toFixed(0)} px²` : "";
  if (mm2 >= 0.01) return `${mm2.toFixed(mm2 >= 1 ? 2 : 3)} mm²`;
  const um2 = mm2 * 1e6;
  return `${um2.toFixed(um2 >= 100 ? 0 : 1)} µm²`;
}

export function measurementLabel(m: Measurement): string {
  if (m.length_mm !== undefined || m.length_px !== undefined) return fmtLength(m.length_mm, m.length_px);
  if (m.area_mm2 !== undefined || m.area_px !== undefined) return fmtArea(m.area_mm2, m.area_px);
  return "";
}

/** Ellipse inscribed in the box spanned by two corners, as a polygon. */
export function ellipseFromCorners(a: Coordinate, b: Coordinate, segments = 72): Coordinate[] {
  const cx = (a[0] + b[0]) / 2;
  const cy = (a[1] + b[1]) / 2;
  const rx = Math.abs(b[0] - a[0]) / 2;
  const ry = Math.abs(b[1] - a[1]) / 2;
  const ring: Coordinate[] = [];
  for (let i = 0; i < segments; i++) {
    const t = (i / segments) * Math.PI * 2;
    ring.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  ring.push(ring[0]);
  return ring;
}
