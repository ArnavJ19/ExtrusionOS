import type { QuoteStatus } from "@/types/app";
import { quickTransitions } from "../../types/workflow.generated.ts";

export function getAllowedQuoteStatusTransitions(status: QuoteStatus): readonly QuoteStatus[] {
  return quickTransitions.quote[status] ?? [];
}

export function canTransitionQuoteStatus(from: QuoteStatus, to: QuoteStatus): boolean {
  return getAllowedQuoteStatusTransitions(from).includes(to);
}
