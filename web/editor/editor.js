// Veronica SQL editor: CodeMirror 6 + SQL, bundled to web/static/vendor/editor.js.
// Exposes window.VeroEditor.create(parent, options).
import { EditorState, Compartment, StateEffect, StateField } from "@codemirror/state";
import {
  EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection,
  dropCursor, rectangularSelection, crosshairCursor, placeholder, Decoration,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { sql, PostgreSQL, MySQL } from "@codemirror/lang-sql";
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const theme = EditorView.theme({
  "&": { color: "var(--og-color-text)", backgroundColor: "var(--og-surface-inset-bg-solid)", fontSize: "13px", height: "100%" },
  ".cm-scroller": { fontFamily: 'var(--og-font-mono, ui-monospace, "JetBrains Mono", "Cascadia Code", Consolas, monospace)', lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--og-palette-6)", padding: "8px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--og-palette-6)", borderLeftWidth: "2px" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 24%, transparent) !important" },
  ".cm-gutters": { backgroundColor: "var(--og-surface-raised-bg-solid)", color: "var(--og-color-text-muted)", border: "none", borderRight: "1px solid var(--og-color-divider)" },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 8%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 8%, transparent)", color: "var(--og-color-text)" },
  ".cm-matchingBracket": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 18%, transparent)", outline: "1px solid color-mix(in oklab, var(--og-palette-6) 45%, transparent)" },
  ".cm-selectionMatch": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 14%, transparent)" },
  ".cm-placeholder": { color: "var(--og-color-text-muted)" },
  ".cm-tooltip": { backgroundColor: "var(--og-surface-overlay-bg-solid)", border: "1px solid var(--og-color-divider)", color: "var(--og-color-text)" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "color-mix(in oklab, var(--og-color-accent) 22%, transparent)", color: "var(--og-color-text)" },
  ".cm-completionDetail": { color: "var(--og-color-text-muted)", fontStyle: "normal", marginLeft: "8px" },
  ".cm-panels": { backgroundColor: "var(--og-surface-overlay-bg-solid)", color: "var(--og-color-text)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in oklab, var(--og-color-warning) 22%, transparent)", outline: "1px solid color-mix(in oklab, var(--og-color-warning) 48%, transparent)" },
  ".cm-errorLine": { backgroundColor: "color-mix(in oklab, var(--og-color-danger) 18%, transparent)" },
  ".cm-runFlash": { backgroundColor: "color-mix(in oklab, var(--og-palette-6) 14%, transparent)" },
});

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--og-color-warning)", fontWeight: "600" },
  { tag: [t.typeName, t.standard(t.name)], color: "var(--og-palette-4)" },
  { tag: [t.string, t.special(t.string)], color: "var(--og-color-success)" },
  { tag: [t.number, t.bool, t.null], color: "var(--og-palette-6)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--og-color-text-muted)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--og-palette-2)" },
  { tag: [t.special(t.name), t.quote], color: "var(--og-palette-1)" },
  { tag: [t.punctuation, t.operator], color: "var(--og-color-text)" },
]);

// ---- line decorations (error line, run flash) ----
const setMarks = StateEffect.define();
const marks = StateField.define({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) if (e.is(setMarks)) deco = e.value;
    if (tr.docChanged) deco = Decoration.none;
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function create(parent, opts = {}) {
  const lang = new Compartment();
  const langFor = (dialect, schema) =>
    sql({
      dialect: dialect === "mysql" ? MySQL : PostgreSQL,
      upperCaseKeywords: true,
      schema: schema || {},
      defaultSchema: dialect === "mysql" ? undefined : "public",
    });
  let dialect = opts.dialect || "postgres";
  let schema = {};

  const run = (all) => () => {
    const target = all ? whole() : current();
    if (target.text.trim() && opts.onRun) {
      flash(target.from, target.to);
      opts.onRun(target);
    }
    return true;
  };

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: opts.value || "",
      extensions: [
        lineNumbers(), highlightActiveLineGutter(), history(), drawSelection(), dropCursor(),
        EditorState.allowMultipleSelections.of(true), indentOnInput(), bracketMatching(), closeBrackets(),
        autocompletion({ activateOnTyping: true, icons: false }), rectangularSelection(), crosshairCursor(),
        highlightActiveLine(), highlightSelectionMatches(), syntaxHighlighting(highlight), theme, marks,
        placeholder(opts.placeholder || ""),
        lang.of(langFor(dialect, schema)),
        keymap.of([
          { key: "Mod-Enter", run: run(false), preventDefault: true },
          { key: "Shift-Mod-Enter", run: run(true), preventDefault: true },
          { key: "F5", run: run(true), preventDefault: true },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of((u) => { if (u.docChanged && opts.onChange) opts.onChange(u.state.doc.toString()); }),
      ],
    }),
  });

  function whole() {
    const doc = view.state.doc.toString();
    const sel = view.state.selection.main;
    if (!sel.empty) return { text: doc.slice(sel.from, sel.to), from: sel.from, to: sel.to };
    return { text: doc, from: 0, to: doc.length };
  }

  // current(): the selection, or the statement under the cursor.
  function current() {
    const doc = view.state.doc.toString();
    const sel = view.state.selection.main;
    if (!sel.empty) return { text: doc.slice(sel.from, sel.to), from: sel.from, to: sel.to };
    const parts = split(doc, dialect);
    const pos = sel.head;
    let pick = parts.find((p) => pos >= p.from && pos <= p.to + 1);
    if (!pick) pick = [...parts].reverse().find((p) => p.to < pos) || parts[0];
    return pick ? { text: doc.slice(pick.from, pick.to), from: pick.from, to: pick.to } : { text: "", from: 0, to: 0 };
  }

  function flash(from, to) {
    const b = Decoration.mark({ class: "cm-runFlash" });
    if (to > from) view.dispatch({ effects: setMarks.of(Decoration.set([b.range(from, to)])) });
    setTimeout(() => view.dispatch({ effects: setMarks.of(Decoration.none) }), 600);
  }

  return {
    view,
    getValue: () => view.state.doc.toString(),
    setValue(text) { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); },
    insert(text) { view.dispatch(view.state.replaceSelection(text)); view.focus(); },
    focus: () => view.focus(),
    runCurrent: run(false),
    runAll: run(true),
    setSchema(tables) {
      // tables: [{schema, name, columns:[{name,type}]}]
      schema = {};
      for (const tb of tables || []) {
        const cols = tb.columns.map((c) => ({ label: c.name, type: "property", detail: c.type }));
        schema[tb.name] = cols;
        if (dialect === "postgres") schema[tb.schema + "." + tb.name] = cols;
      }
      view.dispatch({ effects: lang.reconfigure(langFor(dialect, schema)) });
    },
    setDialect(d) { dialect = d; view.dispatch({ effects: lang.reconfigure(langFor(dialect, schema)) }); },
    // markError highlights a 1-based line (absolute in the document) and moves the cursor there.
    markError(line, offsetBase = 0) {
      const base = view.state.doc.lineAt(offsetBase).number;
      const n = Math.min(Math.max(base + line - 1, 1), view.state.doc.lines);
      const l = view.state.doc.line(n);
      view.dispatch({
        effects: setMarks.of(Decoration.set([Decoration.line({ class: "cm-errorLine" }).range(l.from)])),
        selection: { anchor: l.from },
        scrollIntoView: true,
      });
    },
    destroy: () => view.destroy(),
  };
}

// Same splitting rules as the server-side agent (quotes, comments, $$).
function split(src, kind) {
  const out = [];
  const pg = kind !== "mysql";
  let start = 0, i = 0;
  const n = src.length;
  const push = (end) => {
    const raw = src.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text) out.push({ from: start + lead, to: start + lead + text.length });
    start = end + 1;
  };
  while (i < n) {
    const ch = src[i], nx = src[i + 1];
    if (ch === "-" && nx === "-") { i = src.indexOf("\n", i); if (i < 0) i = n; continue; }
    if (!pg && ch === "#") { i = src.indexOf("\n", i); if (i < 0) i = n; continue; }
    if (ch === "/" && nx === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; continue; }
    if (ch === "'" || ch === '"' || (!pg && ch === "`")) {
      const bs = !pg || (ch === "'" && i > 0 && /[eE]/.test(src[i - 1]));
      i++;
      while (i < n) {
        if (bs && src[i] === "\\") { i += 2; continue; }
        if (src[i] === ch) { if (src[i + 1] === ch) { i += 2; continue; } break; }
        i++;
      }
      i++;
      continue;
    }
    if (pg && ch === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(src.slice(i, i + 64));
      if (m) { const e = src.indexOf(m[0], i + m[0].length); i = e < 0 ? n : e + m[0].length; continue; }
    }
    if (ch === ";") { push(i); i++; continue; }
    i++;
  }
  push(n);
  return out;
}

window.VeroEditor = { create, split };
