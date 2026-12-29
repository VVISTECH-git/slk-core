"use client";

import { usePreferences } from "@/components/preferences-provider";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";

import {
  Cell,
  ColumnsControl,
  FilterChips,
  FilterControl,
  HeaderCell,
  Pager,
  activeFilters,
  useColumnDrag,
  type Filters,
} from "@/components/grid";
import { useColumnOrder, useColumnWidths, useVisibleColumns } from "@/lib/column-widths";
import {
  Button,
  ConfirmDialog,
  Drawer,
  Field,
  RowMenu,
  ToastBar,
  inputClass,
  useToast,
} from "@/components/ui";
import type { BaleCuttingEventRow, BaleRow, ClothItemRow, SupplierRow } from "@/lib/bales";

import { BALE_TYPES, UOMS } from "./constants";
import {
  createBale,
  generateQrCodes,
  getBaleCuttingHistory,
  markBaleReturned,
  markCuttingComplete,
  recordThaans,
  setBaleType,
  updateBale,
  type ActionResult,
  type BaleDraft,
  type BaleEditDraft,
} from "./actions";

const STATUS_LABEL: Record<BaleRow["status"], string> = {
  awaiting_cutting: "Awaiting piece cutting",
  cutting_in_progress: "Piece cutting in progress",
  cut: "Piece cutting complete",
  returned: "Returned",
};

const STATUS_STYLE: Record<BaleRow["status"], { background: string; color: string }> = {
  awaiting_cutting: { background: "var(--warn-soft)", color: "var(--warn)" },
  cutting_in_progress: { background: "var(--off-soft)", color: "var(--off)" },
  cut: { background: "var(--ok-soft)", color: "var(--ok)" },
  returned: { background: "var(--brick-soft)", color: "var(--brick)" },
};

/**
 * Bale Intake's own grid, on the same furniture Product Management's is
 * built from (`@/components/grid`) — resizable, reorderable, hideable
 * columns, a filter panel, and the same `Pager` that screen uses, so a
 * year of bales doesn't mean a year of scrolling.
 */
const COLUMNS = [
  { key: "code", label: "Bale ID", width: 90 },
  { key: "supplierName", label: "Supplier", width: 150 },
  { key: "invoiceNumber", label: "Bill No", width: 100 },
  { key: "invoiceDate", label: "Bill Date", width: 120 },
  { key: "type", label: "Type", width: 100 },
  { key: "itemName", label: "Item", width: 200 },
  { key: "gradeCode", label: "Code", width: 80 },
  { key: "quantity", label: "Quantity", width: 110 },
  { key: "baleCount", label: "Bales", width: 70 },
  { key: "perThaanMetres", label: "Per Piece Mtr", width: 120 },
  { key: "billEntryDate", label: "Bill Entry Date", width: 130 },
  { key: "invoiceAmount", label: "Bill Amount", width: 120 },
  { key: "status", label: "Status", width: 210 },
  { key: "thaans", label: "Pieces", width: 150 },
  { key: "records", label: "Records", width: 260 },
  { key: "notes", label: "Remarks", width: 180 },
] as const;

type ColumnKey = (typeof COLUMNS)[number]["key"];
const COLUMN_KEYS: readonly string[] = COLUMNS.map((c) => c.key);
const NUMERIC = new Set<ColumnKey>([
  "quantity",
  "baleCount",
  "thaans",
  "perThaanMetres",
  "invoiceAmount",
]);
const ACTIONS_WIDTH = 72;

/** The columns a filter dropdown actually makes sense for — not a unique code or a date. */
const FILTERABLE = new Set<ColumnKey>(["supplierName", "type", "itemName", "status"]);

function cellText(row: BaleRow, key: ColumnKey): string {
  switch (key) {
    case "code":
      return row.code;
    case "supplierName":
      return row.supplierName;
    case "invoiceNumber":
      return row.invoiceNumber ?? "";
    case "invoiceDate":
      return row.invoiceDateDisplay ?? "";
    case "type":
      return row.type;
    case "itemName":
      return row.itemName;
    case "gradeCode":
      return row.gradeCode ?? "";
    case "quantity":
      return String(row.metresReceived);
    case "baleCount":
      return String(row.baleCount);
    case "perThaanMetres":
      return row.perThaanMetres === null ? "" : String(row.perThaanMetres);
    case "billEntryDate":
      return row.billEntryDate;
    case "invoiceAmount":
      return row.invoiceAmount === null ? "" : String(row.invoiceAmount);
    case "status":
      return STATUS_LABEL[row.status];
    case "thaans":
      return String(row.thaanCount);
    case "records":
      return row.records.map((r) => r.code).join(", ");
    case "notes":
      return row.notes ?? "";
  }
}

function sortValue(row: BaleRow, key: ColumnKey): string | number {
  switch (key) {
    case "quantity":
      return row.metresReceived;
    case "baleCount":
      return row.baleCount;
    case "thaans":
      return row.thaanCount;
    case "records":
      return row.records.length;
    case "perThaanMetres":
      return row.perThaanMetres ?? -1;
    case "invoiceAmount":
      return row.invoiceAmount ?? -1;
    case "billEntryDate":
      return row.billEntryDateOn;
    case "invoiceDate":
      return row.invoiceDate ?? "";
    default:
      return cellText(row, key).toLowerCase();
  }
}

function todayIsoDate(): string {
  return new Date().toLocaleDateString("en-CA");
}

function draftFrom(row: BaleRow): BaleDraft {
  return {
    supplierId: row.supplierId,
    billEntryDate: row.billEntryDateOn,
    transporter: row.transporter ?? "",
    invoiceNumber: row.invoiceNumber ?? "",
    invoiceDate: row.invoiceDate ?? "",
    invoiceAmount: row.invoiceAmount === null ? "" : String(row.invoiceAmount),
    type: row.type,
    metresReceived: String(row.metresReceived),
    uom: row.uom,
    itemId: row.itemId,
    gradeCode: row.gradeCode ?? "",
    baleCount: String(row.baleCount),
    notes: row.notes ?? "",
    needsSecondPrint: row.needsSecondPrint,
  };
}

/**
 * Kora to Shelf, step one: receiving a bale.
 *
 * Deliberately its own screen, its own table, its own everything — not a
 * tab bolted onto Product Management. A bale has no design and no colour
 * yet; joining it to that screen would mean pretending it does.
 */
export function Bales({
  rows,
  suppliers,
  clothItems,
}: {
  rows: BaleRow[];
  suppliers: SupplierRow[];
  clothItems: ClothItemRow[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [toast, showToast] = useToast();
  const [adding, setAdding] = useState(false);
  const [cutting, setCutting] = useState<BaleRow | null>(null);
  const [editing, setEditing] = useState<BaleRow | null>(null);
  const [duplicating, setDuplicating] = useState<BaleRow | null>(null);
  const [confirming, setConfirming] = useState<
    { kind: "generateQr" | "markReturned" | "markCuttingComplete"; bale: BaleRow } | null
  >(null);

  function run(action: () => Promise<ActionResult>, onOk?: () => void) {
    start(async () => {
      const result = await action();
      showToast(result);
      if (result.ok) {
        onOk?.();
        router.refresh();
      }
    });
  }

  const awaitingCutting = rows.filter((r) => r.status === "awaiting_cutting").length;
  const canAdd = suppliers.length > 0 && clothItems.length > 0;

  const [filters, setFilters] = useState<Filters<ColumnKey>>({});
  const [sort, setSort] = useState<{ key: ColumnKey; dir: 1 | -1 } | null>(null);
  const [page, setPage] = useState(1);

  const { visible, setVisible, reset: resetColumns, chosen: columnsChosen } = useVisibleColumns(
    "bales",
    COLUMN_KEYS,
  );
  const { widths, setWidth, reset: resetWidths, resized } = useColumnWidths("bales");
  const { order, move, reset: resetOrder, ordered } = useColumnOrder("bales", COLUMN_KEYS);

  const columns = order
    .map((key) => COLUMNS.find((c) => c.key === key))
    .filter((c): c is (typeof COLUMNS)[number] => c !== undefined && visible.has(c.key));

  const drag = useColumnDrag<ColumnKey>(
    columns.map((c) => c.key),
    move,
  );

  const widthOf = (c: { key: ColumnKey; width: number }) => widths[c.key] ?? c.width;

  const valuesFor = (key: ColumnKey): string[] =>
    NUMERIC.has(key) ? [] : [...new Set(rows.map((r) => cellText(r, key)))].sort();

  const filtered = useMemo(() => {
    let out = rows.filter((row) => {
      for (const [key, want] of Object.entries(filters)) {
        if (want === undefined || want.length === 0) continue;
        if (!want.includes(cellText(row, key as ColumnKey))) return false;
      }
      return true;
    });

    if (sort !== null) {
      const { key, dir } = sort;
      out = [...out].sort((a, b) => {
        const x = sortValue(a, key);
        const y = sortValue(b, key);
        if (x < y) return -dir;
        if (x > y) return dir;
        return 0;
      });
    }

    return out;
  }, [rows, filters, sort]);

  const active = activeFilters(filters);

  const { preferences } = usePreferences();
  const PER_PAGE = preferences.pageSize;

  const pages = Math.max(1, Math.ceil(filtered.length / PER_PAGE));
  const currentPage = Math.min(page, pages);
  const pageFrom = (currentPage - 1) * PER_PAGE;
  const pageRows = filtered.slice(pageFrom, pageFrom + PER_PAGE);

  return (
    <div className="flex h-screen flex-col overflow-hidden px-8 py-8">
      <header className="relative z-30 mb-5 flex flex-none flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h1 className="text-[24px] font-semibold tracking-tight text-ink">Bale Intake</h1>
          <p className="mt-0.5 text-[13px] text-muted">
            Kora cloth received from suppliers. {rows.length} bale{rows.length === 1 ? "" : "s"}{" "}
            recorded{awaitingCutting > 0 ? `, ${awaitingCutting} awaiting cutting` : ""}.
          </p>
        </div>

        {canAdd && (
          <Button tone="primary" onClick={() => setAdding(true)}>
            Add bale
          </Button>
        )}

        <FilterControl
          columns={COLUMNS.filter((c) => FILTERABLE.has(c.key))}
          valuesFor={valuesFor}
          filters={filters}
          onChange={(key, values) => setFilters((prev) => ({ ...prev, [key]: values }))}
          onClearAll={() => setFilters({})}
        />

        <ColumnsControl
          columns={COLUMNS}
          order={order}
          visible={visible}
          onChange={setVisible}
          onMove={move}
          chosen={columnsChosen}
          resized={resized}
          ordered={ordered}
          onResetColumns={resetColumns}
          onResetWidths={resetWidths}
          onResetOrder={resetOrder}
        />
      </header>

      <FilterChips
        columns={COLUMNS}
        filters={filters}
        onRemove={(key) =>
          setFilters((prev) => {
            const { [key]: _drop, ...rest } = prev;
            return rest;
          })
        }
        onClearAll={() => setFilters({})}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-rule bg-surface">
        {!canAdd ? (
          <p className="px-4 py-16 text-center text-[13px] text-muted">
            {suppliers.length === 0 && (
              <>
                No suppliers on file yet.{" "}
                <Link href="/suppliers" className="text-brick underline">
                  Add one
                </Link>
                .
              </>
            )}
            {suppliers.length === 0 && clothItems.length === 0 && <br />}
            {clothItems.length === 0 && (
              <>
                No cloth items on file yet.{" "}
                <Link href="/items" className="text-brick underline">
                  Add one
                </Link>
                .
              </>
            )}
          </p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-16 text-center text-[13px] text-muted">
            No bales recorded yet. Add the first one to get started.
          </p>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto">
            <table
              className="w-full table-fixed text-[13.5px]"
              style={{ minWidth: columns.reduce((sum, c) => sum + widthOf(c), 0) + ACTIONS_WIDTH }}
            >
              <thead>
                <tr>
                  <th
                    style={{ width: ACTIONS_WIDTH }}
                    className="sticky top-0 z-20 border-b border-rule bg-surface px-3 py-2.5 text-left text-[12px] font-medium text-muted"
                  >
                    Actions
                  </th>
                  {columns.map((c) => (
                    <HeaderCell
                      key={c.key}
                      column={c}
                      width={widthOf(c)}
                      numeric={NUMERIC.has(c.key)}
                      sortDir={sort?.key === c.key ? sort.dir : null}
                      onSort={() =>
                        setSort((prev) =>
                          prev?.key === c.key
                            ? { key: c.key, dir: prev.dir === 1 ? -1 : 1 }
                            : { key: c.key, dir: 1 },
                        )
                      }
                      onResize={(w) => setWidth(c.key, w)}
                      drag={drag}
                      className={
                        drag.active !== null && drag.before === "end" && c.key === columns[columns.length - 1]?.key
                          ? "shadow-[inset_-2px_0_0_0_var(--brick)]"
                          : ""
                      }
                    />
                  ))}
                </tr>
              </thead>

              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={columns.length + 1} className="px-4 py-16 text-center">
                      <p className="text-[13.5px] text-muted">
                        No bales match {active.length > 0 ? "these filters" : "that"}.
                      </p>
                    </td>
                  </tr>
                ) : (
                  pageRows.map((r) => (
                    <tr
                      key={r.id}
                      id={`bale-${r.code}`}
                      onClick={() => setEditing(r)}
                      className="h-11 cursor-pointer border-b border-rule last:border-b-0 hover:bg-surface-2"
                    >
                      <td className="px-3 text-left" onClick={(e) => e.stopPropagation()}>
                        <RowMenu
                          label={r.code}
                          items={[
                            {
                              label: "Duplicate",
                              disabled: pending,
                              onSelect: () => setDuplicating(r),
                            },
                            {
                              label: "Record Pieces Cut",
                              disabled: pending || r.status === "cut" || r.status === "returned",
                              hint:
                                r.status === "cut" || r.status === "returned"
                                  ? "Already cut, or returned to the supplier."
                                  : undefined,
                              onSelect: () => setCutting(r),
                            },
                            {
                              label: "Mark cutting complete",
                              disabled: pending || r.status !== "cutting_in_progress",
                              hint:
                                r.status !== "cutting_in_progress"
                                  ? "Only once at least one piece has been recorded, and before it's already marked cut."
                                  : undefined,
                              onSelect: () => setConfirming({ kind: "markCuttingComplete", bale: r }),
                            },
                            {
                              label: "Generate QR codes",
                              disabled: pending || r.qrGeneratedCount >= r.thaanCount || r.thaanCount === 0,
                              hint:
                                r.thaanCount === 0
                                  ? "This bale hasn't been cut yet."
                                  : r.qrGeneratedCount >= r.thaanCount
                                    ? "Every piece from this bale already has a code."
                                    : undefined,
                              onSelect: () => setConfirming({ kind: "generateQr", bale: r }),
                            },
                            {
                              label: "Print QR codes",
                              disabled: r.qrGeneratedCount === 0,
                              hint:
                                r.qrGeneratedCount === 0
                                  ? "No pieces here have a QR code yet."
                                  : undefined,
                              onSelect: () => router.push(`/thaans/print/${r.id}`),
                            },
                            {
                              label: "Mark returned",
                              danger: true,
                              disabled: pending || r.status !== "awaiting_cutting",
                              hint:
                                r.status !== "awaiting_cutting"
                                  ? "Only a bale still awaiting cutting can be returned."
                                  : undefined,
                              onSelect: () => setConfirming({ kind: "markReturned", bale: r }),
                            },
                          ]}
                        />
                      </td>

                      {columns.map((c) => {
                        if (c.key === "type") {
                          return (
                            <Cell key={c.key} title={r.type}>
                              <InlineTypeCell
                                value={r.type}
                                busy={pending}
                                onPick={(type) => run(() => setBaleType(r.id, type))}
                              />
                            </Cell>
                          );
                        }

                        if (c.key === "status") {
                          const who =
                            r.status === "cut"
                              ? r.cutByName
                              : r.status === "returned"
                                ? r.returnedByName
                                : null;
                          return (
                            <Cell
                              key={c.key}
                              title={who === null ? STATUS_LABEL[r.status] : `${STATUS_LABEL[r.status]} by ${who}`}
                            >
                              <span
                                className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                                style={STATUS_STYLE[r.status]}
                              >
                                {STATUS_LABEL[r.status]}
                              </span>
                            </Cell>
                          );
                        }

                        if (c.key === "records") {
                          // Bale → record → product code, each a link; the
                          // bale's own rows in Stock Records are one more.
                          return (
                            <Cell key={c.key} title={r.records.map((x) => `${x.code} ${x.name}`).join("; ")}>
                              {r.records.length === 0 ? (
                                "—"
                              ) : (
                                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  {r.records.map((x) => (
                                    <span key={x.colourwayId} className="whitespace-nowrap">
                                      <Link href={`/records?q=${encodeURIComponent(x.code)}`} className="font-mono text-brick underline">
                                        {x.code}
                                      </Link>
                                      {x.productCode !== null && (
                                        <span className="font-mono text-muted"> · {x.productCode}</span>
                                      )}
                                      <span className="text-muted"> ({x.count})</span>
                                    </span>
                                  ))}
                                  <Link href={`/thaans?q=${encodeURIComponent(r.code)}`} className="text-[11.5px] text-muted underline">
                                    Stock Records
                                  </Link>
                                </span>
                              )}
                            </Cell>
                          );
                        }

                        if (c.key === "thaans") {
                          const qrLabel = r.qrGeneratedCount >= r.thaanCount ? "QR ready" : "QR pending";
                          const qrTitle =
                            r.qrGeneratedCount >= r.thaanCount && r.qrGeneratedByName !== null
                              ? `${qrLabel} — generated by ${r.qrGeneratedByName}`
                              : qrLabel;
                          return (
                            <Cell key={c.key} title={r.thaanCount === 0 ? "—" : qrTitle}>
                              {r.thaanCount === 0 ? (
                                "—"
                              ) : (
                                <>
                                  {r.thaanCount}{" "}
                                  <span
                                    className="rounded px-1.5 py-0.5 text-[11px] font-medium"
                                    style={
                                      r.qrGeneratedCount >= r.thaanCount
                                        ? { background: "var(--ok-soft)", color: "var(--ok)" }
                                        : { background: "var(--warn-soft)", color: "var(--warn)" }
                                    }
                                  >
                                    {qrLabel}
                                  </span>
                                </>
                              )}
                            </Cell>
                          );
                        }

                        if (c.key === "quantity") {
                          return (
                            <Cell key={c.key} numeric title={`${r.metresReceived} ${r.uom}`}>
                              {r.metresReceived.toLocaleString("en-IN")} {r.uom}
                            </Cell>
                          );
                        }

                        if (c.key === "itemName") {
                          return (
                            <Cell key={c.key} title={[r.itemName, r.notes].filter(Boolean).join(" — ")}>
                              {r.itemName}
                            </Cell>
                          );
                        }

                        if (c.key === "perThaanMetres") {
                          return (
                            <Cell key={c.key} numeric title={r.perThaanMetres === null ? "" : String(r.perThaanMetres)}>
                              {r.perThaanMetres === null ? "—" : r.perThaanMetres.toLocaleString("en-IN")}
                            </Cell>
                          );
                        }

                        if (c.key === "invoiceAmount") {
                          return (
                            <Cell key={c.key} numeric title={r.invoiceAmount === null ? "" : `₹${r.invoiceAmount}`}>
                              {r.invoiceAmount === null
                                ? "—"
                                : `₹${r.invoiceAmount.toLocaleString("en-IN")}`}
                            </Cell>
                          );
                        }

                        return (
                          <Cell
                            key={c.key}
                            numeric={NUMERIC.has(c.key)}
                            title={cellText(r, c.key)}
                            className={c.key === "code" ? "font-mono text-ink" : ""}
                          >
                            {cellText(r, c.key)}
                          </Cell>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        )}

        {canAdd && rows.length > 0 && filtered.length > 0 && (
          <Pager total={filtered.length} page={currentPage} perPage={PER_PAGE} onPage={setPage} />
        )}
      </div>

      {adding && (
        <AddDrawer
          suppliers={suppliers}
          clothItems={clothItems}
          pending={pending}
          onClose={() => setAdding(false)}
          onRun={run}
        />
      )}

      {duplicating !== null && (
        <AddDrawer
          suppliers={suppliers}
          clothItems={clothItems}
          pending={pending}
          initial={draftFrom(duplicating)}
          onClose={() => setDuplicating(null)}
          onRun={run}
        />
      )}

      {editing !== null && (
        <EditDrawer
          bale={editing}
          clothItems={clothItems}
          pending={pending}
          onClose={() => setEditing(null)}
          onRun={run}
        />
      )}

      {cutting !== null && (
        <CutDrawer bale={cutting} pending={pending} onClose={() => setCutting(null)} onRun={run} />
      )}

      {confirming !== null && confirming.kind === "generateQr" && (
        <ConfirmDialog
          title={`Generate QR codes for ${confirming.bale.code}?`}
          description={(() => {
            const remaining = confirming.bale.thaanCount - confirming.bale.qrGeneratedCount;
            const already = confirming.bale.qrGeneratedCount;
            return `Assigns a permanent code to the ${remaining} piece${remaining === 1 ? "" : "s"} still waiting on one${
              already > 0 ? ` — the ${already} already coded ${already === 1 ? "stays" : "stay"} untouched` : ""
            }. This can't be undone — a code, once generated, is fixed.`;
          })()}
          confirmLabel="Generate"
          pending={pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() =>
            run(() => generateQrCodes(confirming.bale.id), () => setConfirming(null))
          }
        />
      )}

      {confirming !== null && confirming.kind === "markReturned" && (
        <ConfirmDialog
          title={`Mark ${confirming.bale.code} returned?`}
          description="Records this bale as sent back to the supplier. It can no longer be cut."
          confirmLabel="Mark returned"
          danger
          pending={pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() =>
            run(() => markBaleReturned(confirming.bale.id), () => setConfirming(null))
          }
        />
      )}

      {confirming !== null && confirming.kind === "markCuttingComplete" && (
        <ConfirmDialog
          title={`Mark ${confirming.bale.code} cut?`}
          description={`Closes cutting out at the ${confirming.bale.thaanCount} piece${confirming.bale.thaanCount === 1 ? "" : "s"} recorded so far. Nothing more can be cut from this bale afterward.`}
          confirmLabel="Mark cut"
          pending={pending}
          onCancel={() => setConfirming(null)}
          onConfirm={() =>
            run(() => markCuttingComplete(confirming.bale.id), () => setConfirming(null))
          }
        />
      )}

      <ToastBar toast={toast} onDismiss={() => showToast(null)} />
    </div>
  );
}

/**
 * The fields shared by adding a bale, duplicating one, and editing one —
 * everything but the supplier, which only Add can set.
 */
function BaleFields<D extends Omit<BaleDraft, "supplierId">>({
  draft,
  set,
  clothItems,
}: {
  draft: D;
  set: <K extends keyof D>(key: K, value: D[K]) => void;
  clothItems: ClothItemRow[];
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-4">
        <Field
          label="Bill entry date"
          hint="When you're entering this — not the invoice's own date. Back-date it for an old bale."
        >
          <input
            type="date"
            className={inputClass}
            value={draft.billEntryDate}
            onChange={(e) => set("billEntryDate", e.target.value)}
          />
        </Field>
        <Field label="Type">
          <select className={inputClass} value={draft.type} onChange={(e) => set("type", e.target.value)}>
            <option value="">Choose…</option>
            {BALE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Field label="Bill No" hint="Leave blank if it hasn't arrived yet.">
          <input
            className={inputClass}
            value={draft.invoiceNumber}
            onChange={(e) => set("invoiceNumber", e.target.value)}
          />
        </Field>
        <Field label="Bill Date">
          <input
            type="date"
            className={inputClass}
            value={draft.invoiceDate}
            onChange={(e) => set("invoiceDate", e.target.value)}
          />
        </Field>
        <Field label="Bill amount" hint="The bill's own total, in ₹.">
          <input
            type="number"
            min="0"
            step="0.01"
            className={inputClass}
            value={draft.invoiceAmount}
            onChange={(e) => set("invoiceAmount", e.target.value)}
          />
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Field label="Quantity received">
          <input
            type="number"
            min="0"
            step="0.01"
            className={inputClass}
            value={draft.metresReceived}
            onChange={(e) => set("metresReceived", e.target.value)}
          />
        </Field>
        <Field label="Unit">
          <select className={inputClass} value={draft.uom} onChange={(e) => set("uom", e.target.value)}>
            {UOMS.map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Number of bales">
          <input
            type="number"
            min="1"
            step="1"
            className={inputClass}
            value={draft.baleCount}
            onChange={(e) => set("baleCount", e.target.value)}
          />
        </Field>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <div className="col-span-2">
          <Field label="Item" hint="Not on the list? Add it from Cloth Items first.">
            <select className={inputClass} value={draft.itemId} onChange={(e) => set("itemId", e.target.value)}>
              <option value="">Choose…</option>
              {clothItems
                .filter((i) => i.status === "active" || i.id === draft.itemId)
                .map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                    {i.status === "inactive" ? " (inactive)" : ""}
                  </option>
                ))}
            </select>
          </Field>
        </div>
        <Field label="Code" hint="identifier">
          <input
            className={inputClass}
            value={draft.gradeCode}
            onChange={(e) => set("gradeCode", e.target.value)}
          />
        </Field>
      </div>

      <label className="flex items-center gap-2 text-[13px] text-ink-2">
        <input
          type="checkbox"
          checked={draft.needsSecondPrint}
          onChange={(e) => set("needsSecondPrint", e.target.checked)}
        />
        Needs Second Print — unchecked, its pieces skip straight from Print to Nellateeta
      </label>

      <Field label="Remarks" hint="Anything else worth recording about this entry.">
        <textarea
          className={inputClass}
          rows={2}
          value={draft.notes}
          onChange={(e) => set("notes", e.target.value)}
        />
      </Field>
    </div>
  );
}

function AddDrawer({
  suppliers,
  clothItems,
  pending,
  initial,
  onClose,
  onRun,
}: {
  suppliers: SupplierRow[];
  clothItems: ClothItemRow[];
  pending: boolean;
  /** Set when opened as "Duplicate" — the same fields as the row it was copied from. */
  initial?: BaleDraft;
  onClose: () => void;
  onRun: (action: () => Promise<ActionResult>, onOk?: () => void) => void;
}) {
  const [draft, setDraft] = useState<BaleDraft>(
    initial !== undefined
      ? { ...initial, billEntryDate: todayIsoDate() }
      : {
          supplierId: "",
          billEntryDate: todayIsoDate(),
          transporter: "",
          invoiceNumber: "",
          invoiceDate: "",
          invoiceAmount: "",
          type: "",
          metresReceived: "",
          uom: "Mtrs",
          itemId: "",
          gradeCode: "",
          baleCount: "1",
          notes: "",
          needsSecondPrint: true,
        },
  );

  const set = <K extends keyof BaleDraft>(key: K, value: BaleDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const valid =
    draft.supplierId !== "" && draft.itemId !== "" && draft.type !== "" && Number(draft.metresReceived) > 0;

  return (
    <Drawer
      open
      title={initial === undefined ? "New bale" : "Duplicate bale"}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            tone="primary"
            disabled={pending || !valid}
            onClick={() => onRun(() => createBale(draft), onClose)}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Supplier">
          <select
            className={inputClass}
            value={draft.supplierId}
            onChange={(e) => set("supplierId", e.target.value)}
            autoFocus
          >
            <option value="">Choose…</option>
            {suppliers
              .filter((s) => s.status === "active" || s.id === draft.supplierId)
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.status === "inactive" ? " (inactive)" : ""}
                </option>
              ))}
          </select>
        </Field>

        <BaleFields draft={draft} set={set} clothItems={clothItems} />
      </div>
    </Drawer>
  );
}

function EditDrawer({
  bale,
  clothItems,
  pending,
  onClose,
  onRun,
}: {
  bale: BaleRow;
  clothItems: ClothItemRow[];
  pending: boolean;
  onClose: () => void;
  onRun: (action: () => Promise<ActionResult>, onOk?: () => void) => void;
}) {
  const [draft, setDraft] = useState<BaleEditDraft>(draftFrom(bale));

  const set = <K extends keyof BaleEditDraft>(key: K, value: BaleEditDraft[K]) =>
    setDraft((prev) => ({ ...prev, [key]: value }));

  const valid = draft.itemId !== "" && draft.type !== "" && Number(draft.metresReceived) > 0;

  return (
    <Drawer
      open
      title={bale.code}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            tone="primary"
            disabled={pending || !valid}
            onClick={() => onRun(() => updateBale(bale.id, draft), onClose)}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label="Supplier" hint="Fixed — the bale's own code already carries this supplier's letter.">
          <input className={inputClass} value={bale.supplierName} disabled />
        </Field>

        <BaleFields draft={draft} set={set} clothItems={clothItems} />
      </div>
    </Drawer>
  );
}

function CutDrawer({
  bale,
  pending,
  onClose,
  onRun,
}: {
  bale: BaleRow;
  pending: boolean;
  onClose: () => void;
  onRun: (action: () => Promise<ActionResult>, onOk?: () => void) => void;
}) {
  const [thaanCount, setThaanCount] = useState("");

  const valid = Number.isInteger(Number(thaanCount)) && Number(thaanCount) > 0;

  const [history, setHistory] = useState<BaleCuttingEventRow[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    void getBaleCuttingHistory(bale.id).then((rows) => {
      if (!cancelled) setHistory(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [bale.id]);

  return (
    <Drawer
      open
      title={`Record Pieces Cut from ${bale.code}`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            tone="primary"
            disabled={pending || !valid}
            onClick={() => onRun(() => recordThaans(bale.id, thaanCount), onClose)}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {bale.thaanCount > 0 && (
          <p className="text-[13px] text-muted">
            {bale.thaanCount} piece{bale.thaanCount === 1 ? "" : "s"} recorded so far.
          </p>
        )}
        <Field
          label="Number of Pieces"
          hint="How many pieces were just cut — the whole bale or only part of it. Recording again later adds more; nothing here closes the bale out."
        >
          <input
            type="number"
            min="1"
            step="1"
            autoFocus
            className={inputClass}
            value={thaanCount}
            onChange={(e) => setThaanCount(e.target.value)}
          />
        </Field>

        <section>
          <h3 className="mb-2 text-[13px] font-semibold text-ink">
            Cutting history{history !== null && history.length > 0 ? ` (${history.length})` : ""}
          </h3>
          {history === null ? (
            <p className="text-[13px] text-muted">Loading…</p>
          ) : history.length === 0 ? (
            <p className="text-[13px] text-muted">Nothing recorded yet.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {history.map((h) => (
                <div key={h.id} className="flex items-center justify-between text-[13px]">
                  <span className="text-ink-2">{h.actorName ?? "Unknown"}</span>
                  <span className="text-muted">{h.recordedAt}</span>
                  <span className="font-mono text-ink-2 tabular-nums">
                    +{h.count} piece{h.count === 1 ? "" : "s"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </Drawer>
  );
}

/**
 * Type, changeable where it sits — same reasoning as Product Management's
 * own inline lookup cells: five values is not worth a six-field drawer.
 * A simplified version of that cell rather than a reuse of it: Type is
 * never unset, so there's no "Not set" option to offer.
 */
function InlineTypeCell({
  value,
  busy,
  onPick,
}: {
  value: string;
  busy: boolean;
  onPick: (type: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (!open) return;

    const r = anchor.current?.getBoundingClientRect();
    if (r) {
      const height = menu.current?.offsetHeight ?? 200;
      const below = window.innerHeight - r.bottom;
      setAt({
        top: below < height + 8 ? Math.max(8, r.top - height - 4) : r.bottom + 4,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 168)),
      });
    }

    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (anchor.current?.contains(t) || menu.current?.contains(t)) return;
      setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    function onScroll(e: Event) {
      if (menu.current?.contains(e.target as Node)) return;
      setOpen(false);
    }
    function away() {
      setOpen(false);
    }

    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", away);

    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", away);
    };
  }, [open]);

  return (
    <>
      <button
        ref={anchor}
        type="button"
        onClick={(e) => {
          // The row underneath opens the whole editor. This cell answers
          // for itself instead.
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${value} — click to change`}
        className={`group -mx-1 flex w-[calc(100%+0.5rem)] items-center gap-1.5 rounded px-1 text-left transition-colors hover:bg-surface-3 ${
          busy ? "opacity-50" : ""
        } ${open ? "bg-surface-3" : ""}`}
      >
        <span className="truncate">{value}</span>
        <span
          aria-hidden
          className={`ml-auto flex-none text-[10px] text-faint transition-opacity ${
            open ? "opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          ▾
        </span>
      </button>

      {open &&
        createPortal(
          <div
            ref={menu}
            role="listbox"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: "fixed",
              top: at?.top ?? -9999,
              left: at?.left ?? -9999,
              visibility: at === null ? "hidden" : "visible",
            }}
            className="z-50 w-40 overflow-hidden rounded-lg border border-rule bg-surface py-1 shadow-[var(--shadow)]"
          >
            {BALE_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                role="option"
                aria-selected={t === value}
                onClick={(e) => {
                  e.stopPropagation();
                  setOpen(false);
                  if (t !== value) onPick(t);
                }}
                className={`block w-full px-3 py-1.5 text-left text-[13px] hover:bg-surface-2 ${
                  t === value ? "bg-brick-soft font-medium text-brick" : "text-ink-2"
                }`}
              >
                {t}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
