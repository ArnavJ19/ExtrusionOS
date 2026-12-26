import { PageNotFound } from "@/components/ui/page-not-found";

export default function PortalNotFound() {
  return <PageNotFound description="The record may have been removed, or your account may not include it. Ask your Omalco Extrusion contact if you expected to see it." links={[{ href: "/dashboard", label: "Portal home" }]} />;
}
