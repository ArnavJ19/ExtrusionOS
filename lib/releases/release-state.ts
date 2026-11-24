import { z } from "zod";

export const releaseStateSchema = z.object({
  database_migration: z.string().regex(/^\d{14}$/).nullable(),
  approved_release: z.object({ git_commit: z.string().regex(/^[0-9a-f]{40}$/), deployment_id: z.string(),
    migration_version: z.string().regex(/^\d{14}$/), approved_by: z.string(), approved_at: z.string(), approval_note: z.string() }).nullable()
});

export function releaseAgreement(state: z.infer<typeof releaseStateSchema>, build: { commit: string | null; deployment: string | null }) {
  if (!state.database_migration) return "Applied database migration ledger is unavailable.";
  if (!build.commit || !build.deployment) return "Build identity is unavailable in this environment.";
  const release = state.approved_release;
  if (!release) return "This environment has no owner-approved release record.";
  if (release.git_commit !== build.commit || release.deployment_id !== build.deployment || release.migration_version !== state.database_migration) {
    return "Runtime build, database ledger and approved release differ. Review release evidence before promotion.";
  }
  return "Runtime build and database ledger match the owner-approved release.";
}
