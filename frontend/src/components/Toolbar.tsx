import { CLASSES, type AnnotationClass, type Tool } from "../viewer/controller";
import { Icons } from "./icons";

const TOOLS: { id: Tool; label: string; key: string }[] = [
  { id: "pan", label: "Pan / Select", key: "V" },
  { id: "line", label: "Ruler", key: "L" },
  { id: "polygon", label: "Polygon", key: "P" },
  { id: "freehand", label: "Freehand", key: "F" },
  { id: "rectangle", label: "Rectangle", key: "R" },
  { id: "ellipse", label: "Ellipse", key: "E" },
  { id: "point", label: "Marker", key: "M" },
];

export const TOOL_KEYS: Record<string, Tool> = Object.fromEntries(TOOLS.map((t) => [t.key.toLowerCase(), t.id]));

interface Props {
  tool: Tool;
  setTool: (t: Tool) => void;
  activeClass: AnnotationClass;
  setActiveClass: (c: AnnotationClass) => void;
  disabled: boolean;
}

export function Toolbar({ tool, setTool, activeClass, setActiveClass, disabled }: Props) {
  return (
    <div className="toolbar">
      <div className="tool-group">
        {TOOLS.map((t) => {
          const Icon = Icons[t.id];
          return (
            <button
              key={t.id}
              className={`tool-btn ${tool === t.id ? "active" : ""}`}
              onClick={() => setTool(t.id)}
              disabled={disabled}
              data-tip={t.label}
              aria-label={t.label}
            >
              <Icon />
              <span className="kbd">{t.key}</span>
            </button>
          );
        })}
      </div>
      <div className="divider" />
      <div className="class-picker">
        {CLASSES.map((c) => (
          <button
            key={c.name}
            className={`class-chip ${activeClass.name === c.name ? "active" : ""}`}
            style={{ ["--c" as string]: c.color }}
            onClick={() => setActiveClass(c)}
            disabled={disabled}
            data-tip={c.name}
          >
            <span className="dot" />
            <span className="class-name">{c.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
