"use client";

import { useEffect, useState } from "react";
import { currentFloorShiftJobs, floorShiftJobsSchema, type FloorShiftJobs } from "@/lib/floor/shift-jobs";
import { floorPair } from "@/lib/i18n/floor";
import { Bi } from "./floor-kit";
import { visibleInterval } from "@/lib/hooks/visible-interval";

type State = {
  snapshot: FloorShiftJobs | null;
  status: "loading" | "saved" | "live" | "unavailable" | "no-shift";
};

const dateTime = (value: string) => new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
}).format(new Date(value));

export function ShiftJobs({ companyId, userId, machineId, online, t }: {
  companyId: string; userId: string; machineId: string | null; online: boolean; t: ReturnType<typeof floorPair>;
}) {
  const [state, setState] = useState<State>({ snapshot: null, status: "loading" });

  useEffect(() => {
    const key = `eos-floor-cache:${companyId}:${userId}:shift-jobs`;
    const controller = new AbortController();
    let inFlight = false;
    let expires: ReturnType<typeof setTimeout> | undefined;
    const remember = (value: FloorShiftJobs | null) => {
      try {
        if (value) localStorage.setItem(key, JSON.stringify(value));
        else localStorage.removeItem(key);
      } catch { /* Private browsing or blocked storage. */ }
    };
    function display(snapshot: FloorShiftJobs | null, status: State["status"]) {
      if (controller.signal.aborted) return;
      clearTimeout(expires);
      setState({ snapshot, status });
      if (snapshot?.shift) {
        expires = setTimeout(() => {
          restore();
          void refresh();
        }, Math.max(0, Date.parse(snapshot.shift.ends_at) - Date.now()));
      }
    }
    function restore() {
      let snapshot: FloorShiftJobs | null = null;
      try {
        snapshot = currentFloorShiftJobs(JSON.parse(localStorage.getItem(key) ?? "null"), companyId, userId, Date.now());
      } catch { /* The device has no usable saved copy. */ }
      if (!snapshot) remember(null);
      display(snapshot, snapshot ? "saved" : navigator.onLine ? "loading" : "unavailable");
    }
    function networkUnavailable() {
      if (controller.signal.aborted) return;
      setState(previous => previous.snapshot ? { ...previous, status: "saved" } : { snapshot: null, status: "unavailable" });
    }
    async function refresh() {
      if (inFlight || !navigator.onLine) return;
      inFlight = true;
      try {
        const response = await fetch("/api/floor/shift-jobs", { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          remember(null);
          display(null, "unavailable");
          return;
        }
        if (!response.ok) {
          networkUnavailable();
          return;
        }
        const payload = floorShiftJobsSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        const snapshot = currentFloorShiftJobs(payload, companyId, userId, Date.now());
        remember(snapshot);
        display(snapshot, snapshot ? "live"
          : payload.company_id === companyId && payload.user_id === userId && !payload.shift ? "no-shift" : "unavailable");
      } catch {
        networkUnavailable();
      }
      finally { inFlight = false; }
    }

    restore();
    void refresh();
    window.addEventListener("online", refresh);
    const stopPoll = visibleInterval(() => { void refresh(); }, 60_000);
    return () => {
      controller.abort();
      stopPoll();
      clearTimeout(expires);
      window.removeEventListener("online", refresh);
    };
  }, [companyId, userId]);

  const { snapshot, status } = state;
  const jobs = snapshot?.jobs.filter(job => !machineId || job.machine_id === machineId) ?? [];
  return <section className="space-y-2 rounded-2xl border-2 border-slate-200 bg-white p-4">
    <h2 className="text-xl font-black"><Bi start {...t("sf.shiftJobs")} /></h2>
    {snapshot?.shift ? <>
      <p className="text-sm font-semibold text-slate-700"><Bi start {...t(status === "live" && online ? "sf.shiftLive" : "sf.shiftSaved", {
        shift: snapshot.shift.code, time: dateTime(snapshot.fetched_at),
      })} /></p>
      {jobs.length ? <ul className="divide-y divide-slate-200">{jobs.map(job => <li key={`${job.id}:${job.machine_id}`} className="flex flex-wrap justify-between gap-x-4 py-2">
        <strong>{job.job_number}</strong><span className="flex flex-wrap gap-2">{job.machine_name}<Bi start {...t(`sf.shiftStatus.${job.status}`)} /></span>
      </li>)}</ul> : <p><Bi start {...t("sf.shiftEmpty")} /></p>}
      {snapshot.truncated ? <p className="text-sm font-semibold text-amber-800"><Bi start {...t("sf.shiftLimit")} /></p> : null}
    </> : <p className="text-sm text-slate-700"><Bi start {...t(status === "loading" ? "sf.shiftLoading" : status === "no-shift" ? "sf.shiftClosed" : "sf.shiftUnavailable")} /></p>}
  </section>;
}
