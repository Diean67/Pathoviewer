import type { ViewState } from "../viewer/controller";

const NICE = [1, 2, 5];

export function ScaleBar({ view }: { view: ViewState | null }) {
  if (!view?.umPerScreenPx) return null;
  const target = 120 * view.umPerScreenPx; // µm covered by ~120 px
  const pow = Math.pow(10, Math.floor(Math.log10(target)));
  let um = pow;
  for (const n of NICE) if (n * pow <= target) um = n * pow;
  const px = um / view.umPerScreenPx;
  const label = um >= 1000 ? `${um / 1000} mm` : `${um} µm`;
  return (
    <div className="scalebar">
      <div className="scalebar-bar" style={{ width: px }} />
      <span>{label}</span>
    </div>
  );
}
