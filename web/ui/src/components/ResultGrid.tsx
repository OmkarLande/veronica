import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import { OgBadge, OgButton, OgInput, OgMenuItem } from "@og-ui/react";
import { MoreMenu } from "@/components/MoreMenu";
import { compareCells, csvCell, isNumericType, tsvCell, uniqueNames } from "@/components/queryText";
import { cn } from "@/lib/utils";
import type { QueryResultSet } from "@/types";

const PAGE = 1000;

function downloadBlob(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function prettyCell(val: string | null, type: string, empty: string) {
  if (val === null) return empty;
  if (!/json/i.test(type)) return val;
  try {
    return JSON.stringify(JSON.parse(val), null, 2);
  } catch {
    return val;
  }
}

type Row = (string | null)[];

// Memoised so typing in the filter or moving the selection only redraws the rows that change
const GridRow = memo(function GridRow({
  row,
  index,
  numeric,
  selectedCol,
  empty,
  onSelect,
}: {
  row: Row;
  index: number;
  numeric: boolean[];
  selectedCol: number;
  empty: string;
  onSelect: (r: number, c: number) => void;
}) {
  return (
    <tr className="hover:bg-card-2/70">
      <td className="sticky left-0 z-10 bg-card-2 px-4 py-2 text-right font-mono text-xs text-muted border-r border-b border-border">
        {index + 1}
      </td>
      {row.map((v, ci) => (
        <td
          key={ci}
          data-cell={`${index}:${ci}`}
          onClick={() => onSelect(index, ci)}
          className={cn(
            "font-mono text-xs px-4 py-2 border-r border-b border-border max-w-[420px] truncate cursor-default",
            v === null && "text-muted italic",
            v !== null && numeric[ci] && "text-right text-arc",
            selectedCol === ci && "outline-2 outline-arc -outline-offset-2 bg-arc/12"
          )}
        >
          {v === null ? empty : v === "" ? "''" : v.length > 200 ? v.slice(0, 200) + "…" : v}
        </td>
      ))}
    </tr>
  );
});

/** One result set with its filter, sorting, export and cell inspector. Give it a new `key` for each result. */
export function ResultGrid({
  result,
  dbName,
  empty = "NULL",
  onToast,
}: {
  result: QueryResultSet;
  dbName: string;
  /** What a cell without a value shows. */
  empty?: string;
  onToast: (msg: string, bad?: boolean) => void;
}) {
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [rowLimit, setRowLimit] = useState(PAGE);
  const [selected, setSelected] = useState<{ r: number; c: number } | null>(null);

  const needle = useDeferredValue(filter).trim().toLowerCase();
  const numeric = useMemo(() => result.columns.map((c) => isNumericType(c.type)), [result]);
  const rows = useMemo(() => {
    let list = result.rows.map((row, i) => ({ row, i }));
    if (needle) list = list.filter(({ row }) => row.some((v) => v !== null && v.toLowerCase().includes(needle)));
    if (sort) {
      const { col, dir } = sort;
      list.sort((a, b) => {
        const x = a.row[col];
        const y = b.row[col];
        if (x === null && y === null) return 0;
        if (x === null) return 1;
        if (y === null) return -1;
        return dir * compareCells(x, y, numeric[col]);
      });
    }
    return list;
  }, [result, needle, sort, numeric]);
  const shown = rows.slice(0, rowLimit);

  useEffect(() => {
    setSelected((s) => (s && rows.some(({ i }) => i === s.r) ? s : null));
  }, [rows]);

  const select = useCallback((r: number, c: number) => setSelected({ r, c }), []);

  const moveSelection = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || !shown.length || !result.columns.length) return;
    const step = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = selected ? shown.findIndex(({ i }) => i === selected.r) : -1;
    const next = shown[at < 0 ? 0 : Math.min(shown.length - 1, Math.max(0, at + step[0]))].i;
    const col = at < 0 ? 0 : Math.min(result.columns.length - 1, Math.max(0, selected!.c + step[1]));
    select(next, col);
    e.currentTarget.querySelector(`[data-cell="${next}:${col}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(done);
    } catch {
      onToast("Could not copy. Your browser blocked access to the clipboard.", true);
    }
  };

  const fileName = () => `${dbName}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}`;
  const cell =
    selected && rows.some(({ i }) => i === selected.r)
      ? { col: result.columns[selected.c], val: result.rows[selected.r][selected.c] }
      : null;

  return (
    <>
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border flex-wrap">
        <OgInput
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter rows…"
          aria-label="Filter result rows"
          className="og-input--sm w-60"
        />
        <span className="text-xs text-muted" role="status">
          {needle
            ? `${rows.length.toLocaleString()} of ${result.rows.length.toLocaleString()} rows`
            : `${result.rows.length.toLocaleString()} rows`}
        </span>
        {result.truncated && (
          <OgBadge variant="warning">
            first {result.rows.length.toLocaleString()} of {result.rowCount.toLocaleString()} rows
          </OgBadge>
        )}
        <span className="flex-1" />
        <OgButton
          size="sm"
          onClick={() =>
            copy(
              [
                result.columns.map((c) => tsvCell(c.name)).join("\t"),
                ...rows.map(({ row }) => row.map(tsvCell).join("\t")),
              ].join("\n"),
              `Copied ${rows.length} rows`
            )
          }
        >
          Copy rows
        </OgButton>
        <MoreMenu label="Download these rows" size="sm">
          <OgMenuItem
            onClick={() =>
              downloadBlob(
                fileName() + ".csv",
                [
                  result.columns.map((c) => csvCell(c.name)).join(","),
                  ...rows.map(({ row }) => row.map(csvCell).join(",")),
                ].join("\r\n"),
                "text/csv;charset=utf-8"
              )
            }
          >
            Download as CSV
          </OgMenuItem>
          <OgMenuItem
            onClick={() => {
              const keys = uniqueNames(result.columns.map((c) => c.name));
              downloadBlob(
                fileName() + ".json",
                JSON.stringify(
                  rows.map(({ row }) => Object.fromEntries(keys.map((k, i) => [k, row[i]]))),
                  null,
                  2
                ),
                "application/json"
              );
            }}
          >
            Download as JSON
          </OgMenuItem>
        </MoreMenu>
      </div>

      <div
        className="overflow-auto max-h-[55vh] scroll-pt-14 scroll-pl-16"
        tabIndex={0}
        role="region"
        aria-label="Rows. Use the arrow keys to move between cells."
        onKeyDown={moveSelection}
      >
        <table className="border-separate border-spacing-0 text-xs w-max min-w-full">
          <thead>
            <tr>
              <th className="sticky top-0 left-0 z-20 bg-card-2 px-4 py-2 text-right text-xs text-muted border-r border-b border-border">
                #
              </th>
              {result.columns.map((c, ci) => {
                const dir = sort?.col === ci ? sort.dir : 0;
                return (
                  <th
                    key={ci}
                    aria-sort={dir ? (dir > 0 ? "ascending" : "descending") : undefined}
                    className="sticky top-0 z-10 bg-card-2 p-0 text-left border-r border-b border-border hover:bg-card"
                  >
                    <button
                      type="button"
                      title={`Sort by ${c.name}`}
                      onClick={() => setSort(!dir ? { col: ci, dir: 1 } : dir > 0 ? { col: ci, dir: -1 } : null)}
                      className="w-full px-4 py-2 text-left cursor-pointer -outline-offset-2"
                    >
                      <span className="block font-mono font-semibold text-foreground">
                        {c.name}
                        {dir ? (dir > 0 ? " ▲" : " ▼") : ""}
                      </span>
                      <span className="block text-xs font-normal text-muted">{c.type}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ row, i }) => (
              <GridRow
                key={i}
                row={row}
                index={i}
                numeric={numeric}
                selectedCol={selected?.r === i ? selected.c : -1}
                empty={empty}
                onSelect={select}
              />
            ))}
          </tbody>
        </table>
        {rows.length > rowLimit && (
          <div className="p-3 text-center">
            <OgButton size="sm" onClick={() => setRowLimit(Infinity)}>
              Show all {rows.length.toLocaleString()} rows
            </OgButton>
          </div>
        )}
        {rows.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-6 text-xs text-muted">
            {result.rows.length ? "No rows match the filter." : "No rows."}
            {result.rows.length > 0 && <OgButton size="sm" onClick={() => setFilter("")}>Clear filter</OgButton>}
          </div>
        )}
      </div>

      {selected && cell && (
        <div className="border-t border-border bg-card-2/35 px-4 py-3 flex flex-col gap-2">
          <div className="flex items-center gap-2 text-xs">
            <b>{cell.col.name}</b>
            <span className="text-muted">
              {cell.col.type && `${cell.col.type} · `}row {selected.r + 1}
              {cell.val !== null ? ` · ${cell.val.length.toLocaleString()} chars` : ""}
            </span>
            <span className="flex-1" />
            <OgButton size="sm" onClick={() => copy(cell.val ?? "", "Copied")}>Copy value</OgButton>
            <OgButton icon size="sm" variant="ghost" aria-label="Close cell details" onClick={() => setSelected(null)}>
              <X className="w-4 h-4" aria-hidden="true" />
            </OgButton>
          </div>
          <pre
            tabIndex={0}
            className={cn(
              "og-surface og-surface--inset m-0 max-h-56 overflow-auto border border-border rounded-lg p-3 font-mono text-xs whitespace-pre-wrap break-words",
              cell.val === null && "text-muted italic"
            )}
          >
            {prettyCell(cell.val, cell.col.type, empty)}
          </pre>
        </div>
      )}
    </>
  );
}
