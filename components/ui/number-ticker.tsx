"use client";

import { useLayoutEffect, useRef, useState, useCallback } from "react";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";


type NumberTickerProps = {
  /** The target number to animate to */
  value: number;
  /** Duration in ms (default 800) */
  duration?: number;
  /** Decimal places (default 0) */
  decimals?: number;
  /** Prefix, e.g. "₹" */
  prefix?: string;
  /** Suffix, e.g. "%" or " kg" */
  suffix?: string;
  /** Format with Indian commas (default true) */
  formatted?: boolean;
  /** Additional className */
  className?: string;
  /** Delay before starting (ms) */
  delay?: number;
};

function formatIndian(n: number, decimals: number): string {
  const fixed = formatFixedDecimal(n, decimals);
  const [intPart, decPart] = fixed.split(".");
  // Indian numbering: last 3, then groups of 2
  const sign = intPart.startsWith("-") ? "-" : "";
  const abs = intPart.replace("-", "");
  if (abs.length <= 3) return sign + abs + (decPart !== undefined ? "." + decPart : "");
  const last3 = abs.slice(-3);
  const rest = abs.slice(0, -3);
  const grouped = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return sign + grouped + "," + last3 + (decPart !== undefined ? "." + decPart : "");
}

function easeOutExpo(t: number): number {
  return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

/** Shows the real value from the first paint, so printouts, screen readers and off-screen cards never read 0; only later changes animate. */
export function NumberTicker({ value, duration = 800, decimals = 0, prefix = "", suffix = "", formatted = true, className = "" }: NumberTickerProps) {
  const format = useCallback((n: number) => formatted ? formatIndian(n, decimals) : formatFixedDecimal(n, decimals), [formatted, decimals]);
  const [shown, setShown] = useState(value);
  const current = useRef(value);

  // Runs before the browser paints: a change starts from the number on screen and never flashes the new one first.
  useLayoutEffect(() => {
    const from = current.current;
    if (from === value) return;
    const show = (next: number) => { current.current = next; setShown(next); };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { show(value); return; }
    const startTime = performance.now();
    let frame = requestAnimationFrame(function tick(now: number) {
      const progress = Math.max(0, Math.min((now - startTime) / duration, 1));
      show(progress < 1 ? from + (value - from) * easeOutExpo(progress) : value);
      if (progress < 1) frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [value, duration]);

  return (
    <span className={`tabular-nums ${className}`}>
      {prefix}{format(shown)}{suffix}
    </span>
  );
}

/**
 * Compact variant: formats large numbers as "12.4L", "3.2Cr" etc.
 */
export function CompactTicker({ value, className = "", prefix = "₹", duration = 800 }: { value: number; className?: string; prefix?: string; duration?: number }) {
  if (value >= 10_000_000) {
    return <NumberTicker value={value / 10_000_000} decimals={1} suffix=" Cr" prefix={prefix} duration={duration} className={className} />;
  }
  if (value >= 100_000) {
    return <NumberTicker value={value / 100_000} decimals={1} suffix=" L" prefix={prefix} duration={duration} className={className} />;
  }
  if (value >= 1000) {
    return <NumberTicker value={value / 1000} decimals={1} suffix="K" prefix={prefix} duration={duration} className={className} />;
  }
  return <NumberTicker value={value} prefix={prefix} duration={duration} className={className} />;
}
