# Stock workstream screenshots

These captures use signed-in ExtrusionOS pages and synthetic records in a disposable local Supabase project.

| Screenshot | Visible evidence |
| --- | --- |
| [Warehouse map](01-warehouse-map.png) | The rack list, stock ageing in kg and rupees, and bundle BND-2045-A in Rack A-02 with 58.25 kg actual and 57 kg theoretical. |
| [Rack movement ledger](02-rack-movement-ledger.png) | The matching 58.25 kg debit and credit, scan reference, operator, and unchanged total quantity. |
| [Count schedule](03-count-schedule.png) | Rack priority, interval and an open blind count. |
| [Mobile blind count](04-blind-count-mobile.png) | The storekeeper enters the physical count at 390 px with the expected quantity hidden. |
| [Matched billet lot](05-counted-billet-identity.png) | The measured heat linked to legacy lot LEGACY-HEAT-6, with 82 kg available. |
| [Short-length price list](06-short-length-prices.png) | A released 1.55 m piece with the approved clearance rate of ₹165 per actual kg. |
| [Customer metal after return](07-customer-metal-after-return.png) | 95 kg received, 58 kg of profiles returned, 1 kg process loss, and 36 kg held. The browser check also reads the PDF. |
| [Received inter-site transfer](08-inter-site-transfer-received.png) | Bundle BND-3110-B received into Depot Rack N-01 under delivery challan DC-VERIFY-041. |
| [Invoice weight evidence](09-theoretical-weight-invoice.png) | The invoice bills 57 kg and retains the 58.25 kg measurement. |
| [Conversion approval](10-conversion-billing-approval.png) | The job-work challan and statement support 58 kg at ₹38/kg. |
| [Packaging reconciliation](11-packaging-reconciliation.png) | Packing and central inventory agree at 240 m. |

The [stock workstream report](../../implementation/FS_STOCK_OWNERSHIP_REPORT.md) covers the database checks and factory acceptance.
