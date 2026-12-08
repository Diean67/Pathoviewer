import { useRef } from "react";
import type { FeatureCollection } from "../api";
import { fmtArea, fmtLength } from "../viewer/measure";
import { CLASSES, type AnnotationRow, type ViewerController } from "../viewer/controller";
import { Icons } from "./icons";

interface Props {
  rows: AnnotationRow[];
  selected: string | null;
  ctrl: ViewerController | null;
  slideId: string | null;
  saveState: "idle" | "saving" | "saved" | "error";
  showLabels: boolean;
  setShowLabels: (v: boolean) => void;
  visible: boolean;
  setVisible: (v: boolean) => void;
}

function download(name: string, data: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function AnnotationPanel({ rows, selected, ctrl, slideId, saveState, showLabels, setShowLabels, visible, setVisible }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const sel = rows.find((r) => r.id === selected) ?? null;

  const exportGeoJSON = () => {
    if (!ctrl || !slideId) return;
    download(`${slideId}.annotations.geojson`, JSON.stringify(ctrl.toGeoJSON(), null, 2), "application/geo+json");
  };
  const exportCSV = () => {
    if (!slideId) return;
    const head = ["id", "name", "class", "type", "length_mm", "area_mm2", "perimeter_mm", "bbox_x", "bbox_y", "bbox_w", "bbox_h", "note"];
    const lines = rows.map((r) => {
      const [minx, miny, maxx, maxy] = r.bbox;
      return [r.id, r.name, r.className, r.kind, r.measurement.length_mm ?? "", r.measurement.area_mm2 ?? "",
        r.measurement.perimeter_mm ?? "", Math.round(minx), Math.round(-maxy), Math.round(maxx - minx), Math.round(maxy - miny), r.note]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",");
    });
    download(`${slideId}.measurements.csv`, [head.join(","), ...lines].join("\n"), "text/csv");
  };
  const importFile = async (f: File) => {
    try {
      const fc = JSON.parse(await f.text()) as FeatureCollection | FeatureCollection["features"];
      const feats = Array.isArray(fc) ? fc : fc.features;
      ctrl?.addGeoJSON(feats ?? []);
    } catch (e) {
      alert(`Could not import: ${(e as Error).message}`);
    }
  };

  const groups = CLASSES.map((c) => ({ ...c, n: rows.filter((r) => r.className === c.name).length })).filter((g) => g.n);
  const totalArea = rows.reduce((s, r) => s + (r.measurement.area_mm2 ?? 0), 0);

  return (
    <div className="panel-body">
      <div className="row-between">
        <div className="save-state" data-state={saveState}>
          {saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved to S3" : saveState === "error" ? "Save failed" : "Autosave on"}
        </div>
        <div className="btn-row">
          <button className="icon-btn sm" data-tip={visible ? "Hide annotations" : "Show annotations"} onClick={() => setVisible(!visible)}>
            {visible ? <Icons.eye /> : <Icons.eyeOff />}
          </button>
          <button className={`icon-btn sm ${showLabels ? "on" : ""}`} data-tip={showLabels ? "Hide labels" : "Show labels"} onClick={() => setShowLabels(!showLabels)}>
            <Icons.tag />
          </button>
        </div>
      </div>

      {groups.length > 0 && (
        <div className="class-summary">
          {groups.map((g) => (
            <span key={g.name} className="pill" style={{ ["--c" as string]: g.color }}>
              <span className="dot" />
              {g.name} · {g.n}
            </span>
          ))}
          {totalArea > 0 && <span className="pill plain">Σ area {fmtArea(totalArea)}</span>}
        </div>
      )}

      {rows.length === 0 ? (
        <div className="empty">
          <p>No annotations yet.</p>
          <p className="dim">
            Pick a tool above, e.g. <b>L</b> for a ruler or <b>P</b> for a polygon. Shapes save automatically.
          </p>
        </div>
      ) : (
        <ul className="ann-list">
          {rows.map((r) => (
            <li
              key={r.id}
              className={`ann-item ${r.id === selected ? "selected" : ""}`}
              onClick={() => ctrl?.selectFeature(r.id)}
              onDoubleClick={() => ctrl?.zoomToFeature(r.id)}
            >
              <span className="swatch" style={{ background: r.color }} />
              <div className="ann-main">
                <div className="ann-name">
                  {r.name}
                  {r.source !== "manual" && <span className="tag">{r.source}</span>}
                </div>
                <div className="ann-sub">
                  {r.className}
                  {r.measurement.length_mm !== undefined || r.measurement.length_px !== undefined
                    ? ` · ${fmtLength(r.measurement.length_mm, r.measurement.length_px)}`
                    : r.measurement.area_mm2 !== undefined || r.measurement.area_px !== undefined
                      ? ` · ${fmtArea(r.measurement.area_mm2, r.measurement.area_px)}`
                      : ""}
                </div>
              </div>
              <button className="icon-btn xs" data-tip="Zoom to" onClick={(e) => (e.stopPropagation(), ctrl?.zoomToFeature(r.id))}>
                <Icons.target />
              </button>
              <button className="icon-btn xs danger" data-tip="Delete" onClick={(e) => (e.stopPropagation(), ctrl?.deleteFeature(r.id))}>
                <Icons.trash />
              </button>
            </li>
          ))}
        </ul>
      )}

      {sel && ctrl && (
        <div className="editor" key={sel.id}>
          <div className="editor-title">Edit annotation</div>
          <label>
            Name
            <input defaultValue={sel.name} onChange={(e) => ctrl.updateFeature(sel.id, { name: e.target.value })} />
          </label>
          <label>
            Class
            <select
              value={sel.className}
              onChange={(e) => {
                const c = CLASSES.find((c) => c.name === e.target.value)!;
                ctrl.updateFeature(sel.id, { className: c.name, color: c.color });
              }}
            >
              {CLASSES.map((c) => (
                <option key={c.name}>{c.name}</option>
              ))}
            </select>
          </label>
          <label>
            Note
            <textarea rows={2} defaultValue={sel.note} placeholder="Free text, e.g. finding or question"
              onChange={(e) => ctrl.updateFeature(sel.id, { note: e.target.value })} />
          </label>
          <dl className="measure-grid">
            {sel.measurement.length_mm !== undefined && (<><dt>Length</dt><dd>{fmtLength(sel.measurement.length_mm)}</dd></>)}
            {sel.measurement.area_mm2 !== undefined && (<><dt>Area</dt><dd>{fmtArea(sel.measurement.area_mm2)}</dd></>)}
            {sel.measurement.perimeter_mm !== undefined && (<><dt>Perimeter</dt><dd>{fmtLength(sel.measurement.perimeter_mm)}</dd></>)}
            <dt>Bounds</dt>
            <dd>
              {Math.round(sel.bbox[2] - sel.bbox[0]).toLocaleString()} × {Math.round(sel.bbox[3] - sel.bbox[1]).toLocaleString()} px
            </dd>
          </dl>
          <p className="hint">Drag the shape to move it, drag a vertex to reshape it. Delete removes it.</p>
        </div>
      )}

      <div className="export-row">
        <button className="btn" onClick={exportGeoJSON} disabled={!rows.length} data-tip="Export GeoJSON">
          <Icons.download /> GeoJSON
        </button>
        <button className="btn" onClick={exportCSV} disabled={!rows.length} data-tip="Export CSV">
          <Icons.download /> CSV
        </button>
        <button className="btn" onClick={() => fileRef.current?.click()} disabled={!ctrl || !slideId} data-tip="Import GeoJSON">
          <Icons.upload /> Import
        </button>
        <input ref={fileRef} type="file" accept=".json,.geojson" hidden
          onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0]).then(() => (e.target.value = ""))} />
      </div>
    </div>
  );
}
