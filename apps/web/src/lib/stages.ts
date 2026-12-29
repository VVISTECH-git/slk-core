/**
 * The stage names from the spreadsheet's own "Persons" sheet, in pipeline
 * order — each the name of the process itself ("Salava", not "Kora to
 * Salava"; the cloth arrives at Salava, it doesn't travel "to" it as a
 * named step). Order matters here — it's what "sequential" means for a
 * Thaan moving through Handovers: it must finish stage N before stage N+1
 * can start. See `packages/db/src/schema/production.ts`.
 *
 * "Label Stitching" is retired: labels are stapled on straight after cutting.
 * Old handovers for it stay in the database (they carry vendor bills), so any
 * count of a Thaan's finished stages must leave them out, or the Thaan would
 * skip a stage.
 */
export const STAGES = [
  "Salava",
  "Karakkaya",
  "Print",
  "Second Print",
  "Nellateeta",
  "Udukulu",
  "Ironing",
] as const;

export type Stage = (typeof STAGES)[number];

/**
 * The stage order a specific Thaan actually follows. Second Print isn't
 * needed for every bale — set at intake (`bale.needs_second_print`) — so a
 * Thaan whose bale doesn't need it skips straight from Print to Nellateeta.
 * Every consumer of "what comes after stage N" reads this, not `STAGES`
 * directly, so the skip can't drift out of sync between them.
 */
export function stagesFor(needsSecondPrint: boolean): readonly Stage[] {
  return needsSecondPrint ? STAGES : STAGES.filter((s) => s !== "Second Print");
}
