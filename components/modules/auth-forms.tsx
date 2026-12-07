"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { signInStaffAction } from "@/lib/actions/staff-security";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    const form = new FormData(event.currentTarget);
    const identifier = String(form.get("identifier") || "");
    const password = String(form.get("password") || "");
    if (mode !== "login") {
      setLoading(false);
      return toast.error("Access is by invitation only. Contact your administrator.");
    }
    try {
      const result = await signInStaffAction({ identifier, password });
      if (result.error) return toast.error(result.error);
      router.replace("/dashboard");
      router.refresh();
    } catch {
      toast.error("Sign-in is temporarily unavailable.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal p-4">
      <Card className="w-full max-w-md border-white/10">
        <CardContent className="p-8">
          <div className="mb-8">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-orange">Omalco Extrusion</p>
            <h1 className="mt-2 text-3xl font-bold text-slate-950">{mode === "login" ? "Login" : "Create account"}</h1>
            <p className="mt-2 text-sm text-slate-600">Quotation accuracy, die tracking, production visibility, and dispatch control for Omalco Extrusion.</p>
          </div>
          <form method="post" onSubmit={submit} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="form-label">Username or email</span>
              <input className="form-input" name="identifier" type="text" required autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
            </label>
            <label className="block space-y-1.5">
              <span className="form-label">Password</span>
              <input className="form-input" name="password" type="password" minLength={6} required autoComplete={mode === "login" ? "current-password" : "new-password"} />
            </label>
            <Button disabled={loading} className="w-full" type="submit">{loading ? "Please wait..." : mode === "login" ? "Login" : "Sign up"}</Button>
          </form>
          <p className="mt-5 text-center text-sm text-slate-600">
            No sign-up. Your Omalco Extrusion owner or admin creates your login.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
