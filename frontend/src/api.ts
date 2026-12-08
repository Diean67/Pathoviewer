export interface LevelInfo {
  index: number;
  width: number;
  height: number;
  tile_width: number;
  tile_height: number;
  tiles_x: number;
  tiles_y: number;
  downsample: number;
  tiling: string;
  transfer_syntax: string;
  passthrough: boolean;
  tile_count: number;
}

export interface SlideInfo {
  id: string;
  width: number;
  height: number;
  spacing_mm: [number, number] | null;
  mpp: number | null;
  objective_power: number | null;
  levels: LevelInfo[];
  associated: string[];
  metadata: Record<string, string | number>;
  index_seconds: number;
}

export interface SlideListItem {
  id: string;
  status: { state: string; error?: string };
  width?: number;
  height?: number;
  mpp?: number | null;
  objective_power?: number | null;
  associated?: string[];
  metadata?: Record<string, string | number>;
  level_count?: number;
}

export interface Analyzer {
  id: string;
  name: string;
  description: string;
  needs_roi: boolean;
  accepts_prompt: boolean;
  available: boolean;
  unavailable_reason: string | null;
}

export interface AnalysisResponse {
  analyzer: string;
  text: string | null;
  features: GeoJSONFeature[];
  metrics: Record<string, unknown>;
  state: Record<string, unknown>;
  seconds: number;
}

export interface GeoJSONFeature {
  type: "Feature";
  id?: string;
  geometry: { type: string; coordinates: unknown };
  properties: Record<string, any>;
}

export interface FeatureCollection {
  type: "FeatureCollection";
  features: GeoJSONFeature[];
  properties?: Record<string, unknown>;
}

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const body = await r.json();
      if (body.detail) msg = typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  return r.json() as Promise<T>;
}

const enc = encodeURIComponent;

/** Backend accepts letters, digits, '.', '_' and '-' only (S3 key safety). */
export const safeName = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._-]+/, "").slice(0, 100) || "file";

export const api = {
  slides: () => fetch("/api/slides").then((r) => json<SlideListItem[]>(r)),
  slide: (id: string) => fetch(`/api/slides/${enc(id)}`).then((r) => json<SlideInfo>(r)),
  uploadSlideFile: (id: string, file: File) =>
    fetch(`/api/slides/${enc(id)}/files/${enc(safeName(file.name))}`, { method: "PUT", body: file }).then((r) => json(r)),
  rescan: () => fetch("/api/slides/rescan", { method: "POST" }).then((r) => json(r)),
  tileUrl: (id: string, level: number, col: number, row: number) =>
    `/api/slides/${enc(id)}/tiles/${level}/${col}/${row}`,
  imageUrl: (id: string, kind: "thumbnail" | "label" | "overview") => `/api/slides/${enc(id)}/images/${kind}`,
  annotations: (id: string) => fetch(`/api/slides/${enc(id)}/annotations`).then((r) => json<FeatureCollection>(r)),
  saveAnnotations: (id: string, fc: FeatureCollection) =>
    fetch(`/api/slides/${enc(id)}/annotations`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fc),
    }).then((r) => json<{ ok: boolean; count: number; saved_at: number }>(r)),
  analyzers: () => fetch("/api/ai/analyzers").then((r) => json<Analyzer[]>(r)),
  runAnalyzer: (id: string, body: { slide_id: string; roi?: number[] | null; params?: Record<string, unknown> }) =>
    fetch(`/api/ai/analyzers/${enc(id)}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then((r) => json<AnalysisResponse>(r)),
  cache: () => fetch("/api/cache").then((r) => json<Record<string, number | null>>(r)),
};
