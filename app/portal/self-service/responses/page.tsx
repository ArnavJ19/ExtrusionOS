import Link from "next/link";
import { CustomerSelfService } from "@/components/modules/customer-self-service";
import { portalPath } from "@/components/modules/customer-service/portal";
import { serviceLink } from "@/components/modules/customer-service/layout";

export default function CustomerDeliveryRequestsPage() {
  return <div>
    <nav className="mx-auto max-w-4xl px-4 pt-5 sm:px-8"><Link className={serviceLink} href={portalPath}>Your orders</Link></nav>
    <CustomerSelfService />
  </div>;
}
