import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {createPortal} from "react-dom";
import {IconClose, IconMinus} from "../../../apps/web/app/components/icons.tsx";
import "./notes.css";

export type NoteWindowMode = "normal" | "minimized" | "maximized";

interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type Interaction =
  | {kind: "drag"; pointerId: number; startX: number; startY: number; origin: WindowRect}
  | {kind: "resize"; dir: ResizeDir; pointerId: number; startX: number; startY: number; origin: WindowRect};

const STORAGE_KEY = "agidawn:reader-note-window";
const MIN_W = 360;
const MIN_H = 300;
const DEFAULT_W = 468;
const MARGIN = 16;
const RESIZE_DIRS: ResizeDir[] = ["n", "s", "e", "w", "ne", "nw", "se", "sw"];

function viewportSize() {
  return {
    vw: document.documentElement.clientWidth || window.innerWidth,
    vh: window.innerHeight,
  };
}

function clampRect(rect: WindowRect, vw: number, vh: number, rightSafe = MARGIN): WindowRect {
  const maxW = Math.max(240, vw - rightSafe - MARGIN);
  const maxH = Math.max(200, vh - MARGIN * 2);
  const width = Math.min(Math.max(rect.width, Math.min(MIN_W, maxW)), maxW);
  const height = Math.min(Math.max(rect.height, Math.min(MIN_H, maxH)), maxH);
  const x = Math.min(Math.max(rect.x, MARGIN), Math.max(MARGIN, vw - width - rightSafe));
  const y = Math.min(Math.max(rect.y, MARGIN), Math.max(MARGIN, vh - height - MARGIN));
  return {x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height)};
}

function defaultRect(hasFloatingTools: boolean): WindowRect {
  if (typeof window === "undefined") return {x: 80, y: 80, width: DEFAULT_W, height: 580};
  const {vw, vh} = viewportSize();
  const rightSafe = hasFloatingTools ? 80 : MARGIN;
  const targetH = Math.min(620, Math.max(360, vh - 48));
  const maxW = Math.max(240, vw - rightSafe - MARGIN);
  const maxH = Math.max(200, vh - MARGIN * 2);
  const width = Math.min(DEFAULT_W, maxW);
  const height = Math.min(targetH, maxH);
  const column = document.querySelector<HTMLElement>(".article-reading-column")?.getBoundingClientRect();
  const preferredX = column ? Math.round(column.right + 12) : vw - width - rightSafe;
  const x = Math.min(Math.max(preferredX, MARGIN), Math.max(MARGIN, vw - width - rightSafe));
  const y = Math.min(Math.max(Math.round((vh - height) / 2), MARGIN), Math.max(MARGIN, vh - height - MARGIN));
  return {x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height)};
}

function loadRect(hasFloatingTools: boolean): WindowRect {
  if (typeof window === "undefined") return defaultRect(hasFloatingTools);
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WindowRect>;
      if (
        typeof parsed.x === "number" && Number.isFinite(parsed.x) &&
        typeof parsed.y === "number" && Number.isFinite(parsed.y) &&
        typeof parsed.width === "number" && Number.isFinite(parsed.width) &&
        typeof parsed.height === "number" && Number.isFinite(parsed.height)
      ) {
        const {vw, vh} = viewportSize();
        const rightSafe = hasFloatingTools ? 80 : MARGIN;
        return clampRect(
          {x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height},
          vw,
          vh,
          rightSafe,
        );
      }
    }
  } catch {
    // Ignore storage read failures or malformed values.
  }
  return defaultRect(hasFloatingTools);
}

function saveRect(rect: WindowRect) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rect));
  } catch {
    // Ignore storage quota/access errors.
  }
}

const IconMaximize = () => (
  <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4.5" y="4.5" width="15" height="15" rx="1.5" />
  </svg>
);

const IconRestore = () => (
  <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4.5" y="8" width="11.5" height="11.5" rx="1.5" />
    <path d="M8 8V5.5A1.5 1.5 0 0 1 9.5 4h9A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16" />
  </svg>
);

export interface NoteWindowProps {
  mode: NoteWindowMode;
  title: string;
  accessibleTitle?: string;
  status?: string;
  attention?: boolean;
  hasFloatingTools: boolean;
  headerLead?: ReactNode;
  tabs?: ReactNode;
  headerExtra?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  onModeChange: (next: NoteWindowMode) => void;
  onClose: () => void;
  onSave?: () => void;
  onDone?: () => void;
  onToggleMode?: () => void;
  children: ReactNode;
}

/** Non-modal draggable, resizable, minimizable, and maximizable floating window for reading/editing article notes. */
export default function NoteWindow({
  mode,
  title,
  accessibleTitle,
  status,
  attention = false,
  hasFloatingTools,
  headerLead,
  tabs,
  headerExtra,
  headerActions,
  footer,
  onModeChange,
  onClose,
  onSave,
  onDone,
  onToggleMode,
  children,
}: NoteWindowProps) {
  const titleId = useId();
  const windowRef = useRef<HTMLElement>(null);
  const [rect, setRect] = useState<WindowRect>(() => loadRect(hasFloatingTools));
  const [dragging, setDragging] = useState(false);
  const latestRect = useRef(rect);
  latestRect.current = rect;
  const interaction = useRef<Interaction | null>(null);

  useEffect(() => {
    const rightSafe = hasFloatingTools ? 80 : MARGIN;
    const onResize = () => {
      const {vw, vh} = viewportSize();
      setRect(prev => {
        const clamped = clampRect(prev, vw, vh, rightSafe);
        latestRect.current = clamped;
        return clamped;
      });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [hasFloatingTools]);

  useEffect(() => {
    if (mode !== "minimized" && windowRef.current && !windowRef.current.contains(document.activeElement)) {
      windowRef.current.focus({preventScroll: true});
    }
  }, [mode]);

  const startHeaderDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (mode !== "normal" || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest("button, a, input, select, textarea, [role='menu']")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    interaction.current = {
      kind: "drag",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: latestRect.current,
    };
    setDragging(true);
  };

  const startResize = (dir: ResizeDir) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (mode !== "normal" || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    interaction.current = {
      kind: "resize",
      dir,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin: latestRect.current,
    };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const current = interaction.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    const {vw, vh} = viewportSize();
    const rightSafe = hasFloatingTools ? 80 : MARGIN;

    if (current.kind === "drag") {
      const next = clampRect({...current.origin, x: current.origin.x + dx, y: current.origin.y + dy}, vw, vh, rightSafe);
      latestRect.current = next;
      setRect(next);
      return;
    }

    const {dir, origin} = current;
    const minW = Math.min(MIN_W, Math.max(240, vw - rightSafe - MARGIN));
    const minH = Math.min(MIN_H, Math.max(200, vh - MARGIN * 2));
    let left = origin.x;
    let top = origin.y;
    let right = origin.x + origin.width;
    let bottom = origin.y + origin.height;

    if (dir.includes("e")) right = Math.min(vw - rightSafe, Math.max(left + minW, origin.x + origin.width + dx));
    if (dir.includes("s")) bottom = Math.min(vh - MARGIN, Math.max(top + minH, origin.y + origin.height + dy));
    if (dir.includes("w")) left = Math.max(MARGIN, Math.min(right - minW, origin.x + dx));
    if (dir.includes("n")) top = Math.max(MARGIN, Math.min(bottom - minH, origin.y + dy));

    const next = {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(right - left),
      height: Math.round(bottom - top),
    };
    latestRect.current = next;
    setRect(next);
  };

  const finishInteraction = (event: ReactPointerEvent<HTMLElement>) => {
    const current = interaction.current;
    if (!current || current.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    interaction.current = null;
    setDragging(false);
    saveRect(latestRect.current);
  };

  const handleHeaderDoubleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement | null)?.closest("button, a, input, select, textarea, [role='menu']")) return;
    if (mode === "normal") onModeChange("maximized");
    else if (mode === "maximized") onModeChange("normal");
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      if (onSave) {
        event.preventDefault();
        if (!event.nativeEvent.isComposing && !event.repeat) onSave();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "e") {
      if (onToggleMode) {
        event.preventDefault();
        if (!event.nativeEvent.isComposing && !event.repeat) onToggleMode();
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === "Enter") {
      if (onDone && !event.nativeEvent.isComposing && !event.repeat) {
        event.preventDefault();
        onDone();
      }
      return;
    }
    if (event.key === "Escape" && !event.nativeEvent.isComposing && !event.defaultPrevented) {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("textarea, input, [contenteditable='true']")) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const style: CSSProperties =
    mode === "normal"
      ? {left: rect.x, top: rect.y, width: rect.width, height: rect.height}
      : mode === "minimized"
        ? ({"--note-min-right": hasFloatingTools ? "84px" : "24px"} as CSSProperties)
        : {};

  return createPortal(
    <section
      ref={windowRef}
      role="dialog"
      aria-modal="false"
      aria-label={accessibleTitle}
      aria-labelledby={accessibleTitle ? undefined : titleId}
      tabIndex={-1}
      className="note-window"
      data-mode={mode}
      data-unified={tabs ? "true" : undefined}
      data-dragging={dragging ? "true" : undefined}
      data-reading-controls
      style={style}
      onKeyDown={handleKeyDown}
    >
      <div className="note-window-frame">
        <header
          className="note-window-header"
          onPointerDown={startHeaderDrag}
          onPointerMove={handlePointerMove}
          onPointerUp={finishInteraction}
          onPointerCancel={finishInteraction}
          onDoubleClick={handleHeaderDoubleClick}
        >
          <div className="note-window-title-group">
            {mode !== "minimized" && headerLead}
            <h2 id={titleId} className="note-window-title">{title}</h2>
            {mode !== "minimized" && tabs}
            {status && <span role="status" className={attention ? "note-window-badge" : "note-window-status"}>{status}</span>}
          </div>
          {mode !== "minimized" && headerExtra}
          {mode !== "minimized" && headerActions}
          <div className="note-window-controls">
            {mode === "minimized" ? (
              <button type="button" className="note-window-ctrl" aria-label="还原" title="还原" onClick={() => onModeChange("normal")}>
                <IconRestore />
              </button>
            ) : (
              <button type="button" className="note-window-ctrl" aria-label="最小化" title="最小化" onClick={() => onModeChange("minimized")}>
                <IconMinus size={16} />
              </button>
            )}
            {mode === "maximized" ? (
              <button type="button" className="note-window-ctrl" aria-label="还原" title="还原" onClick={() => onModeChange("normal")}>
                <IconRestore />
              </button>
            ) : (
              <button type="button" className="note-window-ctrl" aria-label="最大化" title="最大化" onClick={() => onModeChange("maximized")}>
                <IconMaximize />
              </button>
            )}
            <button type="button" className="note-window-ctrl" aria-label="关闭" title="关闭" onClick={onClose}>
              <IconClose size={16} />
            </button>
          </div>
        </header>
        {mode !== "minimized" && (
          <>
            <div className="note-window-body">{children}</div>
            {footer && <footer className="note-window-footer">{footer}</footer>}
          </>
        )}
      </div>
      {mode === "normal" && RESIZE_DIRS.map(dir => (
        <div
          key={dir}
          className="note-resize"
          data-resize={dir}
          aria-hidden="true"
          onPointerDown={startResize(dir)}
          onPointerMove={handlePointerMove}
          onPointerUp={finishInteraction}
          onPointerCancel={finishInteraction}
        />
      ))}
    </section>,
    document.body,
  );
}
