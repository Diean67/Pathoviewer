import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type SlideInfo, type SlideListItem } from "./api";
import {
  CLASSES,
  ViewerController,
  type Adjustments,
  type AnnotationClass,
  type AnnotationRow,
  type Tool,
  type ViewState,
} from "./viewer/controller";
import { SlideList } from "./components/SlideList";
import { Toolbar, TOOL_KEYS } from "./components/Toolbar";
import { Minimap } from "./components/Minimap";
import { ScaleBar } from "./components/ScaleBar";
import { AnnotationPanel } from "./components/AnnotationPanel";
import { InfoPanel } from "./components/InfoPanel";
import { AIPanel } from "./components/AIPanel";
import { AdjustPanel } from "./components/AdjustPanel";
import { Resizer, useStoredWidth } from "./components/Resizer";
import { Icons } from "./components/icons";
import { Tooltip } from "./components/Tooltip";

type Tab = "annotations" | "info" | "ai" | "image";
const MAGS = [1.25, 2.5, 5, 10, 20, 40];

const slideFromHash = () => decodeURIComponent(location.hash.match(/^#\/slide\/(.+)$/)?.[1] ?? "") || null;

const LEFT_W = 268;
const RIGHT_W = 340;
const MIN_VIEWER = 240; // the slide viewer always keeps at least this much width

export default function App() {
  const mapEl = useRef<HTMLDivElement>(null);
  const [ctrl, setCtrl] = useState<ViewerController | null>(null);
  const [slides, setSlides] = useState<SlideListItem[]>([]);
  const [listError, setListError] = useState<string | null>(null);
  const [slide, setSlide] = useState<SlideInfo | null>(null);
  const [loadingSlide, setLoadingSlide] = useState<string | null>(null);
  const [rows, setRows] = useState<AnnotationRow[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setToolState] = useState<Tool>("pan");
  const [activeClass, setActiveClassState] = useState<AnnotationClass>(CLASSES[0]);
  const [view, setView] = useState<ViewState | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  const [tiles, setTiles] = useState({ loading: 0, loaded: 0, errors: 0 });
  const [tab, setTab] = useState<Tab>("annotations");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [showLabels, setShowLabelsState] = useState(true);
  const [annVisible, setAnnVisibleState] = useState(true);
  const [adjust, setAdjust] = useState<Adjustments>({ brightness: 0, contrast: 0, saturation: 0, gamma: 1 });
  const [rotation, setRotationState] = useState(0);
  const [leftOpen, setLeftOpen] = useState(true);
  const [leftW, setLeftW] = useStoredWidth("pv.leftWidth", LEFT_W);
  const [rightW, setRightW] = useStoredWidth("pv.rightWidth", RIGHT_W);
  const [winW, setWinW] = useState(window.innerWidth);
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [showHelp, setShowHelp] = useState(false);
  const saveTimer = useRef<number>();
  const loadedFor = useRef<string | null>(null);

  // ------------------------------------------------------------ map setup
  useEffect(() => {
    const c = new ViewerController(mapEl.current!);
    const offs = [
      c.on("view", setView),
      c.on("pointer", setPointer),
      c.on("tiles", setTiles),
      c.on("selection", setSelected),
      c.on("drawn", (id) => c.selectFeature(id)),
    ];
    setCtrl(c);
    return () => {
      offs.forEach((o) => o());
      c.destroy();
    };
  }, []);

  // ------------------------------------------------------------ slides list
  const refreshSlides = useCallback(() => {
    api
      .slides()
      .then((s) => {
        setSlides(s);
        setListError(null);
      })
      .catch((e) => setListError(`Backend not reachable: ${e.message}`));
  }, []);

  // poll only while slides are still indexing; stop once everything is ready
  const allReady = slides.length > 0 && slides.every((s) => s.status.state === "ready" || s.status.state === "error");

  useEffect(() => {
    refreshSlides();
  }, [refreshSlides]);

  useEffect(() => {
    if (allReady) return;
    const t = window.setInterval(refreshSlides, 4000);
    return () => window.clearInterval(t);
  }, [allReady, refreshSlides]);

  // ---------------------------------------------------------- open a slide
  const openSlide = useCallback(
    async (id: string) => {
      if (!ctrl) return;
      setLoadingSlide(id);
      try {
        const [info, fc] = await Promise.all([api.slide(id), api.annotations(id)]);
        loadedFor.current = null;
        ctrl.open(info, fc);
        loadedFor.current = id;
        setSlide(info);
        setSaveState("idle");
        if (slideFromHash() !== id) history.replaceState(null, "", `#/slide/${encodeURIComponent(id)}`);
        document.title = `${id} · PathoViewer`;
      } catch (e) {
        alert(`Could not open ${id}: ${(e as Error).message}`);
      } finally {
        setLoadingSlide(null);
      }
    },
    [ctrl],
  );

  // open from URL hash, or the first slide
  useEffect(() => {
    if (!ctrl || slide || loadingSlide || !slides.length) return;
    const wanted = slideFromHash();
    const pick = slides.find((s) => s.id === wanted) ?? slides.find((s) => s.status.state === "ready");
    if (pick) openSlide(pick.id);
  }, [ctrl, slides, slide, loadingSlide, openSlide]);

  // -------------------------------------------------- annotations + autosave
  useEffect(() => {
    if (!ctrl) return;
    return ctrl.on("features", (r) => {
      setRows(r);
      const sid = loadedFor.current;
      if (!sid) return;
      window.clearTimeout(saveTimer.current);
      setSaveState("saving");
      saveTimer.current = window.setTimeout(() => {
        api
          .saveAnnotations(sid, ctrl.toGeoJSON())
          .then(() => setSaveState("saved"))
          .catch(() => setSaveState("error"));
      }, 600);
    });
  }, [ctrl]);

  // ---------------------------------------------------------------- tools
  const setTool = useCallback(
    (t: Tool) => {
      setToolState(t);
      ctrl?.setTool(t);
    },
    [ctrl],
  );
  const setActiveClass = useCallback(
    (c: AnnotationClass) => {
      setActiveClassState(c);
      ctrl?.setActiveClass(c);
    },
    [ctrl],
  );
  const setShowLabels = (v: boolean) => (setShowLabelsState(v), ctrl?.setShowLabels(v));
  const setAnnVisible = (v: boolean) => (setAnnVisibleState(v), ctrl?.setAnnotationsVisible(v));
  const onAdjust = (a: Adjustments) => (setAdjust(a), ctrl?.setAdjustments(a));
  const setRotation = (d: number) => (setRotationState(d), ctrl?.setRotation(d));

  // ------------------------------------------------------------- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !ctrl || !slide) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (TOOL_KEYS[k]) return setTool(TOOL_KEYS[k]);
      if (k >= "1" && k <= "6") return setActiveClass(CLASSES[Number(k) - 1]);
      if (k === "escape") {
        ctrl.cancelDrawing();
        if (tool !== "pan") setTool("pan");
        else ctrl.selectFeature(null);
        return;
      }
      if ((k === "delete" || k === "backspace") && tool !== "pan") return ctrl.undoLastPoint();
      if ((k === "delete" || k === "backspace") && selected) return ctrl.deleteFeature(selected);
      if (k === "+" || k === "=") return ctrl.zoomBy(1);
      if (k === "-") return ctrl.zoomBy(-1);
      if (k === "0") return ctrl.fit();
      if (k === "h") return setAnnVisible(!annVisible);
      if (k === "?") return setShowHelp((s) => !s);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const selectedRow = useMemo(() => rows.find((r) => r.id === selected) ?? null, [rows, selected]);
  const mag = view?.magnification;

  return (
    <div className={`app ${leftOpen ? "" : "left-collapsed"}`}
      style={{ "--left-w": `${leftW}px`, "--right-w": `${rightW}px` } as React.CSSProperties}>
      <header className="topbar">
        <div className="brand">
          <button className="icon-btn" data-tip={leftOpen ? "Hide slide list" : "Show slide list"} onClick={() => setLeftOpen((o) => !o)}>
            <Icons.sidebar />
          </button>
          <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
            <circle cx="16" cy="16" r="11" fill="none" stroke="#5acce6" strokeWidth="2.5" />
            <circle cx="12.5" cy="13.5" r="2.6" fill="#e879f9" />
            <circle cx="19.5" cy="18.5" r="2" fill="#e879f9" />
            <circle cx="18.5" cy="11.5" r="1.4" fill="#e879f9" />
          </svg>
          <span className="brand-name">
            Patho<b>Viewer</b>
          </span>
          {slide && <span className="slide-title">{slide.id}</span>}
        </div>
        <Toolbar tool={tool} setTool={setTool} activeClass={activeClass} setActiveClass={setActiveClass} disabled={!slide} />
        <div className="top-right">
          <button className="icon-btn" data-tip="Keyboard shortcuts" onClick={() => setShowHelp((s) => !s)}>
            <Icons.keyboard />
          </button>
        </div>
      </header>

      {leftOpen && (
        <SlideList
          slides={slides}
          current={slide?.id ?? loadingSlide}
          onOpen={openSlide}
          error={listError}
          onRescan={() => api.rescan().then(refreshSlides)}
        />
      )}

      {leftOpen && (
        <Resizer side="left" width={leftW} setWidth={setLeftW} initial={LEFT_W} min={200}
          max={winW - rightW - MIN_VIEWER} label="Resize slide list" />
      )}
      <Resizer side="right" width={rightW} setWidth={setRightW} initial={RIGHT_W} min={280}
        max={winW - (leftOpen ? leftW : 0) - MIN_VIEWER} label="Resize side panel" />

      <main className="viewport">
        <div ref={mapEl} className="map" />
        {tiles.loading > 0 && <div className="loadbar" />}
        {!slide && (
          <div className="splash">
            {loadingSlide ? (
              <>
                <span className="spinner big" /> Opening {loadingSlide}…
              </>
            ) : listError ? (
              listError
            ) : allReady || slides.length ? (
              "Pick a slide on the left"
            ) : (
              <>
                <span className="spinner big" /> Waiting for slides in the bucket…
              </>
            )}
          </div>
        )}
        {slide && (
          <>
            <div className="mag-bar">
              <span className="mag-now">{mag ? `${mag >= 10 ? mag.toFixed(0) : mag.toFixed(1)}×` : "–"}</span>
              {MAGS.map((m) => (
                <button key={m} className={`mag-btn ${mag && Math.abs(mag - m) / m < 0.08 ? "active" : ""}`} data-tip={`Zoom to ${m}×`}
                  onClick={() => ctrl?.zoomToMagnification(m)} disabled={!slide.mpp}>
                  {m}×
                </button>
              ))}
            </div>
            <div className="zoom-ctrls">
              <button className="icon-btn" data-tip="Zoom in" onClick={() => ctrl?.zoomBy(1)}><Icons.plus /></button>
              <button className="icon-btn" data-tip="Zoom out" onClick={() => ctrl?.zoomBy(-1)}><Icons.minus /></button>
              <button className="icon-btn" data-tip="Fit to screen" onClick={() => ctrl?.fit()}><Icons.fit /></button>
            </div>
            {ctrl && <Minimap slide={slide} view={view} ctrl={ctrl} />}
            <ScaleBar view={view} />
            {tool !== "pan" && (
              <div className="tool-hint">
                {tool === "line" && "Click start and end point to measure a length"}
                {tool === "polygon" && "Click to add points, double-click to finish · Backspace removes last point"}
                {tool === "freehand" && "Press and drag to draw an outline"}
                {(tool === "rectangle" || tool === "ellipse") && "Press and drag to draw"}
                {tool === "point" && "Click to place a marker"}
                <span className="dim"> · Esc to stop</span>
              </div>
            )}
          </>
        )}
        {showHelp && (
          <div className="help" onClick={() => setShowHelp(false)}>
            <div className="help-card" onClick={(e) => e.stopPropagation()}>
              <h3>Keyboard shortcuts</h3>
              <dl>
                <dt>V</dt><dd>Pan / select (drag selected shapes or vertices to edit)</dd>
                <dt>L</dt><dd>Ruler</dd>
                <dt>P · F</dt><dd>Polygon · Freehand</dd>
                <dt>R · E</dt><dd>Rectangle · Ellipse</dd>
                <dt>M</dt><dd>Marker</dd>
                <dt>1–6</dt><dd>Annotation class</dd>
                <dt>+ / − / 0</dt><dd>Zoom in / out / fit</dd>
                <dt>Shift + drag</dt><dd>Zoom to box</dd>
                <dt>Del</dt><dd>Delete selected (or last point while drawing)</dd>
                <dt>H</dt><dd>Hide / show annotations</dd>
                <dt>Esc</dt><dd>Stop drawing / clear selection</dd>
              </dl>
            </div>
          </div>
        )}
      </main>

      <aside className="sidebar right">
        <nav className="tabs">
          {([
            ["annotations", "Annotations", Icons.list, "Annotations"],
            ["info", "Slide", Icons.info, "Slide info"],
            ["ai", "AI", Icons.sparkles, "AI tools"],
            ["image", "Image", Icons.sliders, "Image settings"],
          ] as const).map(([id, label, Icon, tipText]) => (
            <button key={id} className={`tab ${tab === id ? "active" : ""}`} onClick={() => setTab(id)} data-tip={tipText}>
              <Icon />
              <span>{label}</span>
              {id === "annotations" && rows.length > 0 && <span className="badge">{rows.length}</span>}
            </button>
          ))}
        </nav>
        {tab === "annotations" && (
          <AnnotationPanel rows={rows} selected={selected} ctrl={ctrl} slideId={slide?.id ?? null} saveState={saveState}
            showLabels={showLabels} setShowLabels={setShowLabels} visible={annVisible} setVisible={setAnnVisible} />
        )}
        {tab === "info" && slide && <InfoPanel slide={slide} />}
        {tab === "ai" && <AIPanel ctrl={ctrl} slideId={slide?.id ?? null} selected={selectedRow} />}
        {tab === "image" && <AdjustPanel value={adjust} onChange={onAdjust} rotation={rotation} setRotation={setRotation} />}
      </aside>

      <Tooltip />

      <footer className="statusbar">
        <span>
          {pointer
            ? `x ${Math.round(pointer.x).toLocaleString()}  y ${Math.round(pointer.y).toLocaleString()} px` +
              (slide?.spacing_mm
                ? `  ·  ${(pointer.x * slide.spacing_mm[1]).toFixed(3)}, ${(pointer.y * slide.spacing_mm[0]).toFixed(3)} mm`
                : "")
            : "—"}
        </span>
        <span className="grow" />
        {view && <span>{view.umPerScreenPx ? `${view.umPerScreenPx.toFixed(3)} µm/px` : `res ${view.resolution.toFixed(2)}`}</span>}
        <span className={tiles.loading ? "busy" : ""}>
          tiles {tiles.loaded.toLocaleString()}
          {tiles.loading ? ` (+${tiles.loading})` : ""}
          {tiles.errors ? ` · ${tiles.errors} err` : ""}
        </span>
        <span>S3 · DICOM WSI</span>
      </footer>
    </div>
  );
}
