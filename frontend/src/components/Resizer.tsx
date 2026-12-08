import { useEffect, useState } from "react";

/** Panel width in px, remembered across reloads. */
export function useStoredWidth(key: string, initial: number) {
  const [w, setW] = useState(() => Number(localStorage.getItem(key)) || initial);
  useEffect(() => localStorage.setItem(key, String(w)), [key, w]);
  return [w, setW] as const;
}

interface Props {
  side: "left" | "right";
  width: number;
  setWidth: (w: number) => void;
  initial: number;
  min: number;
  max: number;
  label: string;
}

/** Drag handle on a sidebar's inner edge. Keyboard: arrows resize, Home resets; double-click resets. */
export function Resizer({ side, width, setWidth, initial, min, max, label }: Props) {
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, min), Math.max(min, max)));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX, w0 = width;
    const move = (ev: PointerEvent) => setWidth(clamp(w0 + (side === "left" ? 1 : -1) * (ev.clientX - x0)));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    document.body.classList.add("resizing");
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const grow = side === "left" ? "ArrowRight" : "ArrowLeft";
    const shrink = side === "left" ? "ArrowLeft" : "ArrowRight";
    const step = e.shiftKey ? 96 : 24;
    if (e.key === grow) setWidth(clamp(width + step));
    else if (e.key === shrink) setWidth(clamp(width - step));
    else if (e.key === "Home") setWidth(initial);
    else if (e.key === "End") setWidth(clamp(max));
    else return;
    e.preventDefault();
  };

  return (
    <div
      className={`resizer ${side}`}
      style={side === "left" ? { left: width - 3 } : { right: width - 3 }}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-tip={`${label} (drag, double-click to reset)`}
      onPointerDown={onPointerDown}
      onDoubleClick={() => setWidth(initial)}
      onKeyDown={onKeyDown}
    />
  );
}
