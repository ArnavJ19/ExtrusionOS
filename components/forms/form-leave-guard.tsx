"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ReviewDialog } from "@/components/ui/review-dialog";

export function FormLeaveGuard({ dirty }: { dirty: boolean }) {
  const router = useRouter();
  const [destination, setDestination] = useState<string | null>(null);

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    function review(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.target || link.hasAttribute("download")) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      event.preventDefault();
      event.stopPropagation();
      setDestination(`${url.pathname}${url.search}${url.hash}`);
    }
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", review, true);
    return () => { window.removeEventListener("beforeunload", warn); document.removeEventListener("click", review, true); };
  }, [dirty]);

  if (!dirty || !destination) return null;
  return <ReviewDialog title="Leave with unsaved changes?" onClose={() => setDestination(null)}>
    <p className="mb-5 text-sm text-neutral-700">Any edits you made since opening the record have not been submitted.</p>
    <Button type="button" onClick={() => { setDestination(null); router.push(destination); }}>Leave form</Button>
  </ReviewDialog>;
}
