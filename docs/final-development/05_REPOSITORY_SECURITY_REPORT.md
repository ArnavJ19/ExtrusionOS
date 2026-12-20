# 05 — Repository security report (§47)

**As of:** 15 Dec 2026, branch `feat/phase15-security`.

No credential value appears in this report, in the scan output or in any log. Findings are identified by kind, path, commit and a 12-character SHA-256 fingerprint of the value.

## Current state

| Item | Result | Source |
| --- | --- | --- |
| Visibility | **Public**, unchanged since 13 Dec | `gh api repos/ArnavJ19/ExtrusionOS` |
| GitHub secret scanning | Enabled; 0 open alerts | same, plus `secret-scanning/alerts?state=open` |
| Push protection | Enabled | same |
| Dependabot security updates | Disabled | same |
| `main` branch protection / rulesets | None. A ruleset is prepared at `.github/rulesets/main-release-protection.json` but not applied (D-02). | `branches/main/protection` returns 404; `rulesets` returns 0 |
| Tracked environment files | Only `.env.example` and `.env.staging-e2e.example`, both placeholders | `git ls-files` |

## Secret scan

Tool: `node scripts/security/scan-repository.mjs [--history] [--out file]`. Patterns are in `scripts/security/secret-patterns.mjs` and unit-tested in `tests/phase15-security-unit.test.mjs`.

The scan looks for these credential shapes:
- private keys;
- AWS keys;
- tokens from GitHub, Slack, OpenAI, Anthropic, Google, SendGrid, Meta/WhatsApp and Stripe live keys;
- Supabase `sb_secret_` keys;
- JWTs, including Supabase anon and service keys;
- database URLs with a password;
- assigned `*_SECRET`, `*_PASSWORD`, `*_TOKEN`, `*_API_KEY` and `*_SERVICE_ROLE_KEY` values.

| Scope | Result |
| --- | --- |
| Tracked tree (4,905 files) | **0 findings** |
| History: every commit on every ref in this clone (252 commits with file changes) | **0 credential values** |

Matches reviewed and excluded as not credentials (the values were checked without printing them):

| Location | What it is |
| --- | --- |
| `.github/workflows/fs-quality.yml` | A throwaway CI service container on `127.0.0.1` |
| `.env.staging-e2e.example` | Hyphenated placeholder words |
| `scripts/run-local-staging-smoke.mjs`, `scripts/start-local-acceptance-app.mjs`, `tests/staging-e2e-runtime.test.mjs` | Code references and test placeholders |

**Limits of the scan:**
- It is pattern-based. GitHub secret scanning, which is enabled, is the independent second check.
- It cannot see copies already fetched, forked or cached by others while the repository has been public.
- Merge commits are covered through their parents.

## Credential rotation requirements

No credential was found in the tree or the history, so **no rotation is required by this scan**.

Because the repository is public, rotate at once if any of these is ever found in a commit, issue, pull request, CI log or artifact:
- the Supabase service-role key;
- the database password;
- `CRON_SECRET`, `HEALTH_CHECK_TOKEN`, `WHATSAPP_APP_SECRET` or the WhatsApp access token;
- payment-link signing secrets;
- instrument device tokens.

The order is:
1. Rotate at the provider.
2. Update Vercel and Supabase settings.
3. Revoke the old value.
4. Only then consider removing it from history.

Rewriting shared history needs explicit authorisation and does not remove copies already fetched.

## Sensitive or unnecessary artifacts (tracked)

| Location | Files | Size | Recommendation |
| --- | ---: | ---: | --- |
| `docs/evidence/` | 1,144 | 94.0 MB | Retention decision (D-40). Screenshots and evidence of internal screens; move to private storage. |
| `audit-output/EXOS_ERP_AUDIT_2026-10-20`, `…_2026-10-22`, `EXTRUSIONOS_MASTER_AUDIT_2026-11-11`, `…_PASS2`, `EXTRUSIONOS_FACTORY_DEPLOYMENT_READINESS_2026-12-04.md` | 144 | 7.8 MB | Retention decision (D-40). They describe internal controls and known weaknesses. |
| Evidence logs inside `audit-output/…/evidence` and `docs/evidence/…` | 120 | 10.0 MB | Remove from the tree; keep privately if needed. |
| `.astra-tests.log`, `.business-logic-*.log`, `.codex-dev-3000*.log` (repository root) | 7 | 0.3 MB | Remove from the tree; `*.log` is already ignored for new files. |

None of these files contains a credential (see the scan above). The concern is disclosure of internal process, controls and screens in a public repository.

## Recommendations (owner authorisation required, D-40)

1. **Make the repository private** before real factory data, customer names, staging URLs or Omalco-specific configuration are referenced in it. This is the single most effective control.
2. **Apply the prepared `main` ruleset** (D-02): pull request with passing checks, no force-push, no deletion.
3. **Enable Dependabot security updates.**
4. **Artifact retention:**
   - Keep audit outputs and evidence in private storage, such as a private repository or a Supabase bucket with owner-only access, for 3 years.
   - Delete development logs.
   - Keep only `docs/final-development/` registers in the code repository.
5. **Do not rewrite history** unless a live credential is found; rotation comes first.
6. **Run the scan before every release:** `node scripts/security/scan-repository.mjs --history`. It exits successfully and prints only counts.
