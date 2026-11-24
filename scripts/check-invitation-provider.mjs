import { readFileSync } from 'node:fs';
const env={...process.env};
for(const line of readFileSync('.env.local','utf8').split(/\r?\n/)) {
  const match=line.match(/^([A-Z0-9_]+)=(.*)$/);
  if(match) env[match[1]]=match[2].replace(/^['"]|['"]$/g,'');
}
const url=env.NEXT_PUBLIC_SUPABASE_URL;
const key=env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
if(!url || !key) throw Error('Supabase public configuration is missing');
const response=await fetch(`${url}/auth/v1/settings`,{headers:{apikey:key},signal:AbortSignal.timeout(20000)});
if(!response.ok) throw Error(`Auth settings request failed (${response.status})`);
const settings=await response.json();
console.log(JSON.stringify({project:new URL(url).hostname,disable_signup:settings.disable_signup,external_email_enabled:settings.external?.email},null,2));
