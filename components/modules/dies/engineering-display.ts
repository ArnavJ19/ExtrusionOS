// Plain helpers without "use client": the server pages call them, and the client forms share them.
export const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
export const when = (v: string | null | undefined) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
export const day = (v: string | null | undefined) => v ? new Date(`${v.slice(0, 10)}T00:00:00+05:30`).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium" }) : "—";
