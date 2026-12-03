# Dealer, customer and export service

28 November 2026

## Connected workflows

| FS | Entry point | Evidence carried between records |
| --- | --- | --- |
| FS-23 | `/portal/dealer` and dealer setup under `/customers/service` | The dealer's price slab and profile rates meet reconciled mill-finish stock. Dealer-held balances come from the custody ledger. Quantity discounts are frozen on the submitted dealer request. Issued invoices less credits determine quarterly turnover progress. The linked billing customer determines the dealer admin's statement and invoice access. |
| FS-32 | `/compliance/renewals` | Each obligation has an owner, an expiry, private certificate versions and a configurable lead time. The nightly job records each due reminder once at the applicable lead, 60, 30, 7 or expiry threshold. |
| FS-69 | `/portal/self-service` and the order's customer service workspace | Released shipments, stage history, invoice and packing downloads, published test certificates, a statement and payment link share customer-scoped records. Drawing and shade decisions record the customer identity and revision. Reorders carry source lines. Complaints create NCRs with private photos for quality closure. |
| FS-85 | Customer integration tab and `/api/customer/v1` | Expiring keys read one customer's sales orders, released dispatches and allowed documents. The database records access and limits requests. Dispatch release and invoice issue enqueue signed events for a configured customer destination. |
| FS-128 | `/tenders/links` and `/exports/register` | Same-company source keys connect tenders and exports to quotations and sales orders. Both registers link back to their sales sources. Export evidence is private and has a recorded verification state. Existing company feature flags control access to the two registers. |

The dealer request uses the existing dealer order command. It leaves stock allocation to the factory acceptance workflow. Sales reviews customer reorders using the saved order lines and the original quotation when one is available. Accounts publishes a provider-issued link against the exact outstanding balance and expiry. The portal stops offering the link when the balance or expiry changes.

Four additive migrations extend the existing customer, dealer, compliance and export records. Public commands check staff, dealer or portal identity. Private tables and file storage are blocked from direct browser access. The existing FS-116 order master keys are reused for tender and export lineage. Historical records with unresolved links are visible to authorised staff for review.

## Integration settings

Customer API clients send an `Authorization: Bearer` header to `GET /api/customer/v1/orders`, `GET /api/customer/v1/dispatches`, or `GET /api/customer/v1/orders/{id}`. Orders and dispatches are paginated in tens. Order document entries provide the type and ID for `GET /api/customer/v1/orders/{orderId}/documents/{kind}/{id}`. Responses are private and uncached. An exhausted key limit returns `429` and `Retry-After`.

Set `FS_CUSTOMER_PAYMENT_ORIGINS` to the checkout origins that Accounts uses. For webhooks, configure `FS_CUSTOMER_WEBHOOK_DESTINATIONS` with the company ID, customer ID, label and exact HTTPS URL, and set `FS_CUSTOMER_WEBHOOK_SIGNING_KEY` in the server environment. The customer receives a per-subscription signing secret. Verify `X-EOS-Signature` as HMAC-SHA256 over the value of `X-EOS-Timestamp`, a period and the raw request body. Treat `X-EOS-Delivery` as the idempotency identifier and apply a timestamp tolerance.

The existing authenticated morning or hourly cron endpoint processes webhook deliveries. The lease prevents two workers from claiming the same eligible attempt. A failed delivery is retried with backoff. The compliance job runs in the nightly Autopilot schedule, with a named pg_cron entry when that extension is present and there is no shared nightly registry job.

## Local acceptance

Run the focused database check with `node --no-warnings --test --experimental-strip-types tests/fs-customer-service.test.mjs`. It rebuilds the migration chain and exercises two companies, two customers and two dealers with database roles. The browser capture script uses the real Next.js pages, actions and route handlers with synthetic Supabase Auth and Storage endpoints backed by the replayed database. Run it with `node --import tsx scripts/fs-customer-service-capture.mjs` and local loopback access.

The focused check passed all six checks, and the browser script passed all five workflow scenarios. It submitted a discounted dealer order, recorded a customer approval and reorder, downloaded invoices and shipment documents, uploaded and retrieved a private complaint photo, closed the NCR, renewed a certificate, issued a customer API key, verified a signed delivery to a synthetic receiver, and verified a linked export packing list. It also denied a second customer's document requests and checked the order page at 390 px. The nightly compliance entry point generated one reminder and deduplicated its repeat.

The migration replay applied all 382 baseline and migration files. The dispatch-release hook also queued a single safely projected event for the synthetic shipment's customer.

TypeScript and lint passed, with five existing lint warnings. The final `npm run build -- --webpack` production build passed and generated all 282 static pages. The default Turbopack build failed while starting its Windows CSS worker.

The full test run passed 3,578 of 3,582 checks. It exposed a quotation detail rendering regression from the new commercial links. The link loader now runs before the detail renders, and the 14-test quotation and dispatch browser file passed afterward. It also checks the exact tender and export links and hides them for the sales role.

Three failures from that full run remain in earlier workstreams. AP-028 expected an edited die-service proposal and received accepted, including when the replay ended before these four migrations. The NOV batch 9 source assertion still expects `DataTable` where the current source uses `RegisterTable`. The search source assertion still expects a direct `entityLink` call where the current source uses `searchRecordLink`.

| Screenshot | Observed result |
| --- | --- |
| [Dealer catalogue](../evidence/FS_CUSTOMER_SERVICE/01-dealer-catalogue.png) | Factory stock, dealer-held stock, assigned rates, quarterly progress and a submitted order with its quantity discount. |
| [Customer order](../evidence/FS_CUSTOMER_SERVICE/02-customer-order.png) and [mobile view](../evidence/FS_CUSTOMER_SERVICE/06-customer-mobile.png) | Status history, issued documents, recorded drawing approval, submitted reorder and complaint. |
| [Compliance renewals](../evidence/FS_CUSTOMER_SERVICE/03-compliance-renewals.png) and [version history](../evidence/FS_CUSTOMER_SERVICE/08-certificate-history.png) | The owner's reminder and both retained certificate versions. |
| [API and webhooks](../evidence/FS_CUSTOMER_SERVICE/04-customer-api-and-webhooks.png) | Scoped credential, accepted and denied access, and the synthetic receiver's delivery receipt. |
| [Export register](../evidence/FS_CUSTOMER_SERVICE/05-export-register.png) and [tender links](../evidence/FS_CUSTOMER_SERVICE/09-tender-lineage.png) | The same quotation and order keys, and a verified packing-list document. |
| [Staff NCR closure](../evidence/FS_CUSTOMER_SERVICE/07-staff-ncr.png) | The recorded customer decision, private complaint photo link and the factory's closure finding. |

Hosted migration, signed-in staging, the external payment provider and the customer's webhook receiver require a separate rollout check. The implementation is in the detached development checkout. The current `main` tip is 25 commits ahead of its base.
