import { sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { stagesFor } from "@/lib/stages";

/**
 * Kora to Shelf, step one: receiving a bale.
 *
 * Deliberately reads and writes the `bale` and `supplier` tables only — no
 * join to `design`, `colourway` or `piece`. See
 * `packages/db/src/schema/production.ts` for why.
 */
export type BaleRow = {
  id: string;
  code: string;
  supplierId: string;
  supplierName: string;
  transporter: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  /** "21 May 2026" — the same date, formatted for display. Null when `invoiceDate` is. */
  invoiceDateDisplay: string | null;
  invoiceAmount: number | null;
  type: string;
  metresReceived: number;
  uom: "Mtrs" | "Nos";
  itemId: string;
  itemName: string;
  baleCount: number;
  /** SLK's own premium-ness mark for this batch — "A3", "G5"... Not from the supplier, not tied to the item. */
  gradeCode: string | null;
  notes: string | null;
  /** Whether Thaans from this bale go through Second Print at all — see `stagesFor`. */
  needsSecondPrint: boolean;
  status: "awaiting_cutting" | "cutting_in_progress" | "cut" | "returned";
  /** "14 Sep 2026" — when this bale was entered, not when the invoice was prepared. */
  billEntryDate: string;
  /** "2026-09-14" — for sorting; "DD Mon YYYY" doesn't sort chronologically as text. */
  billEntryDateOn: string;
  recordedByName: string | null;
  /** Who initiated cutting. Null while the bale is still awaiting it. */
  cutByName: string | null;
  /** Who marked it returned. Null unless the bale is `returned`. */
  returnedByName: string | null;
  /** Who ran "Generate QR codes". Null until at least one Thaan has a code. */
  qrGeneratedByName: string | null;
  /** How many Thaans this bale was cut into. Zero while it's still awaiting cutting. */
  thaanCount: number;
  /** Of those, how many already have a QR code. Never more than `thaanCount`. */
  qrGeneratedCount: number;
  /** Metres received ÷ Thaans — the spreadsheet's own "Per Thaan Mtr". Null until cut. */
  perThaanMetres: number | null;
  /**
   * Where the Thaans went: each Product Management record they were sorted
   * into at Print, with the product code its consignment carries and how
   * many of this bale's Thaans are in it. Empty until the first receive
   * from Print. One bale can feed several records (different colours) and
   * one record can draw on several bales.
   */
  records: BaleRecordLink[];
};

export type BaleRecordLink = {
  colourwayId: string;
  /** The design code — SAR-GEN-COT-0002. */
  code: string;
  name: string;
  /** The newest consignment's product code; null only for a record made before codes were minted at Print. */
  productCode: string | null;
  /** This bale's Thaans in that record, voided ones aside. */
  count: number;
};

export async function loadBales(): Promise<BaleRow[]> {
  return db.execute<BaleRow>(sql`
    select
      b.id,
      b.code,
      b.supplier_id                                 as "supplierId",
      s.name                                         as "supplierName",
      b.transporter,
      b.invoice_number                              as "invoiceNumber",
      to_char(b.invoice_date, 'YYYY-MM-DD')         as "invoiceDate",
      to_char(b.invoice_date, 'DD Mon YYYY')        as "invoiceDateDisplay",
      b.invoice_amount::double precision            as "invoiceAmount",
      b.type,
      b.metres_received::double precision           as "metresReceived",
      b.uom,
      b.item_id                                     as "itemId",
      i.name                                         as "itemName",
      b.bale_count                                  as "baleCount",
      b.grade_code                                  as "gradeCode",
      b.notes,
      b.needs_second_print                          as "needsSecondPrint",
      b.status,
      to_char(b.bill_entry_date, 'DD Mon YYYY')     as "billEntryDate",
      to_char(b.bill_entry_date, 'YYYY-MM-DD')      as "billEntryDateOn",
      a.name                                         as "recordedByName",
      cut_by.name                                    as "cutByName",
      returned_by.name                               as "returnedByName",
      t.qr_generated_by_name                         as "qrGeneratedByName",
      coalesce(t.thaan_count, 0)                    as "thaanCount",
      coalesce(t.qr_count, 0)                       as "qrGeneratedCount",
      case when coalesce(t.thaan_count, 0) > 0
        then round(b.metres_received / t.thaan_count, 2)
        else null
      end::double precision                          as "perThaanMetres",
      coalesce(r.records, '[]'::json)                as "records"
    from bale b
    join supplier s on s.id = b.supplier_id
    join cloth_item i on i.id = b.item_id
    left join actor a on a.id = b.recorded_by_id
    left join actor cut_by on cut_by.id = b.cut_by_id
    left join actor returned_by on returned_by.id = b.returned_by_id
    left join (
      select
        th.bale_id,
        count(*) filter (where th.voided_at is null)::int       as thaan_count,
        count(th.qr_generated_at) filter (where th.voided_at is null)::int as qr_count,
        max(qr_by.name)                       as qr_generated_by_name
      from thaan th
      left join actor qr_by on qr_by.id = th.qr_generated_by_id
      group by th.bale_id
    ) t on t.bale_id = b.id
    -- The records this bale's pieces were sorted into, newest consignment's
    -- product code beside each. json so the row stays one row per bale.
    left join lateral (
      select json_agg(json_build_object(
        'colourwayId', x.colourway_id, 'code', x.code, 'name', x.name,
        'productCode', x.product_code, 'count', x.n
      ) order by x.code) as records
      from (
        select cw.id as colourway_id, d.code, d.name, count(*)::int as n,
          (select bt.code from batch bt where bt.colourway_id = cw.id order by bt.received_at desc, bt.code desc limit 1) as product_code
        from thaan th
        join colourway cw on cw.id = th.colourway_id
        join design d on d.id = cw.design_id
        where th.bale_id = b.id and th.voided_at is null
        group by cw.id, d.code, d.name
      ) x
    ) r on true
    order by b.bill_entry_date desc, b.code desc
  `);
}

export type BaleCuttingEventRow = {
  id: string;
  count: number;
  recordedAt: string;
  actorName: string | null;
};

/**
 * Every `recordThaans` call against one bale, oldest first — unlike
 * `bale.cut_by_id`/`updated_at`, which only ever hold the most recent one.
 * See `bale_cutting_event` in `packages/db/src/schema/production.ts`.
 */
export async function loadBaleCuttingHistory(baleId: string): Promise<BaleCuttingEventRow[]> {
  return db.execute<BaleCuttingEventRow>(sql`
    select
      e.id,
      e.count,
      to_char(e.recorded_at, 'DD Mon YYYY, HH12:MI AM') as "recordedAt",
      a.name as "actorName"
    from bale_cutting_event e
    left join actor a on a.id = e.actor_id
    where e.bale_id = ${baleId}
    order by e.recorded_at
  `);
}

export type BaleHeatmapRow = {
  baleId: string;
  baleCode: string;
  /** "Sarees", "Fabric"... — what the bale is cut into. */
  baleType: string;
  cuttingComplete: boolean;
  thaanCount: number;
  /** "Not started", each of `STAGES`, or "Finished" — however many thaans currently sit there. */
  buckets: Record<string, number>;
  /**
   * The same stage buckets split by sub status: of the Thaans at a stage,
   * how many are out for it right now (with the vendor or in-house) and how
   * many are back from the one before and waiting to be sent for it.
   * Keyed by stage; "Not started" and "Finished" have no split.
   */
  split: Record<string, { out: number; ready: number }>;
};

/**
 * Where every bale's thaans currently sit, bucketed by stage rather than by
 * the "Out for X" / "Ready for X" wording Thaans and Handovers use — this is
 * "how much of this bale is where", not one thaan's own history. `bucket`
 * mirrors `pipelineStatus` in `lib/thaans.ts`, but named for the stage
 * itself so "Out for Karakkaya" and "Karakkaya done, not yet sent on" both
 * land in one "Karakkaya" column.
 */
export async function loadBaleStageHeatmap(): Promise<BaleHeatmapRow[]> {
  const bales = await db.execute<{
    id: string;
    code: string;
    type: string;
    status: string;
    needsSecondPrint: boolean;
  }>(sql`
    select id, code, type, status, needs_second_print as "needsSecondPrint"
    from bale
    order by bill_entry_date desc, code desc
  `);

  const thaanRows = await db.execute<{
    baleId: string;
    hasCode: boolean;
    openStage: string | null;
    completedCount: number;
  }>(sql`
    select
      t.bale_id                                 as "baleId",
      (t.code is not null)                      as "hasCode",
      open_h.stage                              as "openStage",
      coalesce(done.n, 0)::int                  as "completedCount"
    from thaan t
    left join handover open_h on open_h.thaan_id = t.id and open_h.received_at is null
    left join (
      select thaan_id, count(*)::int as n from handover where received_at is not null and stage <> 'Label Stitching' group by thaan_id
    ) done on done.thaan_id = t.id
    where t.voided_at is null
  `);

  const needsSecondPrintByBale = new Map(bales.map((b) => [b.id, b.needsSecondPrint]));
  const bucketsByBale = new Map<string, Record<string, number>>();
  const splitByBale = new Map<string, Record<string, { out: number; ready: number }>>();

  for (const t of thaanRows) {
    const stages = stagesFor(needsSecondPrintByBale.get(t.baleId) ?? true);

    let bucket: string;
    if (!t.hasCode && t.openStage === null) bucket = "Not started";
    else if (t.openStage !== null) bucket = t.openStage;
    else if (t.completedCount >= stages.length) bucket = "Finished";
    else bucket = stages[t.completedCount] ?? "Finished";

    const counts = bucketsByBale.get(t.baleId) ?? {};
    counts[bucket] = (counts[bucket] ?? 0) + 1;
    bucketsByBale.set(t.baleId, counts);

    if (bucket !== "Not started" && bucket !== "Finished") {
      const split = splitByBale.get(t.baleId) ?? {};
      const cell = split[bucket] ?? { out: 0, ready: 0 };
      if (t.openStage !== null) cell.out++;
      else cell.ready++;
      split[bucket] = cell;
      splitByBale.set(t.baleId, split);
    }
  }

  return bales.map((b) => {
    const buckets = bucketsByBale.get(b.id) ?? {};
    return {
      baleId: b.id,
      baleCode: b.code,
      baleType: b.type,
      cuttingComplete: b.status === "cut",
      thaanCount: Object.values(buckets).reduce((sum, n) => sum + n, 0),
      buckets,
      split: splitByBale.get(b.id) ?? {},
    };
  });
}

export type SupplierRow = {
  id: string;
  code: string;
  name: string;
  codePrefix: string;
  phone: string | null;
  gstin: string | null;
  address: string | null;
  contactPerson: string | null;
  status: "active" | "inactive";
  baleCount: number;
};

export async function loadSuppliers(): Promise<SupplierRow[]> {
  return db.execute<SupplierRow>(sql`
    select
      s.id,
      s.code,
      s.name,
      s.code_prefix                        as "codePrefix",
      s.phone,
      s.gstin,
      s.address,
      s.contact_person                     as "contactPerson",
      s.status,
      count(b.id)::int                     as "baleCount"
    from supplier s
    left join bale b on b.supplier_id = s.id
    group by s.id
    order by (s.status = 'active') desc, s.name
  `);
}

export type ClothItemRow = {
  id: string;
  code: string;
  name: string;
  clothTypes: string[];
  hasBlouse: boolean | null;
  pallu: string | null;
  fibreTypeId: string | null;
  fibreTypeLabel: string | null;
  weaveStructureId: string | null;
  textileMaterialId: string | null;
  textileMaterialLabel: string | null;
  productionMethodId: string | null;
  audienceId: string | null;
  craftTechniqueId: string | null;
  craftSubTypeId: string | null;
  borderStyleId: string | null;
  borderHeightId: string | null;
  blouseStyleId: string | null;
  blouseMaterialId: string | null;
  sareeLengthCm: number | null;
  sareeWidthCm: number | null;
  palluLengthCm: number | null;
  blouseLengthCm: number | null;
  status: "active" | "inactive";
  baleCount: number;
};

export async function loadClothItems(): Promise<ClothItemRow[]> {
  return db.execute<ClothItemRow>(sql`
    select
      i.id,
      i.code,
      i.name,
      i.cloth_types                        as "clothTypes",
      i.has_blouse                         as "hasBlouse",
      i.pallu,
      i.fibre_type_id                      as "fibreTypeId",
      fibre.label                          as "fibreTypeLabel",
      i.weave_structure_id                 as "weaveStructureId",
      i.textile_material_id                as "textileMaterialId",
      material.label                       as "textileMaterialLabel",
      i.production_method_id               as "productionMethodId",
      i.audience_id                        as "audienceId",
      i.craft_technique_id                 as "craftTechniqueId",
      i.craft_sub_type_id                  as "craftSubTypeId",
      i.border_style_id                    as "borderStyleId",
      i.border_height_id                   as "borderHeightId",
      i.blouse_style_id                    as "blouseStyleId",
      i.blouse_material_id                 as "blouseMaterialId",
      i.saree_length_cm::double precision  as "sareeLengthCm",
      i.saree_width_cm::double precision   as "sareeWidthCm",
      i.pallu_length_cm::double precision  as "palluLengthCm",
      i.blouse_length_cm::double precision as "blouseLengthCm",
      i.status,
      count(b.id)::int                     as "baleCount"
    from cloth_item i
    left join bale b on b.item_id = i.id
    left join lookup_value fibre on fibre.id = i.fibre_type_id
    left join lookup_value material on material.id = i.textile_material_id
    group by i.id, fibre.label, material.label
    order by (i.status = 'active') desc, i.name
  `);
}

/** One value of a Product Management list. `parentId` narrows it (a textile material sits under a fibre). */
export type LookupOption = { id: string; label: string; parentId: string | null; isDefault: boolean };

export type ClothItemOptions = {
  fibreTypes: LookupOption[];
  weaveStructures: LookupOption[];
  textileMaterials: LookupOption[];
  productionMethods: LookupOption[];
  audiences: LookupOption[];
  craftTechniques: LookupOption[];
  craftSubTypes: LookupOption[];
  borderStyles: LookupOption[];
  borderHeights: LookupOption[];
  blouseStyles: LookupOption[];
  blouseMaterials: LookupOption[];
};

/**
 * Every Product Management list a cloth item draws on — reused, not copied,
 * so an item and the finished product filed from it can never disagree about
 * what "Kanchi (6-8 Inch)" or "Mul Mul" means.
 */
export async function loadClothItemOptions(): Promise<ClothItemOptions> {
  const rows = await db.execute<LookupOption & { listCode: string }>(sql`
    select
      ll.code                 as "listCode",
      lv.id,
      lv.label,
      lv.parent_value_id      as "parentId",
      lv.is_default           as "isDefault"
    from lookup_value lv
    join lookup_list ll on ll.id = lv.list_id
    where ll.code in (
      'fibre_type', 'weave_structure', 'textile_material', 'production_method',
      'audience_type', 'craft_technique', 'craft_sub_type',
      'border_style', 'border_height', 'blouse_style', 'blouse_material'
    )
      and lv.status = 'active' and ll.is_enabled = true
    order by lv.label
  `);

  const of = (code: string): LookupOption[] =>
    rows.filter((r) => r.listCode === code).map(({ listCode: _l, ...o }) => o);

  return {
    fibreTypes: of("fibre_type"),
    weaveStructures: of("weave_structure"),
    textileMaterials: of("textile_material"),
    productionMethods: of("production_method"),
    audiences: of("audience_type"),
    craftTechniques: of("craft_technique"),
    craftSubTypes: of("craft_sub_type"),
    borderStyles: of("border_style"),
    borderHeights: of("border_height"),
    blouseStyles: of("blouse_style"),
    blouseMaterials: of("blouse_material"),
  };
}
