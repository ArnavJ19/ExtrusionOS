import assert from 'node:assert/strict';

const origin = 'https://omalco-extrusion-erp.vercel.app';
for (const path of ['/login', '/signup', '/scan', '/mobile/scan', '/dashboard']) {
  const response = await fetch(new URL(path, origin), { redirect: 'manual' });
  const policy = response.headers.get('permissions-policy');
  const body = await response.text();
  const result = { path, status: response.status, location: response.headers.get('location'), permissionsPolicy: policy };
  if (path === '/login') {
    assert.equal(response.status, 200);
    assert.equal(/href=["']\/signup(?:["'?])/.test(body), false, 'Login must not offer public signup');
    result.signupLinkPresent = false;
    const scriptPaths = [...body.matchAll(/<script[^>]+src="([^"?]+(?:\?[^\"]*)?)"/g)]
      .map(match => match[1]).filter(path => path.startsWith('/_next/'));
    const scripts = await Promise.all(scriptPaths.map(async path => (await fetch(new URL(path, origin))).text()));
    const projectHost = 'pkawmdxtmsdgigsehcmb.supabase.co';
    assert.ok(scripts.some(script => script.includes(projectHost)), 'Production client must target the repaired Supabase project');
    result.supabaseProjectHost = projectHost;
  }
  if (path === '/scan' || path === '/mobile/scan') assert.match(policy ?? '', /camera=\(self\)/);
  else assert.match(policy ?? '', /camera=\(\)/);
  if (path === '/signup') assert.ok(response.status >= 300 && response.status < 400, 'Signup must redirect');
  console.log(JSON.stringify(result));
}
