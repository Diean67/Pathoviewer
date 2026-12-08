/**
 * ViewerController owns the OpenLayers map: GPU tile rendering of the DICOM
 * pyramid, annotation/measurement layers and drawing interactions. React
 * components talk to it through methods and a tiny event emitter, so the map
 * is never re-created by React renders.
 */
import Map from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import Projection from "ol/proj/Projection";
import TileGrid from "ol/tilegrid/TileGrid";
import ImageTileSource from "ol/source/ImageTile";
import WebGLTileLayer from "ol/layer/WebGLTile";
import VectorSource from "ol/source/Vector";
import VectorLayer from "ol/layer/Vector";
import { defaults as defaultInteractions } from "ol/interaction/defaults";
import Draw, { createBox, type GeometryFunction } from "ol/interaction/Draw";
import Modify from "ol/interaction/Modify";
import Select from "ol/interaction/Select";
import Translate from "ol/interaction/Translate";
import { click } from "ol/events/condition";
import { Circle as CircleStyle, Fill, RegularShape, Stroke, Style, Text } from "ol/style";
import LineString from "ol/geom/LineString";
import Polygon from "ol/geom/Polygon";
import Point from "ol/geom/Point";
import MultiPoint from "ol/geom/MultiPoint";
import type Geometry from "ol/geom/Geometry";
import type { FeatureLike } from "ol/Feature";
import { getCenter, getHeight, getWidth, type Extent } from "ol/extent";
import { api, type FeatureCollection, type GeoJSONFeature, type SlideInfo } from "../api";
import { ellipseFromCorners, measure, measurementLabel, type Measurement, type Spacing } from "./measure";

export type Tool = "pan" | "line" | "polygon" | "freehand" | "rectangle" | "ellipse" | "point";

export interface AnnotationClass {
  name: string;
  color: string;
}

export const CLASSES: AnnotationClass[] = [
  { name: "Tumor", color: "#ef4444" },
  { name: "Stroma", color: "#f59e0b" },
  { name: "Immune cells", color: "#3b82f6" },
  { name: "Necrosis", color: "#a855f7" },
  { name: "Tissue", color: "#22c55e" },
  { name: "Other", color: "#5acce6" },
];

export interface AnnotationRow {
  id: string;
  kind: string;
  name: string;
  className: string;
  color: string;
  source: string;
  note: string;
  createdAt: number;
  measurement: Measurement;
  bbox: Extent;
}

export interface ViewState {
  resolution: number;
  center: [number, number];
  extent: Extent;
  magnification: number | null;
  umPerScreenPx: number | null;
  rotation: number;
}

export interface Adjustments {
  brightness: number; // -1..1
  contrast: number; // -1..1
  saturation: number; // -1..1
  gamma: number; // 0.2..3
}

type Events = {
  features: AnnotationRow[];
  selection: string | null;
  view: ViewState;
  pointer: { x: number; y: number } | null;
  tiles: { loading: number; loaded: number; errors: number };
  drawn: string;
};

const KIND_LABEL: Record<string, string> = {
  line: "Ruler",
  polygon: "Polygon",
  freehand: "Freehand",
  rectangle: "Rectangle",
  ellipse: "Ellipse",
  point: "Marker",
};

let idCounter = 0;
export const newId = () =>
  (globalThis.crypto && "randomUUID" in globalThis.crypto
    ? globalThis.crypto.randomUUID()
    : `a-${Date.now().toString(36)}-${(idCounter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`);

const ellipseGeometry: GeometryFunction = (coordinates, geometry) => {
  const [a, b] = coordinates as number[][];
  const ring = ellipseFromCorners(a, b);
  if (!geometry) return new Polygon([ring]);
  (geometry as Polygon).setCoordinates([ring]);
  return geometry;
};

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export class ViewerController {
  readonly map: Map;
  private slide: SlideInfo | null = null;
  private tileLayer: WebGLTileLayer | null = null;
  readonly source = new VectorSource<Feature<Geometry>>();
  private vectorLayer: VectorLayer<VectorSource<Feature<Geometry>>>;
  private select: Select;
  private modify: Modify;
  private translate: Translate;
  private draw: Draw | null = null;
  private tool: Tool = "pan";
  private activeClass: AnnotationClass = CLASSES[0];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private listeners: Record<string, Set<(v: any) => void>> = {};
  private styleCache: Record<string, Style> = {};
  private tileStats = { loading: 0, loaded: 0, errors: 0 };
  private raf = 0;
  private suppressFeatureEvents = false;
  showLabels = true;
  private adjustments: Adjustments = { brightness: 0, contrast: 0, saturation: 0, gamma: 1 };

  constructor(target: HTMLElement) {
    this.vectorLayer = new VectorLayer({
      source: this.source,
      style: (f) => this.styleFor(f, false),
      updateWhileAnimating: true,
      updateWhileInteracting: true,
      zIndex: 10,
    });
    this.map = new Map({
      target,
      controls: [],
      interactions: defaultInteractions({ doubleClickZoom: true, pinchRotate: false }),
      layers: [this.vectorLayer],
      maxTilesLoading: 32,
    });

    this.select = new Select({
      layers: [this.vectorLayer],
      condition: click,
      hitTolerance: 6,
      style: (f) => this.styleFor(f, true),
    });
    this.translate = new Translate({ features: this.select.getFeatures() });
    this.modify = new Modify({ features: this.select.getFeatures(), pixelTolerance: 8 });
    this.map.addInteraction(this.select);
    this.map.addInteraction(this.translate);
    this.map.addInteraction(this.modify);

    this.select.on("select", () => {
      const f = this.select.getFeatures().item(0);
      this.emit("selection", f ? String(f.getId()) : null);
    });
    const changed = () => this.emitFeatures();
    this.modify.on("modifyend", changed);
    this.translate.on("translateend", changed);
    this.source.on("addfeature", changed);
    this.source.on("removefeature", changed);
    this.source.on("changefeature", changed);

    this.map.on("pointermove", (e) => {
      if (!this.slide) return;
      const [x, y] = e.coordinate;
      const inside = x >= 0 && y <= 0 && x <= this.slide.width && -y <= this.slide.height;
      this.emit("pointer", inside ? { x, y: -y } : null);
      const hit = this.tool === "pan" && this.map.hasFeatureAtPixel(e.pixel, { layerFilter: (l) => l === this.vectorLayer, hitTolerance: 6 });
      (this.map.getTargetElement() as HTMLElement).style.cursor = hit ? "pointer" : "";
    });
  }

  // ------------------------------------------------------------------ events
  on<K extends keyof Events>(ev: K, cb: (v: Events[K]) => void): () => void {
    const set = (this.listeners[ev] ??= new Set());
    set.add(cb);
    return () => set.delete(cb);
  }

  private emit<K extends keyof Events>(ev: K, v: Events[K]) {
    this.listeners[ev]?.forEach((cb) => cb(v));
  }

  private emitFeatures() {
    if (this.suppressFeatureEvents) return;
    this.emit("features", this.rows());
  }

  // ------------------------------------------------------------------ slide
  open(slide: SlideInfo, annotations: FeatureCollection) {
    this.slide = slide;
    const { width: W, height: H } = slide;
    const extent: Extent = [0, -H, W, 0];
    const projection = new Projection({ code: `slide:${slide.id}`, units: "pixels", extent });

    // levels: 0 = full resolution. OpenLayers wants coarsest first.
    const levels = [...slide.levels].reverse();
    const tileGrid = new TileGrid({
      extent,
      origin: [0, 0],
      resolutions: levels.map((l) => l.downsample),
      tileSizes: levels.map((l) => [l.tile_width, l.tile_height]),
    });
    const n = levels.length;
    const src = new ImageTileSource({
      projection,
      tileGrid,
      tileSize: [levels[n - 1].tile_width, levels[n - 1].tile_height],
      wrapX: false,
      transition: 180,
      interpolate: true,
      crossOrigin: "anonymous",
      url: (z, x, y) => {
        const level = n - 1 - z;
        const row = y < 0 ? -y - 1 : y;
        return api.tileUrl(slide.id, level, x, row);
      },
    });
    this.tileStats = { loading: 0, loaded: 0, errors: 0 };
    src.on("tileloadstart", () => {
      this.tileStats.loading++;
      this.emitTiles();
    });
    src.on("tileloadend", () => {
      this.tileStats.loading--;
      this.tileStats.loaded++;
      this.emitTiles();
    });
    src.on("tileloaderror", () => {
      this.tileStats.loading--;
      this.tileStats.errors++;
      this.emitTiles();
    });

    if (this.tileLayer) this.map.removeLayer(this.tileLayer);
    this.tileLayer = new WebGLTileLayer({
      source: src,
      extent,
      preload: 3,
      cacheSize: 2048,
      style: {
        variables: { ...this.adjustments },
        brightness: ["var", "brightness"],
        contrast: ["var", "contrast"],
        saturation: ["var", "saturation"],
        gamma: ["var", "gamma"],
      },
    });
    this.map.getLayers().insertAt(0, this.tileLayer);

    const maxRes = levels[0].downsample * 8;
    const view = new View({
      projection,
      extent: [-W * 0.5, -H * 1.5, W * 1.5, H * 0.5],
      constrainOnlyCenter: true,
      minResolution: 0.125,
      maxResolution: maxRes,
      smoothResolutionConstraint: true,
      showFullExtent: true,
    });
    this.map.setView(view);
    view.fit(extent, { padding: FIT_PADDING });
    view.on(["change:resolution", "change:center", "change:rotation"], () => this.scheduleView());
    this.map.once("rendercomplete", () => this.scheduleView());
    this.scheduleView();

    this.select.getFeatures().clear();
    this.suppressFeatureEvents = true;
    this.source.clear();
    this.addGeoJSON(annotations.features, false);
    this.suppressFeatureEvents = false;
    this.emitFeatures();
    this.emit("selection", null);
  }

  private emitTiles() {
    this.emit("tiles", { ...this.tileStats, loading: Math.max(0, this.tileStats.loading) });
  }

  private scheduleView() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const v = this.viewState();
      if (v) this.emit("view", v);
    });
  }

  viewState(): ViewState | null {
    const view = this.map.getView();
    const size = this.map.getSize();
    if (!this.slide || !size) return null;
    const resolution = view.getResolution() ?? 1;
    const mpp = this.slide.mpp;
    const umPerScreenPx = mpp ? resolution * mpp : null;
    return {
      resolution,
      center: view.getCenter() as [number, number],
      extent: view.calculateExtent(size),
      magnification: umPerScreenPx ? 10 / umPerScreenPx : null,
      umPerScreenPx,
      rotation: view.getRotation(),
    };
  }

  // -------------------------------------------------------------- navigation
  fit() {
    if (!this.slide) return;
    this.map.getView().fit([0, -this.slide.height, this.slide.width, 0], { padding: FIT_PADDING, duration: 350 });
  }

  zoomBy(delta: number) {
    const view = this.map.getView();
    view.animate({ zoom: (view.getZoom() ?? 0) + delta, duration: 200 });
  }

  /** Equivalent objective magnification: 10x ~ 1 µm per screen pixel. */
  zoomToMagnification(mag: number) {
    if (!this.slide?.mpp) return;
    this.map.getView().animate({ resolution: 10 / (mag * this.slide.mpp), duration: 300 });
  }

  centerOn(x: number, y: number, animate = false) {
    const view = this.map.getView();
    if (animate) view.animate({ center: [x, -y], duration: 250 });
    else view.setCenter([x, -y]);
  }

  setRotation(deg: number) {
    this.map.getView().setRotation((deg * Math.PI) / 180);
  }

  setAdjustments(a: Adjustments) {
    this.adjustments = a;
    this.tileLayer?.updateStyleVariables({ ...a });
  }

  setAnnotationsVisible(v: boolean) {
    this.vectorLayer.setVisible(v);
  }

  setShowLabels(v: boolean) {
    this.showLabels = v;
    this.styleCache = {};
    this.vectorLayer.changed();
  }

  // ------------------------------------------------------------------ tools
  setActiveClass(c: AnnotationClass) {
    this.activeClass = c;
    if (this.draw) this.setTool(this.tool); // refresh sketch colour
  }

  setTool(tool: Tool) {
    this.tool = tool;
    if (this.draw) {
      this.map.removeInteraction(this.draw);
      this.draw = null;
    }
    const panning = tool === "pan";
    this.select.setActive(panning);
    this.translate.setActive(panning);
    this.modify.setActive(panning);
    if (panning) return;
    this.select.getFeatures().clear();
    this.emit("selection", null);

    const opts: ConstructorParameters<typeof Draw>[0] = {
      source: this.source,
      type: "Polygon",
      style: (f) => this.sketchStyle(f),
      stopClick: true,
    };
    switch (tool) {
      case "line":
        Object.assign(opts, { type: "LineString", maxPoints: 2 });
        break;
      case "polygon":
        break;
      case "freehand":
        Object.assign(opts, { freehand: true });
        break;
      case "rectangle":
        Object.assign(opts, { type: "Circle", geometryFunction: createBox(), freehand: true });
        break;
      case "ellipse":
        Object.assign(opts, { type: "Circle", geometryFunction: ellipseGeometry, freehand: true });
        break;
      case "point":
        Object.assign(opts, { type: "Point" });
        break;
    }
    this.draw = new Draw(opts);
    this.draw.on("drawend", (e) => {
      const id = newId();
      const count = this.source.getFeatures().filter((f) => f.get("kind") === tool).length + 1;
      e.feature.setId(id);
      e.feature.setProperties({
        kind: tool,
        name: `${KIND_LABEL[tool]} ${count}`,
        className: this.activeClass.name,
        color: this.activeClass.color,
        source: "manual",
        note: "",
        createdAt: Date.now(),
      });
      // emit after the source has the feature
      setTimeout(() => this.emit("drawn", id), 0);
    });
    this.map.addInteraction(this.draw);
  }

  cancelDrawing() {
    this.draw?.abortDrawing();
  }

  undoLastPoint() {
    this.draw?.removeLastPoint();
  }

  // ------------------------------------------------------------- features
  private feature(id: string) {
    return this.source.getFeatureById(id) as Feature<Geometry> | null;
  }

  rows(): AnnotationRow[] {
    const sp = (this.slide?.spacing_mm ?? null) as Spacing;
    return this.source
      .getFeatures()
      .map((f) => ({
        id: String(f.getId()),
        kind: f.get("kind") ?? "polygon",
        name: f.get("name") ?? "",
        className: f.get("className") ?? "Other",
        color: f.get("color") ?? "#5acce6",
        source: f.get("source") ?? "manual",
        note: f.get("note") ?? "",
        createdAt: f.get("createdAt") ?? 0,
        measurement: measure(f.getGeometry(), sp),
        bbox: f.getGeometry()!.getExtent(),
      }))
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  selectFeature(id: string | null, zoom = false) {
    const sel = this.select.getFeatures();
    sel.clear();
    if (!id) {
      this.emit("selection", null);
      return;
    }
    const f = this.feature(id);
    if (!f) return;
    if (this.tool !== "pan") this.setTool("pan");
    sel.push(f);
    this.emit("selection", id);
    if (zoom) this.zoomToFeature(id);
  }

  selectedId(): string | null {
    const f = this.select.getFeatures().item(0);
    return f ? String(f.getId()) : null;
  }

  zoomToFeature(id: string) {
    const f = this.feature(id);
    const geom = f?.getGeometry();
    if (!geom) return;
    const ext = geom.getExtent();
    if (geom instanceof Point) {
      this.map.getView().animate({ center: getCenter(ext), duration: 350 });
      return;
    }
    const pad = Math.max(getWidth(ext), getHeight(ext)) * 0.25 + 20;
    this.map.getView().fit([ext[0] - pad, ext[1] - pad, ext[2] + pad, ext[3] + pad], {
      duration: 400,
      maxZoom: 40,
    });
  }

  updateFeature(id: string, props: Partial<Pick<AnnotationRow, "name" | "className" | "color" | "note">>) {
    const f = this.feature(id);
    if (!f) return;
    f.setProperties(props);
  }

  deleteFeature(id: string) {
    const f = this.feature(id);
    if (!f) return;
    this.select.getFeatures().remove(f);
    this.source.removeFeature(f);
    this.emit("selection", this.selectedId());
  }

  clearAll() {
    this.select.getFeatures().clear();
    this.source.clear();
    this.emit("selection", null);
  }

  /** Bounding box of a feature in level-0 pixels [x, y, w, h]. */
  roiOf(id: string): number[] | null {
    const f = this.feature(id);
    const g = f?.getGeometry();
    if (!g || g instanceof Point) return null;
    const [minx, miny, maxx, maxy] = g.getExtent();
    return [Math.round(minx), Math.round(-maxy), Math.round(maxx - minx), Math.round(maxy - miny)];
  }

  visibleRoi(): number[] | null {
    const v = this.viewState();
    if (!v || !this.slide) return null;
    const [minx, miny, maxx, maxy] = v.extent;
    const x = Math.max(0, minx);
    const y = Math.max(0, -maxy);
    const x2 = Math.min(this.slide.width, maxx);
    const y2 = Math.min(this.slide.height, -miny);
    if (x2 <= x || y2 <= y) return null;
    return [Math.round(x), Math.round(y), Math.round(x2 - x), Math.round(y2 - y)];
  }

  // -------------------------------------------------------------- GeoJSON
  /** Export as GeoJSON in level-0 pixel coordinates, y down (QuPath compatible). */
  toGeoJSON(): FeatureCollection {
    const sp = (this.slide?.spacing_mm ?? null) as Spacing;
    const flip = (c: number[]) => [round2(c[0]), round2(-c[1])];
    const features: GeoJSONFeature[] = this.source.getFeatures().map((f) => {
      const g = f.getGeometry()!;
      let geometry: GeoJSONFeature["geometry"];
      if (g instanceof Point) geometry = { type: "Point", coordinates: flip(g.getCoordinates()) };
      else if (g instanceof LineString) geometry = { type: "LineString", coordinates: g.getCoordinates().map(flip) };
      else geometry = { type: "Polygon", coordinates: (g as Polygon).getCoordinates().map((r) => r.map(flip)) };
      const m = measure(g, sp);
      const color = f.get("color") ?? "#5acce6";
      return {
        type: "Feature",
        id: String(f.getId()),
        geometry,
        properties: {
          objectType: "annotation",
          kind: f.get("kind"),
          name: f.get("name"),
          note: f.get("note") || undefined,
          classification: { name: f.get("className"), color: hexToRgb(color) },
          color,
          source: f.get("source"),
          createdAt: f.get("createdAt"),
          measurements: m,
        },
      };
    });
    return {
      type: "FeatureCollection",
      features,
      properties: { slide: this.slide?.id, coordinate_system: "level-0 pixels, y down", pixel_spacing_mm: sp },
    };
  }

  addGeoJSON(features: GeoJSONFeature[], select = false): string[] {
    const ids: string[] = [];
    const toOl = (c: number[]) => [c[0], -c[1]];
    for (const gf of features) {
      const g = gf.geometry;
      let geom: Geometry | null = null;
      try {
        if (g.type === "Point") geom = new Point(toOl(g.coordinates as number[]));
        else if (g.type === "LineString") geom = new LineString((g.coordinates as number[][]).map(toOl));
        else if (g.type === "Polygon") geom = new Polygon((g.coordinates as number[][][]).map((r) => r.map(toOl)));
        else if (g.type === "MultiPolygon") {
          // split into separate polygons
          for (const poly of g.coordinates as number[][][][]) {
            ids.push(...this.addGeoJSON([{ ...gf, id: undefined, geometry: { type: "Polygon", coordinates: poly } }]));
          }
          continue;
        }
      } catch {
        geom = null;
      }
      if (!geom) continue;
      const p = gf.properties ?? {};
      const cls = p.classification ?? {};
      const clsColor = Array.isArray(cls.color) ? rgbToHex(cls.color) : cls.color;
      const f = new Feature(geom);
      const id = (gf.id as string) || p.id || newId();
      f.setId(this.feature(id) ? newId() : id);
      f.setProperties({
        kind: p.kind ?? (g.type === "LineString" ? "line" : g.type === "Point" ? "point" : "polygon"),
        name: p.name ?? cls.name ?? "Imported",
        className: cls.name ?? "Other",
        color: p.color ?? clsColor ?? CLASSES.find((c) => c.name === cls.name)?.color ?? "#5acce6",
        source: p.source ?? "import",
        note: p.note ?? "",
        createdAt: p.createdAt ?? Date.now(),
      });
      this.source.addFeature(f);
      ids.push(String(f.getId()));
    }
    if (select && ids.length === 1) this.selectFeature(ids[0], true);
    return ids;
  }

  // ---------------------------------------------------------------- styles
  private styleFor(f: FeatureLike, selected: boolean): Style[] {
    const color: string = f.get("color") ?? "#5acce6";
    const geom = f.getGeometry() as Geometry;
    const kind: string = f.get("kind") ?? "polygon";
    const styles: Style[] = [];
    const key = `${color}|${selected}|${kind}`;
    if (!this.styleCache[key]) {
      const width = selected ? 3 : 2;
      this.styleCache[key] = new Style({
        stroke: new Stroke({ color: selected ? "#ffffff" : color, width: width + 2 }),
        zIndex: selected ? 2 : 1,
      });
      this.styleCache[key + "inner"] = new Style({
        stroke: new Stroke({ color, width, lineDash: kind === "line" ? undefined : undefined }),
        fill: new Fill({ color: hexToRgba(color, selected ? 0.18 : 0.08) }),
        image: new CircleStyle({
          radius: selected ? 7 : 6,
          fill: new Fill({ color }),
          stroke: new Stroke({ color: "#ffffff", width: 2 }),
        }),
        zIndex: selected ? 2 : 1,
      });
    }
    if (kind !== "point") styles.push(this.styleCache[key]);
    styles.push(this.styleCache[key + "inner"]);

    if (geom instanceof LineString) {
      const coords = geom.getCoordinates();
      styles.push(
        new Style({
          geometry: new MultiPoint([coords[0], coords[coords.length - 1]]),
          image: new RegularShape({
            points: 2,
            radius: 7,
            stroke: new Stroke({ color, width: 2 }),
            rotation: Math.atan2(coords[coords.length - 1][1] - coords[0][1], coords[coords.length - 1][0] - coords[0][0]) * -1,
          }),
        }),
      );
    }
    if (selected && !(geom instanceof Point)) {
      const pts =
        geom instanceof Polygon ? geom.getCoordinates()[0] : geom instanceof LineString ? geom.getCoordinates() : [];
      if (pts.length && pts.length < 200) {
        styles.push(
          new Style({
            geometry: new MultiPoint(pts),
            image: new CircleStyle({ radius: 4, fill: new Fill({ color: "#ffffff" }), stroke: new Stroke({ color, width: 2 }) }),
            zIndex: 3,
          }),
        );
      }
    }
    if (this.showLabels || selected) {
      const sp = (this.slide?.spacing_mm ?? null) as Spacing;
      const m = measurementLabel(measure(geom, sp));
      const name: string = f.get("name") ?? "";
      const text = kind === "line" ? m : m ? `${name}\n${m}` : name;
      if (text) {
        styles.push(
          new Style({
            text: new Text({
              text,
              font: "600 12px Inter, system-ui, sans-serif",
              fill: new Fill({ color: "#ffffff" }),
              backgroundFill: new Fill({ color: "rgba(9,12,41,0.78)" }),
              backgroundStroke: new Stroke({ color, width: 1 }),
              padding: [3, 6, 3, 6],
              offsetY: geom instanceof Point ? -22 : kind === "line" ? -16 : 0,
              overflow: true,
              placement: "point",
            }),
            geometry:
              geom instanceof Polygon
                ? new Point(geom.getInteriorPoint().getCoordinates().slice(0, 2))
                : geom instanceof LineString
                  ? new Point(geom.getCoordinateAt(0.5))
                  : geom,
            zIndex: 4,
          }),
        );
      }
    }
    return styles;
  }

  private sketchStyle(f: FeatureLike): Style[] {
    const color = this.activeClass.color;
    const geom = f.getGeometry() as Geometry;
    if (geom instanceof Point) {
      return [
        new Style({
          image: new CircleStyle({ radius: 5, fill: new Fill({ color }), stroke: new Stroke({ color: "#fff", width: 1.5 }) }),
        }),
      ];
    }
    const styles = [
      new Style({
        stroke: new Stroke({ color, width: 2, lineDash: [6, 5] }),
        fill: new Fill({ color: hexToRgba(color, 0.12) }),
      }),
    ];
    const label = measurementLabel(measure(geom, (this.slide?.spacing_mm ?? null) as Spacing));
    if (label && (geom instanceof LineString || geom instanceof Polygon)) {
      styles.push(
        new Style({
          text: new Text({
            text: label,
            font: "700 13px Inter, system-ui, sans-serif",
            fill: new Fill({ color: "#fff" }),
            backgroundFill: new Fill({ color: hexToRgba("#090c29", 0.85) }),
            backgroundStroke: new Stroke({ color, width: 1 }),
            padding: [4, 7, 4, 7],
            offsetY: -18,
          }),
          geometry:
            geom instanceof LineString
              ? new Point(geom.getLastCoordinate())
              : new Point(geom.getInteriorPoint().getCoordinates().slice(0, 2)),
        }),
      );
    }
    return styles;
  }

  destroy() {
    this.map.setTarget(undefined);
  }
}

const FIT_PADDING = [24, 260, 24, 24]; // keep the slide clear of the minimap

const round2 = (v: number) => Math.round(v * 100) / 100;

function hexToRgb(hex: string): number[] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(c: number[]): string {
  return "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
}
