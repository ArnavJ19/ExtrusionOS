"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { Pin } from "lucide-react";
import { getWorkspaceStorage, readWorkspacePreferences, toggleWorkspacePin, upsertWorkspaceLink, workspacePreferenceKey, writeWorkspacePreferences } from "@/lib/preferences/workspace-preferences";

function subscribe(callback: () => void) {
  window.addEventListener("extrusionos:workspace-preferences", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("extrusionos:workspace-preferences", callback);
    window.removeEventListener("storage", callback);
  };
}

export function RecordShortcut({ companyId, userId, href, label, moduleKey, recordId }: {
  companyId: string; userId: string; href: string; label: string; moduleKey: string; recordId: string;
}) {
  const key = workspacePreferenceKey({ companyId, userId });
  const [error, setError] = useState(false);
  const pinned = useSyncExternalStore(subscribe, () => readWorkspacePreferences(getWorkspaceStorage(), key).pinned.some(link => link.href === href), () => false);

  useEffect(() => {
    const storage = getWorkspaceStorage();
    const current = readWorkspacePreferences(storage, key);
    const recent = upsertWorkspaceLink(current.recent, { href, label, moduleKey, recordId, updatedAt: Date.now() }, 20);
    writeWorkspacePreferences(storage, key, { ...current, recent });
  }, [href, key, label, moduleKey, recordId]);

  function toggle() {
    const storage = getWorkspaceStorage();
    const current = readWorkspacePreferences(storage, key);
    const updated = toggleWorkspacePin(current, { href, label, moduleKey, recordId, updatedAt: Date.now() });
    setError(!writeWorkspacePreferences(storage, key, updated));
  }

  return <div className="inline-flex flex-wrap items-center gap-2">
    <button type="button" onClick={toggle} aria-pressed={pinned} aria-label={`Pin ${label}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-neutral-300 bg-white px-3 text-sm font-bold focus-visible:ring-2 focus-visible:ring-neutral-900">
      <Pin className="h-4 w-4" aria-hidden="true" /> {pinned ? "Pinned" : "Pin record"}
    </button>
    {error ? <span role="status" className="text-xs text-amber-900">This browser could not save the shortcut.</span> : null}
  </div>;
}
