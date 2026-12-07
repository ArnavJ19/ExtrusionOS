"use client";

import { useEffect } from "react";
import { reportBrowserError } from "@/lib/monitoring/report";
import styles from "./global-error.module.css";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  const reference = error.digest && /^[A-Za-z0-9_-]{1,80}$/.test(error.digest) ? error.digest : undefined;

  useEffect(() => {
    const layoutError = new Error("The app layout could not render.");
    layoutError.name = "RootLayoutError";
    void reportBrowserError(layoutError, window.location.pathname, reference);
  }, [error, reference]);

  return (
    <html lang="en">
      <body className={styles.body}>
        <main className={styles.panel}>
          <h1>ExtrusionOS could not load</h1>
          <p>Reload the page to try again. If the problem continues, contact your administrator.</p>
          {reference ? <p className={styles.reference}>Error reference <strong>{reference}</strong></p> : null}
          <button type="button" onClick={() => window.location.reload()}>Reload page</button>
        </main>
      </body>
    </html>
  );
}
