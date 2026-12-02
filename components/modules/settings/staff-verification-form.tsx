"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { enrollStaffAuthenticatorAction, signOutStaffAction, verifyStaffAuthenticatorAction } from "@/lib/actions/staff-security";

export function StaffVerificationForm({ sessionExpired, factorError, factorId }: {
  sessionExpired: boolean;
  factorError: boolean;
  factorId: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [enrollment, setEnrollment] = useState<{ factorId: string; secret: string } | null>(null);
  const [error, setError] = useState("");
  const activeFactor = enrollment?.factorId ?? factorId;

  return (
    <main className="flex min-h-screen items-center justify-center bg-charcoal p-4">
      <Card className="w-full max-w-md">
        <CardContent className="space-y-5 p-8">
          <h1 className="text-2xl font-bold">{sessionExpired ? "Sign in again" : "Verify staff access"}</h1>
          {sessionExpired ? <p className="text-sm text-neutral-600">This session expired or was signed out by an administrator.</p>
            : <p className="text-sm text-neutral-600">Use your authenticator app to confirm this sign-in.</p>}
          {factorError ? <p role="alert" className="text-sm text-red-700">Your authenticators could not be loaded. Refresh to try again.</p> : null}
          {!sessionExpired && !factorError && !activeFactor ? <Button type="button" disabled={pending} onClick={() => startTransition(async () => {
            setError("");
            const result = await enrollStaffAuthenticatorAction();
            if (result.error) setError(result.error);
            else if (result.factorId && result.secret) setEnrollment({ factorId: result.factorId, secret: result.secret });
          })}>Set up an authenticator</Button> : null}
          {enrollment ? <div className="space-y-2 rounded-xl border p-3 text-sm">
            <p>Add a time-based account named ExtrusionOS in your authenticator app and enter this setup key.</p>
            <code className="block break-all select-all font-semibold">{enrollment.secret}</code>
          </div> : null}
          {activeFactor ? <form method="post" className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const code = String(new FormData(event.currentTarget).get("code") ?? "");
            setError("");
            startTransition(async () => {
              const result = await verifyStaffAuthenticatorAction({ factorId: activeFactor, code });
              if (result.error) return setError(result.error);
              setEnrollment(null);
              router.replace("/dashboard");
              router.refresh();
            });
          }}>
            <label className="block space-y-2">
              <span className="form-label">Authenticator code</span>
              <input className="form-input" name="code" inputMode="numeric" autoComplete="one-time-code"
                pattern="[0-9]{6}" maxLength={6} required />
            </label>
            <Button type="submit" disabled={pending}>Verify and continue</Button>
          </form> : null}
          {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
          <Button type="button" variant="secondary" disabled={pending} onClick={() => startTransition(async () => {
            const result = await signOutStaffAction();
            if (result.error) return setError(result.error);
            setEnrollment(null);
            router.replace("/login");
            router.refresh();
          })}>{sessionExpired ? "Return to sign-in" : "Sign out"}</Button>
        </CardContent>
      </Card>
    </main>
  );
}
