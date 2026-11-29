"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/browser";

export function LogoutButton() {
  const router = useRouter();

  async function logout() {
    const supabase = createClient();
    await supabase.rpc("record_current_login_event", { p_event_type: "logout" });
    await supabase.auth.signOut();
    router.replace("/login");
    router.refresh();
  }

  return (
    <button onClick={logout} aria-label="Logout" className="inline-flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-2xl border border-neutral-200 bg-white text-sm font-semibold text-neutral-700 shadow-sm transition hover:border-neutral-300 hover:bg-neutral-50 hover:text-neutral-950 sm:w-auto sm:px-3">
      <LogOut className="h-4 w-4" aria-hidden="true" />
      <span className="hidden sm:inline">Logout</span>
    </button>
  );
}
