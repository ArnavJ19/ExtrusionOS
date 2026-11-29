import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { getSupabasePublishableKey, getSupabaseUrl } from "./config";
import type { Database } from "@/types/database.generated";

async function createCookieClient<Schema>() {
  const cookieStore = await cookies();

  return createServerClient<Schema>(
    getSupabaseUrl(),
    getSupabasePublishableKey(),
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet: { name: string; value: string; options?: any }[]) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Server Components cannot set cookies; middleware refreshes them.
          }
        }
      }
    }
  );
}

export async function createClient() {
  return createCookieClient<any>();
}

export async function createContractClient(): Promise<SupabaseClient<Database>> {
  // @supabase/ssr 0.6 uses the older SupabaseClient generic parameter order.
  return await createCookieClient<Database>() as unknown as SupabaseClient<Database>;
}
