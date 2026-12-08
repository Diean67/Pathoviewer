import { useRef, useState } from "react";
import { api, safeName, type SlideListItem } from "../api";
import { Icons } from "./icons";

interface Props {
  slides: SlideListItem[];
  current: string | null;
  onOpen: (id: string) => void;
  onRescan: () => void;
  error: string | null;
}

export function SlideList({ slides, current, onOpen, onRescan, error }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const importFiles = async (list: FileList | null) => {
    // DICOMDIR is a folder index, not image data (the seeder skips it too)
    const files = [...(list ?? [])].filter((f) => f.name.toUpperCase() !== "DICOMDIR" && !f.name.startsWith("."));
    if (input.current) input.current.value = "";
    if (!files.length) return;
    const guess = safeName(files[0].webkitRelativePath.split("/")[0] || files[0].name.replace(/\.[^.]*$/, ""));
    const raw = window.prompt("Name for the imported slide", guess);
    if (!raw) return;
    const id = safeName(raw);
    if (slides.some((s) => s.id === id)) {
      setImportError(`A slide named “${id}” already exists`);
      return;
    }
    setImportError(null);
    try {
      for (const [i, f] of files.entries()) {
        setProgress(`Uploading ${i + 1}/${files.length}: ${f.name}`);
        await api.uploadSlideFile(id, f);
      }
      onRescan(); // index the slide only once all its files are in
    } catch (e) {
      setImportError(`Import failed: ${(e as Error).message}`);
    } finally {
      setProgress(null);
    }
  };

  return (
    <aside className="sidebar left">
      <div className="panel-head">
        <span>Slides</span>
        <span className="count">{slides.length}</span>
        <button className="icon-btn sm" data-tip="Import slide (DICOM files)" aria-label="Import slide"
          onClick={() => input.current?.click()} disabled={!!progress}>
          <Icons.upload />
        </button>
        <button className="icon-btn sm" data-tip="Rescan slides" aria-label="Rescan slides" onClick={onRescan}>
          <Icons.refresh />
        </button>
        <input ref={input} type="file" multiple hidden onChange={(e) => importFiles(e.target.files)} />
      </div>
      {progress && <div className="notice"><span className="spinner" /> {progress}</div>}
      {importError && <div className="notice error">{importError}</div>}
      {error && <div className="notice error">{error}</div>}
      {!error && slides.length === 0 && (
        <div className="notice">
          No slides in the bucket yet. The seeder uploads the public samples on first start. Import your own DICOM
          files with the upload button above, or put them in <code>./slides/&lt;name&gt;/</code>.
        </div>
      )}
      <div className="slide-list">
        {slides.map((s) => {
          const ready = s.status.state === "ready";
          return (
            <button
              key={s.id}
              className={`slide-card ${current === s.id ? "active" : ""}`}
              onClick={() => onOpen(s.id)}
              disabled={s.status.state === "error"}
              data-tip={`Open ${s.id}`}
            >
              <div className="slide-thumbs">
                {ready ? (
                  <img src={api.imageUrl(s.id, "thumbnail")} alt="" loading="lazy" />
                ) : (
                  <div className={`thumb-placeholder ${s.status.state}`}>{s.status.state}</div>
                )}
                {ready && s.associated?.includes("label") && (
                  <img className="label-img" src={api.imageUrl(s.id, "label")} alt="" loading="lazy" />
                )}
              </div>
              <div className="slide-meta">
                <div className="slide-name">{s.id}</div>
                <div className="slide-sub">
                  {ready ? (
                    <>
                      {s.width?.toLocaleString()} × {s.height?.toLocaleString()}
                      {s.objective_power ? <span className="pill">{s.objective_power}×</span> : null}
                    </>
                  ) : s.status.state === "error" ? (
                    <span className="err">{s.status.error}</span>
                  ) : (
                    "indexing…"
                  )}
                </div>
                {ready && s.metadata?.manufacturer && <div className="slide-sub dim">{String(s.metadata.manufacturer)}</div>}
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
