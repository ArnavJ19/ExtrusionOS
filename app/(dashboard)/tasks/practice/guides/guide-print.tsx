"use client";

import { Button } from "@/components/ui/button";

export function GuidePrint({ label = "Print guide" }: { label?: string }) {
  return <Button variant="secondary" type="button" onClick={() => window.print()}>{label}</Button>;
}
