# Demand, pricing and quotations

The screenshots were captured in Chromium against a local Next.js instance and a dedicated Supabase PostgreSQL 17 stack. The staff and dealer sessions used Supabase Auth and real application routes. Every company, user, market rate, measurement and engineering reference shown is synthetic.

| Workstream item | Evidence |
| --- | --- |
| FS-20. Metal reference and quote outcomes | [Priced quotation and linked CRM](01-quotation-reference.png), [monthly outcomes](11-monthly-quote-outcomes.png) |
| FS-121. CRM linkage | [Opportunity linked to the quotation](02-crm-quote-lineage.png), [confirmed order visible in CRM](12-crm-converted-order.png) |
| FS-71. Sales forecast | [Order book and weighted CRM pipeline](03-order-book-and-forecast.png) |
| FS-72. Metal exposure | [Metal position after a back-to-back booking](04-metal-position-and-booking.png) |
| FS-22. Engineering and cutting | [Versioned sign-off](05-engineering-signoff.png), [stock and offcuts](06-cut-plan-with-offcuts.png), [mobile cut plan](07-cut-plan-mobile.png), [dealer revision](10-dealer-project-revision.png), [order linked to the revised project](13-dealer-project-order.png) |
| FS-66. Counter sale | [Priced free-stock bundle](08-counter-sale-review.png), [posted sale with invoice and gate pass](09-counter-sale-invoice-and-gate-pass.png) |

See the [implementation and verification record](../../implementation/FS_SALES_DEMAND_REPORT.md).
