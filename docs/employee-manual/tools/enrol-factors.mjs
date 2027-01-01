// Gives the demo owner, admin and accounts logins a second factor, so their sign-in works as on the live system.
import { createClient } from "@supabase/supabase-js";
import { loadState, saveState, stack, totp } from "./local.mjs";
for (const key of process.argv.slice(2)) {
  const state = loadState(), user = state.users[key]; if (user.totp) continue;
  const db = createClient(stack.API_URL, stack.ANON_KEY, { auth: { persistSession: false } });
  const signed = await db.auth.signInWithPassword({ email: user.email, password: user.password }); if (signed.error) throw signed.error;
  const { data, error } = await db.auth.mfa.enroll({ factorType: "totp", friendlyName: "Phone" }); if (error) throw error;
  const verified = await db.auth.mfa.challengeAndVerify({ factorId: data.id, code: totp(data.totp.secret) }); if (verified.error) throw verified.error;
  user.totp = data.totp.secret; saveState(state); console.log(key, "ready");
}
