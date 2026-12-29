import Image from "next/image";
import Link from "next/link";
import { LogoutButton } from "@/components/layout/logout-button";

/** Dealer and customer portal pages sit outside the staff shell, so they carry their own logo and sign-out. */
export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-[#f7f7f8] text-neutral-950">
    <header className="sticky top-0 z-20 flex items-center justify-between gap-3 border-b border-neutral-200/70 bg-[#fafafa]/95 px-4 py-2 backdrop-blur-xl print:hidden sm:px-8">
      <Link href="/dashboard" aria-label="Omalco Extrusion home" className="flex min-h-11 shrink-0 items-center">
        <Image src="/brand/omalco-logo.png" alt="" width={1000} height={226} className="h-auto w-24 sm:w-28" />
      </Link>
      <LogoutButton />
    </header>
    {children}
  </div>;
}
