"use client";

import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Bookmark, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { SIDEBAR_COOKIE } from "@/lib/preferences/sidebar";

const SidebarContext = createContext<{ collapsed: boolean; setCollapsed: (next: boolean) => void }>({ collapsed: false, setCollapsed: () => {} });

/** Holds the desktop sidebar open or as an icon rail. The choice is kept in a cookie so the server draws the right width first time. */
export function SidebarFrame({ initialCollapsed, children }: { initialCollapsed: boolean; children: ReactNode }) {
  const [collapsed, setState] = useState(initialCollapsed);
  function setCollapsed(next: boolean) {
    setState(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  }
  return <SidebarContext.Provider value={{ collapsed, setCollapsed }}>
    <div data-sidebar={collapsed ? "collapsed" : "expanded"}
      className={`group/shell min-h-screen bg-[#f7f7f8] text-neutral-950 lg:grid lg:transition-[grid-template-columns] lg:duration-200 motion-reduce:transition-none ${collapsed ? "lg:grid-cols-[76px_minmax(0,1fr)]" : "lg:grid-cols-[280px_minmax(0,1fr)]"}`}>
      {children}
    </div>
  </SidebarContext.Provider>;
}

const iconButton = "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-neutral-600 transition hover:bg-white hover:text-neutral-950 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange";

export function SidebarToggle() {
  const { collapsed, setCollapsed } = useContext(SidebarContext);
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  const Icon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return <button type="button" aria-expanded={!collapsed} aria-controls="app-sidebar" aria-label={label} title={label} onClick={() => setCollapsed(!collapsed)} className={iconButton}>
    <Icon className="h-5 w-5" aria-hidden="true" />
  </button>;
}

/** The pinned and recent list does not fit in the rail: it shows as one icon that opens the sidebar. */
export function SidebarShortcuts({ children }: { children: ReactNode }) {
  const { collapsed, setCollapsed } = useContext(SidebarContext);
  const list = useRef<HTMLDivElement>(null);
  // The pressed icon disappears, so the keyboard moves on to the list it opened.
  function openList() {
    flushSync(() => setCollapsed(false));
    list.current?.querySelector("summary")?.focus();
  }
  return <>
    <div ref={list} className={collapsed ? "hidden" : undefined}>{children}</div>
    {collapsed ? <button type="button" aria-label="Pinned and recent work" title="Pinned and recent work" onClick={openList} className={`${iconButton} mx-auto mt-3`}>
      <Bookmark className="h-4 w-4" aria-hidden="true" />
    </button> : null}
  </>;
}
