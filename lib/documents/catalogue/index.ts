import type { DocType } from "../types.ts";
import { parseCatalogue, type SourceColumns } from "../parse.ts";
import { costing, cross, analysis, billets, goods, planning, secondary } from "./extra.ts";
import { foundry } from "./foundry.ts";
import { ageing, dies, extrusion } from "./extrusion.ts";
import { maintenance, packing, quality } from "./quality.ts";
import { finance, purchase, sales, stores } from "./commercial.ts";
import { hr, management, safety, security } from "./people.ts";

export const MANDATORY_TEXT = [foundry, extrusion, dies, ageing, quality, packing, maintenance, stores, purchase, sales, finance, hr, safety, security, management];
export const ADDITIONAL_TEXT = [planning, billets, secondary, goods, costing, cross];
export const ANALYSIS_TEXT = [analysis];

export function buildCatalogue(sources: SourceColumns): DocType[] {
  return [...MANDATORY_TEXT, ...ADDITIONAL_TEXT, ...ANALYSIS_TEXT].flatMap(text => parseCatalogue(text, sources));
}
