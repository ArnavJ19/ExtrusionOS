import { createContractClient } from "@/lib/supabase/server";
import { readContract } from "./contract-result";
import {
  businessCalendar, masterChangeReceipt, masterReviews, masterWorklist, referenceHealth,
  type MasterType
} from "./master-contracts";
import type { Json } from "@/types/database.generated";

export async function readMasterGovernance(filters: { master: MasterType; q: string; page: number; scope: string; reviewPage: number }) {
  const client = await createContractClient();
  const [worklist, reviews, calendar] = await Promise.all([
    client.rpc("fs_master_data_health", {
      p_entity: filters.master, p_search: filters.q, p_page: filters.page, p_incomplete: filters.scope === "incomplete"
    }),
    client.rpc("fs_master_change_review", { p_command: "list", p_payload: { page: filters.reviewPage } }),
    client.rpc("business_calendar")
  ]);
  return {
    worklist: readContract(worklist, masterWorklist, "The master-data worklist"),
    reviews: readContract(reviews, masterReviews, "The master change queue").items,
    calendar: readContract(calendar, businessCalendar, "The business calendar")
  };
}

export async function decideMasterChange(command: "request" | "approve" | "reject", payload: Json) {
  const client = await createContractClient();
  const result = await client.rpc("fs_master_change_review", { p_command: command, p_payload: payload });
  return readContract(result, masterChangeReceipt, "The master change review");
}

export async function readReferenceHealth() {
  const client = await createContractClient();
  return readContract(await client.rpc("get_fs_reference_health"), referenceHealth, "Reference health");
}
