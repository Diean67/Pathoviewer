import { api, type SlideInfo } from "../api";

const LABELS: Record<string, string> = {
  manufacturer: "Scanner",
  model: "Model",
  software: "Software",
  study_date: "Study date",
  study_description: "Study",
  series_description: "Series",
  container_id: "Container ID",
  specimen: "Specimen",
  focus_method: "Focus",
  optical_paths: "Optical paths",
  focal_planes: "Focal planes",
  patient_id: "Patient ID",
};

export function InfoPanel({ slide }: { slide: SlideInfo }) {
  const md = slide.metadata;
  return (
    <div className="panel-body">
      <div className="assoc-row">
        {slide.associated.includes("label") && (
          <figure>
            <img src={api.imageUrl(slide.id, "label")} alt="label" />
            <figcaption>Label</figcaption>
          </figure>
        )}
        {slide.associated.includes("overview") && (
          <figure>
            <img src={api.imageUrl(slide.id, "overview")} alt="overview" />
            <figcaption>Macro</figcaption>
          </figure>
        )}
      </div>
      <dl className="kv">
        <dt>Dimensions</dt>
        <dd>{slide.width.toLocaleString()} × {slide.height.toLocaleString()} px</dd>
        <dt>Pixel spacing</dt>
        <dd>{slide.mpp ? `${slide.mpp.toFixed(4)} µm/px` : "unknown (measurements in px)"}</dd>
        <dt>Equivalent mag.</dt>
        <dd>{slide.objective_power ? `${slide.objective_power}×` : "–"}</dd>
        <dt>Physical size</dt>
        <dd>
          {slide.spacing_mm
            ? `${(slide.width * slide.spacing_mm[1]).toFixed(1)} × ${(slide.height * slide.spacing_mm[0]).toFixed(1)} mm`
            : "–"}
        </dd>
        {Object.entries(md)
          .filter(([k]) => LABELS[k])
          .map(([k, v]) => (
            <div key={k} className="kv-pair">
              <dt>{LABELS[k]}</dt>
              <dd>{String(v)}</dd>
            </div>
          ))}
      </dl>
      <div className="section-title">Pyramid ({slide.levels.length} levels, indexed in {slide.index_seconds}s)</div>
      <table className="levels">
        <thead>
          <tr>
            <th>#</th>
            <th>Size</th>
            <th>↓</th>
            <th>Tiles</th>
            <th>Codec</th>
          </tr>
        </thead>
        <tbody>
          {slide.levels.map((l) => (
            <tr key={l.index}>
              <td>{l.index}</td>
              <td>{l.width.toLocaleString()}×{l.height.toLocaleString()}</td>
              <td>{l.downsample < 10 ? l.downsample.toFixed(1) : Math.round(l.downsample)}</td>
              <td>{l.tile_count.toLocaleString()}</td>
              <td>
                <span className={`codec ${l.passthrough ? "fast" : ""}`}>
                  {l.transfer_syntax.replace(/ Image Compression| \(Process 1\)|Baseline /g, "").trim()}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">
        <span className="codec fast">green</span> levels stream JPEG frames straight from S3 with one ranged GET per tile,
        no decoding on the server.
      </p>
    </div>
  );
}
