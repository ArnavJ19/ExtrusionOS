"use client";

import { ErrorState } from "@/components/ui/error-state";

export default function WorkspaceError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorState title="Could not open this workspace" description={error.digest
    ? `Retry to load the page. Reference ${error.digest}.`
    : "Retry to load the page. Reference WORKSPACE-LOAD."} onRetry={reset} />;
}
