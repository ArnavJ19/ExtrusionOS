"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { currentFloorShiftJobs, currentFloorStationWork, stationWorkHref, type FloorShiftJobs, type FloorStationWork, type WorkStation } from "@/lib/floor/shift-jobs";
import { floorPair } from "@/lib/i18n/floor";
import { Bi } from "./floor-kit";
import { visibleInterval } from "@/lib/hooks/visible-interval";

type Snapshot = Pick<FloorShiftJobs, "company_id" | "user_id" | "fetched_at" | "shift">;
type State<T> = {
  snapshot: T | null;
  status: "loading" | "saved" | "live" | "unavailable" | "no-shift";
};

const dateTime = (value: string) => new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit",
}).format(new Date(value));

/**
 * The current shift's list for one station: shown live, kept on the device for use offline, and dropped at shift end.
 * `read` accepts only a list for this company, employee and shift.
 */
function useShiftSnapshot<T extends Snapshot>({ companyId, userId, cache, url, read }: {
  companyId: string; userId: string; cache: string; url: string; read: (value: unknown, now: number) => T | null;
}): State<T> {
  const [state, setState] = useState<State<T>>({ snapshot: null, status: "loading" });

  useEffect(() => {
    const key = `eos-floor-cache:${companyId}:${userId}:${cache}`;
    const controller = new AbortController();
    let inFlight = false;
    let expires: ReturnType<typeof setTimeout> | undefined;
    const remember = (value: T | null) => {
      try {
        if (value) localStorage.setItem(key, JSON.stringify(value));
        else localStorage.removeItem(key);
      } catch { /* Private browsing or blocked storage. */ }
    };
    function display(snapshot: T | null, status: State<T>["status"]) {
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
      let snapshot: T | null = null;
      try {
        snapshot = read(JSON.parse(localStorage.getItem(key) ?? "null"), Date.now());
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
        const response = await fetch(url, { cache: "no-store", signal: controller.signal });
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
        const payload = await response.json() as Snapshot;
        if (controller.signal.aborted) return;
        const snapshot = read(payload, Date.now());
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
  }, [companyId, userId, cache, url, read]);
  return state;
}

export function ShiftJobs({ companyId, userId, machineId, online, t }: {
  companyId: string; userId: string; machineId: string | null; online: boolean; t: ReturnType<typeof floorPair>;
}) {
  const read = useCallback((value: unknown, now: number) => currentFloorShiftJobs(value, companyId, userId, now), [companyId, userId]);
  const { snapshot, status } = useShiftSnapshot<FloorShiftJobs>({ companyId, userId, cache: "shift-jobs", url: "/api/floor/shift-jobs", read });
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

/** FS-34: what this station has to work on now. Same saved-on-the-device rules as the press list. */
export function StationWork({ station, companyId, userId, online, t }: {
  station: WorkStation; companyId: string; userId: string; online: boolean; t: ReturnType<typeof floorPair>;
}) {
  const read = useCallback((value: unknown, now: number) => currentFloorStationWork(value, station, companyId, userId, now), [station, companyId, userId]);
  const { snapshot, status } = useShiftSnapshot<FloorStationWork>({ companyId, userId, cache: `work-${station}`, url: `/api/floor/shift-jobs?station=${station}`, read });
  return <section className="space-y-2 rounded-2xl border-2 border-slate-200 bg-white p-4">
    <h2 className="text-xl font-black"><Bi start {...t("sf.workNow")} /></h2>
    {snapshot?.shift ? <>
      <p className="text-sm font-semibold text-slate-700"><Bi start {...t(status === "live" && online ? "sf.shiftLive" : "sf.shiftSaved", {
        shift: snapshot.shift.code, time: dateTime(snapshot.fetched_at),
      })} /></p>
      {snapshot.items.length ? <ul className="divide-y divide-slate-200">{snapshot.items.map(item => <li key={`${item.kind}:${item.id}`}>
        <Link href={stationWorkHref(item)} className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
          <span className="min-w-0 [overflow-wrap:anywhere]"><strong className="text-lg">{item.number || "—"}</strong>{item.detail ? <span className="ml-2">{item.detail}</span> : null}
            <span className="block text-sm text-slate-600"><Bi start {...t(`sf.work.${item.kind}`)} />{item.place ? ` · ${item.place}` : ""}</span></span>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-sm font-bold"><Bi {...t(`sf.workStatus.${item.status}`)} /></span>
        </Link></li>)}</ul> : <p><Bi start {...t("sf.workEmpty")} /></p>}
      {snapshot.total > snapshot.items.length ? <p className="text-sm font-semibold text-amber-800"><Bi start {...t("sf.workMore", { shown: snapshot.items.length, total: snapshot.total })} /></p> : null}
    </> : <p className="text-sm text-slate-700"><Bi start {...t(status === "loading" ? "sf.workLoading" : status === "no-shift" ? "sf.shiftClosed" : "sf.workUnavailable")} /></p>}
  </section>;
}
