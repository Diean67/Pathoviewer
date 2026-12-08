import { useEffect, useState } from "react";
import { api, type AnalysisResponse, type Analyzer } from "../api";
import type { AnnotationRow, ViewerController } from "../viewer/controller";
import { Icons } from "./icons";

interface Props {
  ctrl: ViewerController | null;
  slideId: string | null;
  selected: AnnotationRow | null;
}

type Msg = { role: "user" | "assistant"; content: string; seconds?: number };
/** A chat stays on the slide and region it started with, so earlier answers keep matching the image. */
interface Chat {
  analyzer: string; slideId: string; roi: number[] | null; region: string; messages: Msg[];
  state?: Record<string, unknown>; // the backend's notes on older messages, sent back with each question
}

/** LLMs answer in Markdown: render only **bold**; odd split parts are the bold ones. */
const bold = (text: string) => text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

export function AIPanel({ ctrl, slideId, selected }: Props) {
  const [analyzers, setAnalyzers] = useState<Analyzer[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<(AnalysisResponse & { name: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState("");
  const [chat, setChat] = useState<Chat | null>(null);

  useEffect(() => {
    api.analyzers().then(setAnalyzers).catch((e) => setError(e.message));
  }, []);

  const roiSource = selected && selected.kind !== "point" ? `“${selected.name}”` : "the visible area";

  const roiFor = (c: ViewerController, a: Analyzer) =>
    selected && selected.kind !== "point" ? c.roiOf(selected.id) : a.needs_roi ? c.visibleRoi() : null;
  const threadOf = (a: Analyzer) => (chat && chat.analyzer === a.id && chat.slideId === slideId ? chat : null);

  const ask = async (a: Analyzer) => {
    if (!ctrl || !slideId) return;
    const typed = prompt;
    const question = typed.trim() || "Describe this region.";
    const c = threadOf(a) ?? { analyzer: a.id, slideId, roi: roiFor(ctrl, a), region: roiSource, messages: [] };
    const asked = [...c.messages, { role: "user" as const, content: question }];
    setChat({ ...c, messages: asked });
    setPrompt("");
    setBusy(a.id);
    setError(null);
    try {
      // The model keeps no memory between calls: send the whole conversation every time
      const history = c.messages.map(({ role, content }) => ({ role, content }));
      const res = await api.runAnalyzer(a.id, { slide_id: slideId, roi: c.roi, params: { ...c.state, prompt: question, history } });
      setChat({ ...c, state: res.state, messages: [...asked, { role: "assistant", content: res.text ?? "", seconds: res.seconds }] });
    } catch (e) {
      setChat(c.messages.length ? c : null); // drop the unanswered question so history stays question/answer pairs
      setPrompt(typed);
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const run = async (a: Analyzer) => {
    if (!ctrl || !slideId) return;
    setBusy(a.id);
    setError(null);
    setResult(null);
    try {
      // The selected shape's outline, so a model can stay inside it rather than its bounding box
      const geometry = selected ? ctrl.toGeoJSON().features.find((f) => f.id === selected.id)?.geometry : undefined;
      const res = await api.runAnalyzer(a.id, { slide_id: slideId, roi: roiFor(ctrl, a), params: { geometry } });
      if (res.features.length) ctrl.addGeoJSON(res.features);
      setResult({ ...res, name: a.name });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // Plain render helper, not a component: it shares this panel's state
  function chatBox(a: Analyzer) {
    const thread = threadOf(a);
    return (
      <>
        {thread && (
          <div className="chat" aria-live="polite">
            <div className="chat-head">
              <span className="dim">
                About {thread.region}
                {Number(thread.state?.noted) > 0 && " · older messages condensed into notes"}
              </span>
              <button className="btn" onClick={() => setChat(null)} disabled={!!busy} data-tip="Forget this conversation">
                New chat
              </button>
            </div>
            {thread.messages.map((m, i) => (
              <div key={i} className={`msg ${m.role}`}>
                {bold(m.content)}
                {m.seconds != null && <span className="msg-time dim">{m.seconds}s</span>}
              </div>
            ))}
            {busy === a.id && <div className="msg assistant"><span className="spinner big" /></div>}
            <p className="hint">AI-generated. Research use only, not a diagnosis.</p>
          </div>
        )}
        <div className="chat-input">
          <textarea className="prompt" rows={2} value={prompt} aria-label={`Question for ${a.name}`}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                if (slideId && !busy) ask(a);
              }
            }}
            placeholder={thread ? "Ask a follow-up…" : "Ask about the region, or leave empty for a description"} />
          <button className="btn primary" disabled={!slideId || !!busy} onClick={() => ask(a)} data-tip={thread ? "Send follow-up" : "Start a chat about this region"}>
            {busy === a.id ? <span className="spinner" /> : <Icons.sparkles />}
            {thread ? "Send" : "Ask"}
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="panel-body">
      <p className="hint">
        Analyzers run on the backend against pixels read from S3. Region: <b>{roiSource}</b>
        {!selected && " (select an annotation to target it)"}. Returned shapes are added as annotations.
      </p>
      <div className="analyzers">
        {analyzers.map((a) => (
          <div key={a.id} className={`analyzer ${a.available ? "" : "disabled"}`}>
            <div className="analyzer-head">
              <div>
                <div className="analyzer-name">{a.name}</div>
                <div className="analyzer-desc">{a.description}</div>
              </div>
              {!a.accepts_prompt && (
                <button className="btn primary" disabled={!a.available || !slideId || !!busy} onClick={() => run(a)} data-tip={`Run ${a.name}`}>
                  {busy === a.id ? <span className="spinner" /> : <Icons.sparkles />}
                  Run
                </button>
              )}
            </div>
            {a.accepts_prompt && a.available && chatBox(a)}
            {!a.available && <div className="analyzer-off">{a.unavailable_reason}</div>}
          </div>
        ))}
      </div>
      {error && <div className="notice error">{error}</div>}
      {result && (
        <div className="result">
          <div className="result-head">
            {result.name} <span className="dim">· {result.seconds}s</span>
          </div>
          {result.text && <div className="result-text">{bold(result.text)}</div>}
          {Object.keys(result.metrics).length > 0 && (
            <dl className="kv small">
              {Object.entries(result.metrics).map(([k, v]) => (
                <div key={k} className="kv-pair">
                  <dt>{k.replace(/_/g, " ")}</dt>
                  <dd>{String(v)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      <details className="dev-note">
        <summary>Add your own model</summary>
        <p>
          Set <code>MODEL_ENDPOINTS</code> to a JSON list of HTTP endpoints. Each receives the ROI as JPEG plus metadata and
          returns text, metrics and GeoJSON shapes in image pixels; the backend maps them back onto the slide. See
          <code>backend/app/ai/remote.py</code>.
        </p>
      </details>
    </div>
  );
}
