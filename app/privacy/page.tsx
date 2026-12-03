import Link from "next/link";

export default function PrivacyNoticePage() {
  return <main className="mx-auto max-w-2xl space-y-6 px-5 py-12">
    <Link href="/" className="text-sm font-semibold underline">ExtrusionOS</Link>
    <h1 className="text-3xl font-bold">Privacy notice</h1>
    <section className="space-y-2">
      <h2 className="text-lg font-bold">Data used for your account</h2>
      <p>ExtrusionOS uses your name, email, contact number and company role to issue invitations, manage access and protect your account. Sign-in and approval records identify who performed each action.</p>
    </section>
    <section className="space-y-2">
      <h2 className="text-lg font-bold">Customer and delivery records</h2>
      <p>Company staff use customer and delivery contacts to handle orders, share documents and coordinate shipments. The company sets operational contact retention and keeps business and audit records for its documented obligations.</p>
    </section>
    <section className="space-y-2">
      <h2 className="text-lg font-bold">Data requests</h2>
      <p>Contact the company that invited you or handles your order to request access to your personal data or a correction. It will verify the request before disclosing account or contact records.</p>
    </section>
  </main>;
}
