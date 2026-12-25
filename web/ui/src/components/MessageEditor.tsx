import { useEffect, useRef, useState } from "react";
import { Bold, ChevronLeft, ChevronRight, CornerDownLeft, GripVertical, Pencil, Trash2, Type, Undo2 } from "lucide-react";
import { OgAlert, OgButton, OgSelect } from "@og-ui/react";
import { SidePanel } from "@/components/SidePanel";
import { useConfirm } from "@/lib/confirm";
import { askBeforeClose, useEscape, useLeaveGuard } from "@/lib/escape";
import { defaultMessage, type Field, FIELDS, fillMessage, messageText, movePiece, parseMessage, type Piece, piece, samples } from "@/lib/message";
import { cn, errorText } from "@/lib/utils";
import type { NotifyType } from "@/types";

const MAX = 2000; // the server's limit, in bytes
const CHIP = "vero-piece inline-flex items-center justify-center gap-1 min-h-8 pointer-coarse:min-h-11 pointer-coarse:min-w-11 px-2 rounded-[var(--og-radius-sm)] border text-sm";

interface MessageProps {
  value: string;
  /** Unset for a project, whose channels can be of any type. */
  type?: NotifyType;
  projectName?: string;
  saveLabel?: string;
  /** The form this opens from has unsaved input, so leaving the page must be stopped here too. */
  unsavedBelow?: boolean;
  onSave: (template: string) => void | Promise<void>;
}

/** The message of a channel or project: an example of it, and the editor behind a button. */
export function MessageField({ onOpenChange, ...props }: MessageProps & { onOpenChange?: (open: boolean) => void }) {
  const [open, setOpenState] = useState(false);
  const setOpen = (o: boolean) => {
    setOpenState(o);
    onOpenChange?.(o);
  };
  const own = !props.type && !props.value;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">Message</div>
          <div className="text-xs text-muted">{props.value ? "Your own wording" : own ? "Each channel uses its own message" : "Veronica's default wording"}</div>
        </div>
        <OgButton size="sm" type="button" onClick={() => setOpen(true)}>
          <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
          Edit message
        </OgButton>
      </div>
      {!own && <Preview template={props.value || defaultMessage(props.type)} type={props.type} event={samples(props.projectName)[0]} />}
      {open && <MessageEditor {...props} onClose={() => setOpen(false)} />}
    </div>
  );
}

function Preview({ template, type, event }: { template: string; type?: NotifyType; event: ReturnType<typeof samples>[number] }) {
  const text = fillMessage(template, event).trim();
  return (
    <div className="og-surface og-surface--inset !rounded-[var(--og-radius-md)] flex items-start gap-3 p-3">
      <img src="/logo.svg" alt="" className="w-8 h-8 shrink-0" />
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-semibold">Veronica</div>
        {type === "email" && <div className="text-xs text-muted">Subject: {event.values.title}</div>}
        <div className="whitespace-pre-wrap break-words">
          {/* Discord shows **text** in bold; the others send it as it is. */}
          {type === "discord" ? text.split(/\*\*(.+?)\*\*/g).map((t, i) => (i % 2 ? <b key={i}>{t}</b> : t)) : text}
          {!text && <span className="text-muted">Nothing to send yet.</span>}
        </div>
      </div>
    </div>
  );
}

const nameOf = (p: Piece) => (p.type === "field" ? FIELDS[p.value as Field].label : p.type === "break" ? "New line" : p.value.trim() || "Text");

interface Drag {
  label: string;
  /** Where it comes from: a position in the message, or a new piece. */
  from: number | Piece;
  x: number;
  y: number;
  /** The gap it would drop into, and where to draw the marker. */
  to: number | null;
  mark?: { left: number; top: number; height: number };
}

function MessageEditor({ value, type, projectName, saveLabel = "Save message", unsavedBelow, onSave, onClose }: MessageProps & { onClose: () => void }) {
  const confirmDialog = useConfirm();
  const fallback = defaultMessage(type);
  const [pieces, setPieces] = useState(() => parseMessage(value || fallback));
  const [past, setPast] = useState<Piece[][]>([]);
  const [selected, setSelected] = useState(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [event, setEvent] = useState(0);
  const [said, setSaid] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const focusId = useRef(0);
  const typing = useRef(0);
  const cancelDrag = useRef<(() => void) | null>(null);

  const text = messageText(pieces);
  const [initial] = useState(text);
  const dirty = text !== initial;
  const tooLong = new TextEncoder().encode(text).length > MAX;
  const events = samples(projectName).filter((e) => projectName === undefined || !e.global);
  const at = pieces.findIndex((p) => p.id === selected);

  // Focus follows a piece that was just added or moved.
  useEffect(() => {
    if (!focusId.current) return;
    canvas.current?.querySelector<HTMLElement>(`[data-focus="${focusId.current}"]`)?.focus();
    focusId.current = 0;
  }, [pieces]);
  useEffect(() => () => cancelDrag.current?.(), []);

  const change = (next: Piece[], say: string, focus = 0) => {
    setPast((h) => [...h.slice(-49), pieces]);
    setPieces(next);
    setSaid(say);
    typing.current = 0;
    focusId.current = focus;
    setSelected(focus);
  };
  const add = (p: Piece, to = at < 0 ? pieces.length : at + 1) => change([...pieces.slice(0, to), p, ...pieces.slice(to)], `${nameOf(p)} added`, p.id);
  const move = (from: number, to: number) => {
    if (to < 0 || to > pieces.length || to === from || to === from + 1) return;
    const next = movePiece(pieces, from, to);
    const p = pieces[from];
    change(next, `${nameOf(p)} moved to position ${next.indexOf(p) + 1} of ${next.length}`, p.id);
  };
  const remove = (i: number) => change(pieces.filter((_, n) => n !== i), `${nameOf(pieces[i])} removed`, (pieces[i + 1] ?? pieces[i - 1])?.id);
  // Only Discord shows bold; elsewhere it can only be taken off again.
  const canBold = at >= 0 && pieces[at].type !== "break" && (type === "discord" || !!pieces[at].bold);
  const toggleBold = () => {
    const p = pieces[at];
    setPast((h) => [...h.slice(-49), pieces]);
    setPieces(pieces.map((x) => (x === p ? { ...p, bold: !p.bold } : x)));
    setSaid(`${nameOf(p)} ${p.bold ? "not bold" : "bold"}`);
    typing.current = 0;
  };
  const editText = (id: number, v: string) => {
    if (typing.current !== id) setPast((h) => [...h.slice(-49), pieces]); // one undo step per stretch of typing
    typing.current = id;
    setPieces(pieces.map((p) => (p.id === id ? { ...p, value: v.replace(/\n/g, " ") } : p)));
  };
  const undo = () => {
    setPieces(past[past.length - 1]);
    setPast(past.slice(0, -1));
    typing.current = 0;
    setSaid("Undone");
  };

  const close = async () => {
    if (busy) return;
    if (dirty) {
      const { confirmed } = await confirmDialog({
        title: "Discard your changes?",
        description: "The message goes back to how it was.",
        confirmLabel: "Discard",
        cancelLabel: "Keep editing",
        variant: "danger",
      });
      if (!confirmed) return;
    }
    onClose();
  };
  // While busy the password check may be open on top, and Escape belongs to that.
  useEscape(busy ? null : () => void close());
  useLeaveGuard(dirty || !!unsavedBelow, () => void close());
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      await onSave(text === fallback ? "" : text.trim());
      onClose();
    } catch (ex) {
      setErr(errorText(ex));
      setBusy(false);
    }
  };

  /** The gap nearest to a point, in reading order; null outside the message. */
  const gapAt = (x: number, y: number): Pick<Drag, "to" | "mark"> => {
    const box = canvas.current!.getBoundingClientRect();
    if (x < box.left - 24 || x > box.right + 24 || y < box.top - 24 || y > box.bottom + 24) return { to: null };
    const o = root.current!.getBoundingClientRect();
    const rows = [...canvas.current!.querySelectorAll<HTMLElement>("[data-row]")].map((el) => ({ el, r: el.getBoundingClientRect() }));
    const off = ({ r }: { r: DOMRect }) => Math.max(r.top - y, y - r.bottom, 0);
    const row = rows.reduce((a, b) => (off(b) < off(a) ? b : a));
    const mark = (left: number, r: DOMRect) => ({ left: left - o.left, top: r.top - o.top, height: r.height });
    const items = [...row.el.querySelectorAll<HTMLElement>("[data-i]")].map((el) => ({ i: Number(el.dataset.i), r: el.getBoundingClientRect(), br: el.dataset.br === "true" }));
    const next = items.find(({ r }) => y < r.top || (y <= r.bottom && x < r.left + r.width / 2));
    if (next) return { to: next.i, mark: mark(next.r.left - 4, next.r) };
    const last = items[items.length - 1];
    if (!last) return { to: Number(row.el.dataset.row), mark: mark(row.r.left, row.r) };
    return last.br ? { to: last.i, mark: mark(last.r.left - 4, last.r) } : { to: last.i + 1, mark: mark(last.r.right + 4, last.r) };
  };

  // Pointer events, not HTML drag and drop, because that one doesn't work on touch screens.
  const startDrag = (e: React.PointerEvent, from: number | Piece, label: string) => {
    if (e.button !== 0 || busy) return;
    const start = { x: e.clientX, y: e.clientY };
    let now: Drag | null = null;
    const moveTo = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || (!now && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 6)) return;
      const o = root.current!.getBoundingClientRect();
      now = { label, from, x: ev.clientX - o.left, y: ev.clientY - o.top, ...gapAt(ev.clientX, ev.clientY) };
      setDrag(now);
    };
    const stop = () => {
      removeEventListener("pointermove", moveTo);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", stop);
      removeEventListener("keydown", esc, true);
      cancelDrag.current = null;
      setDrag(null);
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      stop();
      if (!now) return;
      // The click that follows a drag must not add the piece a second time.
      const swallow = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
      addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", swallow, true));
      if (now.to === null) return;
      if (typeof from === "number") move(from, now.to);
      else add(from, now.to);
    };
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      stop();
    };
    addEventListener("pointermove", moveTo);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", stop);
    addEventListener("keydown", esc, true);
    cancelDrag.current = stop;
  };

  const onPieceKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") move(i, e.key === "ArrowLeft" ? i - 1 : i + 2);
    else if (e.key === "Delete" || e.key === "Backspace") remove(i);
    else return;
    e.preventDefault();
  };

  // The pieces by line; a line ends with its break.
  const rows: { start: number; items: Piece[] }[] = [{ start: 0, items: [] }];
  pieces.forEach((p, i) => {
    rows[rows.length - 1].items.push(p);
    if (p.type === "break") rows.push({ start: i + 1, items: [] });
  });

  const newPieces: { key: string; label: string; hint: string; icon?: React.ReactNode; make: () => Piece }[] = [
    ...Object.entries(FIELDS).map(([f, { label, hint }]) => ({ key: f, label, hint, make: () => piece("field", f) })),
    { key: "text", label: "Text", hint: "Your own words", icon: <Type className="w-3.5 h-3.5" aria-hidden="true" />, make: () => piece("text") },
    { key: "break", label: "New line", hint: "Continue below", icon: <CornerDownLeft className="w-3.5 h-3.5" aria-hidden="true" />, make: () => piece("break") },
  ];
  const starts: [string, string][] = [
    ["Default", fallback],
    ["Short", "{{title}}"],
    ["Detailed", `${fallback}\nName: {{name}}\nEvent: {{kind}}`],
  ];

  return (
    <SidePanel
      open
      isForm
      size="wide"
      {...askBeforeClose(() => void close())}
      title="Edit message"
      footer={
        <>
          <OgButton type="button" variant="ghost" disabled={busy} data-og-close="">Cancel</OgButton>
          <OgButton type="button" variant="primary" loading={busy} disabled={!text.trim() || tooLong} onClick={() => void save()}>{saveLabel}</OgButton>
        </>
      }
    >
      <div ref={root} className={cn("relative grid grid-cols-1 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] gap-x-6 gap-y-4", drag && "select-none cursor-grabbing")}>
        <div className="flex flex-col gap-4 min-w-0">
          <div role="group" aria-label="Start from" className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Start from</span>
            {starts.map(([label, tpl]) => (
              <OgButton key={label} type="button" size="sm" aria-pressed={text === tpl} className="aria-pressed:!border-[var(--og-color-accent)]" onClick={() => change(parseMessage(tpl), `${label} message`)}>
                {label}
              </OgButton>
            ))}
          </div>

          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium" id="message-pieces">Your message</div>
            <div
              ref={canvas}
              role="group"
              aria-labelledby="message-pieces"
              aria-describedby="message-help"
              className={cn("rounded-[var(--og-radius-md)] border border-dashed border-border p-3 flex flex-col gap-2 min-h-32", drag && "!border-[var(--og-color-accent)]")}
            >
              {rows.map((row) => (
                <div key={row.start} data-row={row.start} className="flex flex-wrap items-center gap-2 min-h-8 pointer-coarse:min-h-11">
                  {row.items.map((p, n) => {
                    const i = row.start + n;
                    const cls = cn(CHIP, p.bold && "!font-bold", p.id === selected && "is-selected", drag?.from === i && "opacity-40");
                    const say = `${nameOf(p)}${p.bold ? ", bold" : ""}, piece ${i + 1} of ${pieces.length}`;
                    return p.type === "text" ? (
                      <span key={p.id} data-i={i} className={cn(cls, "bg-[var(--og-surface-raised-fill)] border-border")}>
                        <span className="cursor-grab touch-none self-stretch flex items-center text-muted" onPointerDown={(e) => startDrag(e, i, nameOf(p))}>
                          <GripVertical className="w-3.5 h-3.5" aria-hidden="true" />
                        </span>
                        <input
                          data-focus={p.id}
                          aria-label={`Text, piece ${i + 1} of ${pieces.length}`}
                          placeholder="Type here"
                          size={Math.min(40, Math.max(p.value ? 1 : 9, p.value.length))}
                          className="vero-piece__text min-w-0 max-w-full bg-transparent border-0 p-0 outline-none"
                          value={p.value}
                          onFocus={() => setSelected(p.id)}
                          onChange={(e) => editText(p.id, e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault(); // the channel's form is around this dialog
                              if (!e.nativeEvent.isComposing) add(piece("break"), i + 1);
                            }
                            if (e.key === "Backspace" && !p.value) {
                              e.preventDefault();
                              remove(i);
                            }
                          }}
                        />
                      </span>
                    ) : (
                      <button
                        key={p.id}
                        type="button"
                        data-i={i}
                        data-br={p.type === "break"}
                        data-focus={p.id}
                        aria-label={say}
                        className={cn(
                          cls,
                          "cursor-grab touch-none",
                          p.type === "field"
                            ? "font-medium border-[color-mix(in_oklab,var(--og-color-accent)_40%,transparent)] bg-[color-mix(in_oklab,var(--og-color-accent)_10%,transparent)]"
                            : "border-transparent text-muted"
                        )}
                        onFocus={() => setSelected(p.id)}
                        onClick={(e) => e.currentTarget.focus()}
                        onKeyDown={(e) => onPieceKey(e, i)}
                        onPointerDown={(e) => startDrag(e, i, nameOf(p))}
                      >
                        {p.type === "break" ? <CornerDownLeft className="w-3.5 h-3.5" aria-hidden="true" /> : nameOf(p)}
                      </button>
                    );
                  })}
                  {pieces.length === 0 && <span className="text-sm text-muted">Drag a piece here, or tap one below.</span>}
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <OgButton type="button" size="sm" icon title="Move earlier" aria-label="Move the selected piece earlier" disabled={at < 1} onClick={() => move(at, at - 1)}>
                <ChevronLeft className="w-4 h-4" aria-hidden="true" />
              </OgButton>
              <OgButton type="button" size="sm" icon title="Move later" aria-label="Move the selected piece later" disabled={at < 0 || at === pieces.length - 1} onClick={() => move(at, at + 2)}>
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              </OgButton>
              {(type === "discord" || canBold) && (
                <OgButton type="button" size="sm" aria-pressed={at >= 0 && !!pieces[at].bold} className="aria-pressed:!border-[var(--og-color-accent)]" disabled={!canBold} onClick={toggleBold}>
                  <Bold className="w-3.5 h-3.5" aria-hidden="true" />
                  Bold
                </OgButton>
              )}
              <OgButton type="button" size="sm" disabled={at < 0} onClick={() => remove(at)}>
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                Remove
              </OgButton>
              <OgButton type="button" size="sm" disabled={past.length === 0} onClick={undo}>
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                Undo
              </OgButton>
            </div>
            <p id="message-help" className="text-xs text-muted m-0">Drag pieces to reorder them, or select one and use the buttons or arrow keys.</p>
          </div>
        </div>

        <div className="flex flex-col gap-3 min-w-0 lg:row-span-2">
          <OgSelect label="Preview" value={String(event)} onChange={(e) => setEvent(Number(e.target.value))}>
            {events.map((e, i) => (
              <option key={e.label} value={i}>{e.label}</option>
            ))}
          </OgSelect>
          <Preview template={text} type={type} event={events[event]} />
          <p className="text-xs text-muted m-0">An example. Real alerts use the real names and errors.</p>
          {tooLong && <OgAlert variant="danger" role="alert">The message is too long. Remove some text.</OgAlert>}
          {err && <OgAlert variant="danger" role="alert">{err}</OgAlert>}
        </div>

        <div className="flex flex-col gap-2">
          <div className="text-sm font-medium" id="message-add">Add a piece</div>
          <div role="group" aria-labelledby="message-add" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {newPieces.map((n) => (
              <button
                key={n.key}
                type="button"
                className="vero-piece flex flex-col items-start justify-center gap-0 px-3 py-2 min-h-12 text-left rounded-[var(--og-radius-md)] border border-border bg-[var(--og-surface-raised-fill)] cursor-grab touch-manipulation"
                onPointerDown={(e) => startDrag(e, n.make(), n.label)}
                onClick={() => add(n.make())}
              >
                <span className="inline-flex items-center gap-1 text-sm font-medium">{n.icon}{n.label}</span>
                <span className="text-xs text-muted">{n.hint}</span>
              </button>
            ))}
          </div>
        </div>

        <span role="status" className="sr-only">{said}</span>
        {drag?.mark && <span aria-hidden="true" className="absolute w-0.5 rounded-full bg-[var(--og-color-accent)] pointer-events-none" style={drag.mark} />}
        {drag && (
          <span aria-hidden="true" className={cn(CHIP, "absolute z-10 pointer-events-none font-medium shadow-lg bg-[var(--og-surface-raised-fill)] border-[var(--og-color-accent)]")} style={{ left: drag.x + 8, top: drag.y + 8 }}>
            {drag.label}
          </span>
        )}
      </div>
    </SidePanel>
  );
}
