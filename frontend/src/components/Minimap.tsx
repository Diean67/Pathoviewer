import { useRef } from "react";
import { api, type SlideInfo } from "../api";
import type { ViewerController, ViewState } from "../viewer/controller";

interface Props {
  slide: SlideInfo;
  view: ViewState | null;
  ctrl: ViewerController;
}

/** Overview of the whole slide with the current viewport; click or drag to navigate. */
export function Minimap({ slide, view, ctrl }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const W = 220;
  const H = Math.round((W * slide.height) / slide.width);
  const scale = W / slide.width;

  let rect: { left: number; top: number; width: number; height: number } | null = null;
  if (view) {
    const [minx, miny, maxx, maxy] = view.extent;
    const left = Math.max(-2, minx * scale);
    const top = Math.max(-2, -maxy * scale);
    const right = Math.min(W + 2, maxx * scale);
    const bottom = Math.min(H + 2, -miny * scale);
    rect = { left, top, width: Math.max(4, right - left), height: Math.max(4, bottom - top) };
  }

  const move = (e: React.PointerEvent) => {
    const box = ref.current!.getBoundingClientRect();
    const x = ((e.clientX - box.left) / W) * slide.width;
    const y = ((e.clientY - box.top) / H) * slide.height;
    ctrl.centerOn(x, y, !dragging.current);
  };

  return (
    <div className="minimap" style={{ width: W, height: H }}>
      <div
        ref={ref}
        className="minimap-inner"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          move(e);
          dragging.current = true;
        }}
        onPointerMove={(e) => dragging.current && move(e)}
        onPointerUp={() => (dragging.current = false)}
      >
        <img src={api.imageUrl(slide.id, "thumbnail")} alt="overview" draggable={false} />
        {rect && <div className="minimap-rect" style={rect} />}
      </div>
    </div>
  );
}
