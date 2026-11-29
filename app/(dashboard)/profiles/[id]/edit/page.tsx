import { ProfileFormClient } from "@/components/modules/profiles/profile-form-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import Link from "next/link";

export default async function EditProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "update", "profiles")) redirect(`/profiles/${id}`);
  return <>
    {["owner", "admin"].includes(context.role) ? <Link className="mb-3 inline-block text-sm font-semibold underline" href={`/settings/master-cleanup?master=aluminium_profiles&scope=all&q=${encodeURIComponent(id)}`}>Request a section weight or alloy change</Link> : null}
    <ProfileFormClient context={context} profileId={id} />
  </>;
}
