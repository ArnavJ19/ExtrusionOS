"use client";

import { useRouter } from "next/navigation";
import { LogOut } from "lucide-react";
import { toast } from "sonner";
import { signOutStaffAction } from "@/lib/actions/staff-security";
import { clearFloorDeviceData } from "@/lib/floor/device";

export function LogoutButton() {
  const router = useRouter();

  async function logout() {
    const result = await signOutStaffAction();
    if (result.error) return toast.error(result.error);
    clearFloorDeviceData();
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
