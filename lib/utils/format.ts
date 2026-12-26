import { formatNumeric, readDisplayNumber } from "./numeric-display.ts";
import { businessToday, DEFAULT_BUSINESS_TIME_ZONE } from "./business-date.ts";

export function formatCurrency(value: number | string | null | undefined) {
  return formatNumeric(value, "currency");
}

export function formatCompactCurrency(value: number | string | null | undefined) {
  const amount = readDisplayNumber(value);
  if (amount === null || !Number.isFinite(amount)) return formatCurrency(value);
  if (Math.abs(amount) >= 10000000) return `\u20B9${(amount / 10000000).toFixed(2)}Cr`;
  if (Math.abs(amount) >= 100000) return `\u20B9${(amount / 100000).toFixed(2)}L`;
  return formatCurrency(amount);
}

export function formatWeight(value: number | string | null | undefined) {
  return formatNumeric(value, "weight");
}

export function formatMeters(value: number | string | null | undefined) {
  return formatNumeric(value, "metres");
}

export function formatPercent(value: number | string | null | undefined) {
  return formatNumeric(value, "percent");
}

// The server runs in UTC and browsers run in IST, so the calendar day must come from the factory's zone on both.
const BUSINESS_DATE = new Intl.DateTimeFormat("en-US", { day: "2-digit", month: "short", year: "numeric", timeZone: DEFAULT_BUSINESS_TIME_ZONE });

export function formatDate(value: string | Date | null | undefined) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "-";
  const parts = Object.fromEntries(BUSINESS_DATE.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.day} ${parts.month} ${parts.year}`;
}

const BUSINESS_TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: DEFAULT_BUSINESS_TIME_ZONE });

/** "22 Dec 2026, 2:36 pm" in the factory's time zone. */
export function formatDateTime(value: string | Date | null | undefined) {
  const day = formatDate(value);
  if (day === "-" || !value) return "-";
  const parts = Object.fromEntries(BUSINESS_TIME.formatToParts(new Date(value)).map((part) => [part.type, part.value]));
  return `${day}, ${parts.hour}:${parts.minute} ${String(parts.dayPeriod).toLowerCase()}`;
}

export function todayIso(date = new Date()) {
  return businessToday(date);
}
