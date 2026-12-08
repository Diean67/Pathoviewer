import type { Adjustments } from "../viewer/controller";

interface Props {
  value: Adjustments;
  onChange: (a: Adjustments) => void;
  rotation: number;
  setRotation: (deg: number) => void;
}

const DEFAULT: Adjustments = { brightness: 0, contrast: 0, saturation: 0, gamma: 1 };

export function AdjustPanel({ value, onChange, rotation, setRotation }: Props) {
  const slider = (key: keyof Adjustments, label: string, min: number, max: number, step: number) => (
    <label className="slider" key={key}>
      <span>
        {label}
        <b>{value[key].toFixed(2)}</b>
      </span>
      <input type="range" min={min} max={max} step={step} value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: Number(e.target.value) })} />
    </label>
  );
  return (
    <div className="panel-body">
      <p className="hint">Applied on the GPU by the WebGL tile layer, so changes are instant and tiles are not re-fetched.</p>
      {slider("brightness", "Brightness", -0.5, 0.5, 0.01)}
      {slider("contrast", "Contrast", -0.5, 0.8, 0.01)}
      {slider("saturation", "Saturation", -1, 1, 0.01)}
      {slider("gamma", "Gamma", 0.3, 2.5, 0.01)}
      <label className="slider">
        <span>
          Rotation<b>{rotation}°</b>
        </span>
        <input type="range" min={-180} max={180} step={1} value={rotation} onChange={(e) => setRotation(Number(e.target.value))} />
      </label>
      <button className="btn" onClick={() => (onChange(DEFAULT), setRotation(0))} data-tip="Reset image">
        Reset
      </button>
    </div>
  );
}
