"use client";

import { useEffect, useState, type ReactNode } from "react";

export function ControlRoomDisplay({ scope, children }: { scope: string; children: ReactNode }) {
  const [dark, setDark] = useState(false);
  const key = `extrusionos:control-room:${scope}`;
  useEffect(() => {
    try { setDark(localStorage.getItem(key) === "dark"); } catch { /* Device preferences are optional. */ }
  }, [key]);

  return <section className="control-room" data-display={dark ? "dark" : "light"} aria-label="Command center display">
    <div className="mb-4 flex justify-end">
      <button type="button" aria-pressed={dark} className="min-h-11 rounded-xl border border-current px-4 text-sm font-bold" onClick={() => {
        const next = !dark;
        setDark(next);
        try { localStorage.setItem(key, next ? "dark" : "light"); } catch { /* Keep the selected mode for this visit. */ }
      }}>Dark room display</button>
    </div>
    {children}
  </section>;
}
