import { useEffect, useRef, useState } from "react";

/**
 * One app-wide hover tooltip. Any element with `data-tip="Name"` shows that
 * short name when hovered (or keyboard-focused). Rendered at the top level,
 * so it is never clipped by sidebars or the map.
 */
export function Tooltip() {
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const timer = useRef<number>();
  const current = useRef<Element | null>(null);

  useEffect(() => {
    const show = (el: HTMLElement) => {
      const text = el.dataset.tip;
      if (!text) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 44;
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + 8 : r.top - 8, below });
    };
    const enter = (target: EventTarget | null, delay: number) => {
      const el = (target as Element | null)?.closest?.("[data-tip]") as HTMLElement | null;
      if (el === current.current) return;
      current.current = el;
      window.clearTimeout(timer.current);
      if (!el) return setTip(null);
      timer.current = window.setTimeout(() => show(el), delay);
    };
    const hide = () => {
      current.current = null;
      window.clearTimeout(timer.current);
      setTip(null);
    };
    const onOver = (e: PointerEvent) => enter(e.target, 300);
    const onFocus = (e: FocusEvent) => (e.target as HTMLElement).matches?.(":focus-visible") && enter(e.target, 0);
    window.addEventListener("pointerover", onOver);
    window.addEventListener("focusin", onFocus);
    window.addEventListener("focusout", hide);
    window.addEventListener("pointerdown", hide);
    window.addEventListener("wheel", hide, { passive: true });
    window.addEventListener("blur", hide);
    return () => {
      window.removeEventListener("pointerover", onOver);
      window.removeEventListener("focusin", onFocus);
      window.removeEventListener("focusout", hide);
      window.removeEventListener("pointerdown", hide);
      window.removeEventListener("wheel", hide);
      window.removeEventListener("blur", hide);
      window.clearTimeout(timer.current);
    };
  }, []);

  if (!tip) return null;
  // keep the bubble inside the window
  const x = Math.min(Math.max(tip.x, 70), window.innerWidth - 70);
  return (
    <div className={`tooltip ${tip.below ? "below" : ""}`} style={{ left: x, top: tip.y }} role="tooltip">
      {tip.text}
    </div>
  );
}
