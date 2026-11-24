import { parseFixedUnsigned } from "./fixed-amount.ts";

const maxPaise = 99_999_999_999_999;

function toPaise(value: string, roundFraction: boolean): number | null {
  const paise = parseFixedUnsigned(value, 2, roundFraction);
  return paise !== null && paise <= maxPaise ? paise : null;
}

type Allocation = { invoice_id: string; amount: number };
type ReceiptAllocation =
  | { success: true; received: number; allocated: number; onAccount: number; allocations: Allocation[] }
  | { success: false; error: string };

export function calculateReceiptAllocation(amount: string, entries: Record<string, string>): ReceiptAllocation {
  const received = toPaise(amount, false);
  if (!received) return { success: false, error: "Enter a positive receipt amount with at most two decimal places." };

  let allocated = 0;
  const allocations: Allocation[] = [];
  for (const [invoice_id, value] of Object.entries(entries)) {
    const paise = value.trim() ? toPaise(value, true) : 0;
    if (paise === null) return { success: false, error: "Enter a valid, nonnegative amount for each invoice." };
    if (paise === 0) continue;
    allocated += paise;
    if (allocated > received) return { success: false, error: "Allocations are more than the amount received." };
    allocations.push({ invoice_id, amount: paise / 100 });
  }
  return {
    success: true,
    received: received / 100,
    allocated: allocated / 100,
    onAccount: (received - allocated) / 100,
    allocations
  };
}
