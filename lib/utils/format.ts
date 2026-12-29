import { formatNumeric, readDisplayNumber } from "./numeric-display.ts";
import { businessToday, DEFAULT_BUSINESS_TIME_ZONE } from "./business-date.ts";

export function formatCurrency(value: number | string | null | undefined) {
  return formatNumeric(value, "currency");
}

export type MoneyOptions = {
  /** Whole rupees (0), always paise (2), or paise only when there are any ("auto"). */
  decimals?: 0 | 2 | "auto";
  /** Shown before the amount. The rupee sign for INR; the code itself in plain-text documents and other currencies. */
  currency?: string;
  /** What to show when there is no amount. */
  blank?: string;
};

/** FS-133: the one money formatter. Screens, messages and text documents choose only the decimals and the blank text. */
export function formatMoney(value: unknown, { decimals = 2, currency = "\u20B9", blank = "\u2014" }: MoneyOptions = {}) {
  if (value === null || value === undefined || value === "") return blank;
  const amount = Number(value);
  if (!Number.isFinite(amount)) return blank;
  const text = new Intl.NumberFormat("en-IN", { minimumFractionDigits: decimals === 2 ? 2 : 0, maximumFractionDigits: decimals === 0 ? 0 : 2 }).format(Math.abs(amount));
  const sign = amount < 0 && /[1-9]/.test(text) ? "-" : "";
  return currency === "\u20B9" ? `${sign}\u20B9${text}` : `${currency} ${sign}${text}`;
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
