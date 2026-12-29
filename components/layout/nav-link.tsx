"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BarChart3, Bot, Boxes, Building2, CalendarRange, CheckSquare, ClipboardCheck, Factory, FileArchive, FileText, FolderSearch, IndianRupee, MessageCircle, PackageCheck, Palette, PlugZap, QrCode, Search, Settings, ShieldCheck, Shapes, Smartphone, Target, TrendingUp, Truck, Users, WandSparkles, Wrench, Zap } from "lucide-react";
import { cn } from "@/lib/utils/cn";

const iconMap = {
  Activity,
  BarChart3,
  Bot,
  Boxes,
  Building2,
  CalendarRange,
  CheckSquare,
  ClipboardCheck,
  Factory,
  FileArchive,
  FileText,
  FolderSearch,
  IndianRupee,
  MessageCircle,
  PackageCheck,
  Palette,
  PlugZap,
  QrCode,
  Search,
  Settings,
  ShieldCheck,
  Shapes,
  Smartphone,
  Target,
  TrendingUp,
  Truck,
  Users,
  WandSparkles,
  Wrench,
  Zap
};

/** Names that fit under an icon in the phone bar; the full name stays the link's accessible name. */
const SHORT_LABELS: Record<string, string> = { "/command-center": "Command", "/dashboard/kpis": "KPIs", "/workspace": "Workspace", "/insights/control-tower": "Control", "/documents": "Reports", "/ai/factory-assistant": "Assistant", "/ai/quotation-assistant": "AI quotes", "/systems-configurator": "Configure", "/dealer-inventory": "Ledger", "/dealer-orders": "Dealer PO", "/maintenance": "Repairs", "/settings/integrations": "Connect" };

export type NavIconName = keyof typeof iconMap;

type NavLinkProps = {
  href: string;
  label: string;
  icon: NavIconName;
  compact?: boolean;
  aliases?: string[];
};

export function NavLink({ href, label, icon, compact = false, aliases = [] }: NavLinkProps) {
  const pathname = usePathname();
  const activePaths = [href, ...aliases];
  const isActive = activePaths.some((path) => pathname === path || (path !== "/dashboard" && pathname.startsWith(`${path}/`)));
  const Icon = iconMap[icon];

  return (
    <Link
      href={href}
      aria-current={isActive ? "page" : undefined}
      aria-label={label}
      title={label}
      className={cn(
        "group flex min-w-0 items-center rounded-2xl font-semibold text-neutral-700 transition-all duration-200 hover:bg-white hover:text-neutral-950 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange lg:h-auto lg:w-full lg:flex-row lg:justify-start lg:gap-3 lg:px-3 lg:py-3 lg:text-sm",
        // The phone bar shows an icon above a short name; menus keep them on one line.
        compact ? "min-h-14 flex-col justify-center gap-0.5 px-0.5 text-xs lg:group-data-[sidebar=collapsed]/shell:justify-center lg:group-data-[sidebar=collapsed]/shell:px-0" : "min-h-12 gap-3 px-3 py-2 text-sm",
        isActive && (compact ? "text-neutral-950 lg:bg-white lg:shadow-sm lg:ring-1 lg:ring-black/[0.04]" : "bg-white text-neutral-950 shadow-sm ring-1 ring-black/[0.04]")
      )}
    >
      <span
        className={cn(
          "flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-white/55 text-neutral-600 ring-1 ring-black/[0.04] transition-all duration-200 group-hover:bg-neutral-950 group-hover:text-white",
          isActive && "bg-neutral-950 text-white ring-neutral-950"
        )}
      >
        <Icon className="h-4 w-4" />
      </span>
      <span className={cn("max-w-full truncate", compact && "lg:group-data-[sidebar=collapsed]/shell:hidden")}>{compact ? <><span className="lg:hidden">{SHORT_LABELS[href] ?? label}</span><span className="hidden lg:inline">{label}</span></> : label}</span>
    </Link>
  );
}
