"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/browser";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { getErrorMessage } from "@/lib/utils/errors";

export function AuthForm() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") || "");
    const password = String(form.get("password") || "");
    const supabase = createClient();
    const result = await supabase.auth.signInWithPassword({ email, password });
    setLoading(false);
    if (result.error) return toast.error(getErrorMessage(result.error));
    await supabase.rpc("record_current_login_event", { p_event_type: "login_success" });
    toast.success("Logged in");
    router.replace("/dashboard");
    router.refresh();
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-charcoal p-4">
      <Card className="w-full max-w-md border-white/10">
        <CardContent className="p-8">
          <div className="mb-8">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-orange">Omalco Extrusion</p>
            <h1 className="mt-2 text-3xl font-bold text-slate-950">Login</h1>
            <p className="mt-2 text-sm text-slate-600">Quotation accuracy, die tracking, production visibility, and dispatch control for Omalco Extrusion.</p>
          </div>
          <form onSubmit={submit} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="form-label">Email</span>
              <input className="form-input" name="email" type="email" required autoComplete="email" />
            </label>
            <label className="block space-y-1.5">
              <span className="form-label">Password</span>
              <input className="form-input" name="password" type="password" minLength={6} required autoComplete="current-password" />
            </label>
            <Button disabled={loading} className="w-full" type="submit">{loading ? "Please wait..." : "Login"}</Button>
          </form>
          <p className="mt-5 text-center text-sm text-slate-600">
            Access is by invitation only. Contact your Omalco Extrusion administrator for an account.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
