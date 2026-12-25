# Metrics and calculations

Made by `scripts/dealer-bi-tracker.mjs` from the code and the evidence in `docs/om-udyog-bi/evidence`. Do not edit by hand: change the code, rerun the tests, run the script.

Every figure of a report, dashboard, management report, file and mail is read from one place: the measures of the data sets below, in `private.trade_fields`. A cancelled bill counts nowhere. A credit note lowers sales, weight, cost and profit on its own date. A ratio without a base is empty, not zero. Money has two decimals, weight three.

## Key figures

| Figure | Meaning | Formula | Source | Unit | Date | Returns | Needs |
|---|---|---|---|---|---|---|---|
| Net sales | Sales without GST, after discounts and returns | Sum of the taxable amount of posted bill lines, less credit note lines | trade_docs, trade_doc_lines | ₹ | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Sold weight | Weight billed, less weight returned | Sum of billed kg | trade_doc_lines | kg | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Gross profit | Net sales less the cost the stock had when it was sold | Net sales - cost of goods sold, only for lines with a recorded cost | trade_doc_lines.cost_amount, posted with the bill | ₹ | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere | A purchase rate on the receipt |
| Gross margin | Gross profit as a share of net sales | 100 x gross profit / net sales of the same lines | As above | % | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Gross profit per kg | Gross profit for each kg sold | Gross profit / kg of the same lines | As above | ₹ a kg | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Average selling price per kg | Net sales for each kg sold | Net sales / kg | trade_doc_lines | ₹ a kg | Date of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Net profit | What is left after all recorded expenses | Income less expenses of the balanced ledger | trade_finance_postings | ₹ | Date of the accounting entry | Credit notes are entries of their own | Expenses entered as vouchers |
| Inventory value | Cost of the stock on hand | Sum of the value left in the cost layers (weighted average or first in, first out, as the dealer has set) | trade_cost_layers | ₹ | Now | Returned goods come back at the cost they left with |  |
| Inventory turnover | How often the stock is sold in a year | Cost of goods sold / average stock value, for a year | Ledger or trade_special 'turnover' | times a year | Period; average of its start and end | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Inventory days | Days the stock lasts | Average stock value / cost of goods sold x days | Ledger | days | Period; average of its start and end | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Receivable days | Days until customers pay | Average trade debtors / net credit sales x days | Ledger, credit bills | days | Period; average of its start and end | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Payable days | Days until suppliers are paid | Average trade creditors / purchases x days. All purchases count as credit purchases | Ledger, receipts | days | Period; average of its start and end | Credit notes are taken off on their own date; cancelled bills count nowhere | Supplier bills and payments recorded |
| Cash conversion cycle | Days the money is tied up | Inventory days + receivable days - payable days | The three above | days | Period | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Return on inventory investment | Gross profit a year for each rupee in stock | Gross profit / average stock value, for a year | trade_special 'turnover' | ₹ for each ₹ | Period | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Reorder point | The stock at which an order is due | Demand in the lead time + safety stock, but never below a level a person set | Forecast | kg or units | Today | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Safety stock | Reserve against uneven demand | Service factor x deviation of daily demand x square root of the lead time | Forecast | kg or units | Today | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Available to sell | Stock that can be promised | Available bundles less active, picked and staged reservations | trade_lots, trade_reservations | pieces, kg | Now | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Stock cover | Days until the free stock is gone | Free stock / average daily sales of 90 days, or of the days known if fewer | trade_movements | days | Now | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Cutting yield | Useful pieces out of the material cut | 100 x kg of cut pieces / kg cut. Offcuts are shown apart | trade_docs (cutting) | % | Date of the cut | Reversed cuts do not count |  |
| Inventory accuracy | Bundles found exactly as recorded | 100 x bundles without a difference / bundles counted, in counts sent for review or posted | trade_docs (count) | % | Date of the count | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Inventory shrinkage | Weight missing in counts | 100 x net kg missing / kg counted against | trade_docs (count) | % | Date of the count | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Quotation conversion | Quotations that became an order or a bill | 100 x converted / quotations sent. Drafts, waiting and cancelled ones do not count | trade_docs | % | Date of the quotation | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Supplier on-time delivery | Receipts on or before the promised date | 100 x receipts in time / receipts with a promised date | trade_docs (receipt, purchase order) | % | Date of the receipt | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Customer outstanding | What customers owe on posted bills | Total - paid - credited | trade_docs | ₹ | Now | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Supplier outstanding | What is owed to suppliers | Opening + bills - payments - credits, without reversed entries | trade_supplier_entries | ₹ | Now | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Working capital | Money in the running business | Stock + dues + cash and bank + advances and input GST - creditors - customer advances - output GST - other dues | Ledger | ₹ | End of the period | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Landed cost | Goods value plus freight and other cost of getting them | Receipt value + landed cost vouchers, shared by kg or unit | trade_landed_costs | ₹ a kg | Date of the receipt | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Customer retention | Customers of last month who bought again this month | 100 x those customers / customers who bought last month | Posted bills | % | Month of the bill | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Stockout rate | Product days without stock | 100 x days without stock / (products with a stock level x days) | trade_movements | % | Period | Credit notes are taken off on their own date; cancelled bills count nowhere |  |
| Holding cost | Estimated yearly cost of keeping the stock | Stock value x the yearly percentage set under limits | trade_thresholds | ₹ | Now | Credit notes are taken off on their own date; cancelled bills count nowhere |  |

## Data sets

| Data set | Holds | Rights | Tables |
|---|---|---|---|
| sales | Sales lines | sell,finance_view | trade_approvals, trade_docs, trade_doc_lines, trade_sites, trade_customers, trade_customer_terms, trade_payments, trade_products, aluminium_profiles |
| bills | Sales bills | sell,finance_view | trade_doc_lines, trade_approvals, trade_docs, trade_sites, trade_customers, trade_customer_terms, trade_payments |
| payments | Customer payments | payment,finance_view | trade_finance_postings, trade_statement_lines, trade_payments, trade_sites, trade_customers, trade_docs |
| stock | Stock now | view | trade_lots, trade_sites, trade_locations, trade_vendors, trade_doc_lines, trade_docs, profile_stock_batches, trade_products, aluminium_profiles, trade_cost_layers, trade_reservations, trade_movements |
| moves | Stock movements | view | trade_movements, trade_lots, trade_sites, trade_docs, trade_locations, trade_products, aluminium_profiles, trade_cost_layers |
| reserved | Reservations | view | trade_reservations, trade_doc_lines, trade_docs, trade_lots, trade_sites, trade_locations, trade_products, aluminium_profiles |
| cuts | Cutting | view | trade_docs, trade_sites, trade_doc_lines, trade_products, aluminium_profiles |
| counts | Stock counts | view | trade_docs, trade_doc_lines, trade_sites, trade_lots, trade_locations, trade_products, aluminium_profiles, trade_cost_layers |
| locations | Racks now | view | trade_locations, trade_sites, trade_lots, trade_products, trade_cost_layers |
| weights | Weight checks | view | trade_weight_checks, trade_lots, trade_sites, trade_vendors, trade_products, aluminium_profiles |
| scans | QR scans | view | trade_lots, trade_locations, trade_docs, trade_scans, trade_sites |
| purchases | Goods received | procure,cost,finance_view | trade_supplier_entries, trade_docs, trade_doc_lines, trade_sites, trade_vendors, trade_lots, trade_landed_costs, trade_products, aluminium_profiles |
| supply | Purchase orders and requests | procure,replenish,cost,finance_view | trade_docs, trade_doc_lines, trade_sites, trade_vendors, trade_products, aluminium_profiles |
| payables | Supplier account | finance_view,cost | trade_supplier_entries, trade_statement_lines, trade_finance_postings, trade_vendors, trade_sites, trade_docs, trade_units, trade_legal_entities |
| ledger | Accounting entries | finance_view | trade_finance_postings, trade_accounts, trade_docs, trade_vouchers, trade_payments, trade_sites |
| vouchers | Vouchers | finance_view | trade_vouchers, trade_sites, trade_docs |
| statement | Bank and GST statements | finance_view | trade_statement_lines, trade_supplier_entries, trade_vendors |
| days | Day closings | close_day,finance_view | trade_day_closes, trade_sites |
| orders | Sales orders | view | trade_docs, trade_doc_lines, trade_sites, trade_customers, trade_products, aluminium_profiles |
| docs | All documents | view | trade_doc_lines, trade_docs, trade_followups, trade_evidence, trade_papers, trade_sites, trade_customers, trade_vendors |
| approvals | Approvals | view | trade_approvals, trade_sites, trade_docs |
| alerts | Alerts and exceptions | view | trade_alerts, trade_alert_rules, trade_docs, trade_sites |
| audit | Audit trail | audit | audit_logs_enterprise, trade_docs, trade_sites, audit_logs, trade_units, trade_staff |
| customers | Customers | customer,finance_view | trade_complaints, trade_customers, trade_customer_terms, trade_doc_lines, trade_approvals, trade_docs, trade_sites, trade_payments, trade_products, aluminium_profiles |
| suppliers | Suppliers | supplier,procure,finance_view | trade_vendors, trade_supplier_entries, trade_statement_lines, trade_finance_postings, trade_sites, trade_docs, trade_units, trade_legal_entities |
| products | Products | view | trade_vendors, trade_product_plans, trade_lots, trade_movements, trade_docs, trade_products, aluminium_profiles, trade_cost_layers, trade_reservations |
| demand | Demand not met | quote,procure,cost | trade_demand, trade_sites, trade_customers, trade_docs, trade_doc_lines, trade_products, aluminium_profiles |
| complaints | Complaints | customer,return,finance_view | trade_complaints, trade_sites, trade_customers, trade_docs, trade_products, aluminium_profiles |
| prices | Price rules | price,sell,cost | trade_price_rules, trade_customers, trade_sites, trade_products, aluminium_profiles |
| records | Statutory records | finance_view,audit | trade_records |
| metal | Aluminium price | price,procure,cost | trade_metal_prices |
| followups | Quotation follow-ups | quote,finance_view | trade_followups, trade_docs, trade_sites |
| staff | People | audit | trade_staff, trade_sites |
| transporters | Transporters | view | trade_transporters |
| papers | Issued papers | finance_view,audit | trade_papers, trade_sites |
| pieces | Pieces now | view | trade_pieces, trade_lots, trade_movements, trade_docs, trade_sites, trade_locations, trade_products, aluminium_profiles |
| revisions | Quotation revisions | quote,finance_view | trade_docs, trade_sites, trade_customers |

## Every measure

`f` is a line of the data set; a measure without a formula is the sum of its own field. `cost` in the last column: only for roles that may see cost.

### Sales lines (`sales`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `bills` | Bills | `count(distinct f.doc_id) filter (where not f.is_return)` |  |
| `customers` | Customers | `count(distinct f.customer_id)` |  |
| `sections` | Sections | `count(distinct f.section)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `metres` | Metres | `sum(f.metres)` |  |
| `feet` | Feet | `sum(f.metres) / 0.3048` |  |
| `gross` | Before discount | `sum(f.gross)` |  |
| `discount` | Discount | `sum(f.discount)` |  |
| `discount_rate` | Discount % | `100 * sum(f.discount) / nullif(sum(f.gross), 0)` |  |
| `taxable` | Net sales | `sum(f.taxable)` |  |
| `tax` | GST | `sum(f.tax)` |  |
| `total` | Total | `sum(f.total)` |  |
| `cost` | Cost of goods | `sum(f.cost)` | cost |
| `uncosted` | Sales without a cost | `sum(f.taxable) filter (where f.cost is null)` | cost |
| `gp` | Gross profit | `sum(f.taxable - f.cost) filter (where f.cost is not null)` | cost |
| `margin` | Gross margin % | `100 * sum(f.taxable - f.cost) filter (where f.cost is not null) / nullif(sum(f.taxable) filter (where f.cost is not null), 0)` | cost |
| `gp_per_kg` | Gross profit per kg | `sum(f.taxable - f.cost) filter (where f.cost is not null) / nullif(sum(f.kg) filter (where f.cost is not null), 0)` | cost |
| `price_per_kg` | Price per kg | `sum(f.taxable) filter (where f.kg <> 0) / nullif(sum(f.kg), 0)` |  |
| `cost_per_kg` | Cost per kg | `sum(f.cost) filter (where f.kg <> 0) / nullif(sum(f.kg) filter (where f.cost is not null), 0)` | cost |
| `lowest_rate` | Lowest rate | `min(f.rate)` |  |
| `highest_rate` | Highest rate | `max(f.rate)` |  |
| `returns` | Returns | `-sum(f.taxable) filter (where f.is_return)` |  |
| `returns_kg` | Returned kg | `-sum(f.kg) filter (where f.is_return)` |  |
| `average_bill` | Average bill | `sum(f.taxable) / nullif(count(distinct f.doc_id) filter (where not f.is_return), 0)` |  |
| `first_day` | First sold | `min(f.day)` |  |
| `last_day` | Last sold | `max(f.day)` |  |
| `discount_cost` | Margin % before discount | `100 * (sum(f.gross - f.cost) filter (where f.cost is not null)) / nullif(sum(f.gross) filter (where f.cost is not null), 0)` | cost |

### Sales bills (`bills`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `bills` | Bills | `count(*)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `taxable` | Taxable | `sum(f.taxable)` |  |
| `cgst` | CGST | `sum(f.cgst)` |  |
| `sgst` | SGST or UTGST | `sum(f.sgst)` |  |
| `igst` | IGST | `sum(f.igst)` |  |
| `tax` | GST | `sum(f.tax)` |  |
| `discount` | Discount | `sum(f.discount)` |  |
| `total` | Total | `sum(f.total)` |  |
| `paid` | Paid | `sum(f.paid)` |  |
| `credited` | Credited | `sum(f.credited)` |  |
| `due` | Due | `sum(f.due)` |  |
| `overdue` | Overdue | `sum(f.due) filter (where f.days_late > 0)` |  |
| `b0` | Not due | `sum(f.due) filter (where coalesce(f.days_late, 0) <= 0)` |  |
| `b30` | 1 to 30 days late | `sum(f.due) filter (where f.days_late between 1 and 30)` |  |
| `b60` | 31 to 60 days | `sum(f.due) filter (where f.days_late between 31 and 60)` |  |
| `b90` | 61 to 90 days | `sum(f.due) filter (where f.days_late between 61 and 90)` |  |
| `b91` | Over 90 days | `sum(f.due) filter (where f.days_late > 90)` |  |
| `cost` | Cost of goods | `sum(f.cost)` | cost |
| `gp` | Gross profit | `sum(f.taxable - f.cost) filter (where f.cost is not null)` | cost |
| `margin` | Gross margin % | `100 * sum(f.taxable - f.cost) filter (where f.cost is not null) / nullif(sum(f.taxable) filter (where f.cost is not null), 0)` | cost |
| `average_days` | Average days to pay | `avg(f.days_to_pay)` |  |
| `average_delay` | Average days late | `avg(f.days_delayed)` |  |
| `collected_percent` | Collected % | `100 * sum(f.paid) / nullif(sum(f.total - f.credited), 0)` |  |
| `credit_cost` | Cost of credit | `sum(f.taxable * coalesce(f.days_to_pay, private.business_today() - f.day) * private.trade_threshold(f.unit_id, 'credit_percent') / 36500) filter (where f.terms = 'credit')` | cost |

### Customer payments (`payments`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `amount` | Amount | `sum(f.amount)` |  |
| `received` | Received | `sum(f.received)` |  |
| `refunded` | Refunded | `sum(f.refunded)` |  |
| `on_account` | On account | `sum(f.on_account)` |  |
| `adjusted` | Adjusted against bills | `sum(f.adjusted)` |  |

### Stock now (`stock`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `bundles` | Bundles | `count(*)` |  |
| `sections` | Sections | `count(distinct f.section)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `kg_piece` | kg a piece | `sum(f.kg) filter (where f.kind = 'profile') / nullif(sum(f.qty) filter (where f.kind = 'profile'), 0)` |  |
| `theoretical_kg` | Theoretical kg | `sum(f.theoretical_kg)` |  |
| `measured_kg` | Measured kg | `sum(f.measured_kg)` |  |
| `weight_gap` | Difference % | `100 * (sum(f.kg) filter (where f.weight_basis = 'measured') - sum(f.theoretical_kg) filter (where f.weight_basis = 'measured')) / nullif(sum(f.theoretical_kg) filter (where f.weight_basis = 'measured'), 0)` |  |
| `metres` | Metres | `sum(f.metres)` |  |
| `feet` | Feet | `sum(f.metres) / 0.3048` |  |
| `reserved` | Reserved | `sum(f.reserved)` |  |
| `reserved_kg` | Reserved kg | `sum(f.reserved_kg)` |  |
| `free` | Free | `sum(f.free)` |  |
| `free_kg` | Free kg | `sum(f.free_kg)` |  |
| `damaged_kg` | Damaged kg | `sum(f.kg) filter (where f.status = 'damaged')` |  |
| `scrap_kg` | Scrap kg | `sum(f.kg) filter (where f.status = 'scrap')` |  |
| `held_kg` | Held kg | `sum(f.kg) filter (where f.status in ('hold', 'quarantined'))` |  |
| `rate` | Cost rate | `sum(f.stock_value) / nullif(sum(case when f.kind = 'profile' then f.kg else f.qty end * (1 - f.uncosted_share)), 0)` | cost |
| `stock_value` | Value | `sum(f.stock_value)` | cost |
| `uncosted_kg` | kg without a cost | `sum(f.kg * f.uncosted_share)` | cost |
| `oldest` | Oldest days | `max(f.age)` |  |
| `average_age` | Average age | `sum(f.age * f.kg) / nullif(sum(f.kg), 0)` |  |
| `holding` | Holding cost a year | `sum(f.stock_value * private.trade_threshold(f.unit_id, 'holding_percent') / 100)` | cost |
| `holding_so_far` | Holding cost so far | `sum(f.stock_value * f.age * private.trade_threshold(f.unit_id, 'holding_percent') / 36500)` | cost |
| `d30` | 0 to 30 days | `sum(f.kg) filter (where f.age <= 30)` |  |
| `d60` | 31 to 60 days | `sum(f.kg) filter (where f.age between 31 and 60)` |  |
| `d90` | 61 to 90 days | `sum(f.kg) filter (where f.age between 61 and 90)` |  |
| `d180` | 91 to 180 days | `sum(f.kg) filter (where f.age between 91 and 180)` |  |
| `d181` | Over 180 days | `sum(f.kg) filter (where f.age > 180)` |  |

### Stock movements (`moves`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `bundles` | Bundles | `count(distinct f.lot_id)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `qty_in` | In | `sum(f.qty_in)` |  |
| `qty_out` | Out | `sum(f.qty_out)` |  |
| `kg_in` | In kg | `sum(f.kg_in)` |  |
| `kg_out` | Out kg | `sum(f.kg_out)` |  |
| `received_kg` | Received kg | `sum(f.kg) filter (where f.direction = 'inward')` |  |
| `issued_kg` | Issued kg | `-sum(f.kg) filter (where f.direction = 'outward')` |  |
| `sold_kg` | Sold kg | `-sum(f.kg) filter (where f.kind = 'sales_issue')` |  |
| `damage_kg` | Damaged kg | `sum(f.kg_after) filter (where f.kind = 'damage' and f.to_status = 'damaged')` |  |
| `scrap_made_kg` | Scrap kg | `sum(f.kg_after) filter (where f.to_status = 'scrap' and f.from_status is distinct from 'scrap')` |  |
| `adjusted_kg` | Corrected kg | `sum(f.kg) filter (where f.kind = 'stock_adjustment')` |  |
| `value` | Value at today's cost | `sum(f.move_value)` | cost |

### Reservations (`reserved`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `hours_to_pick` | Hours to pick | `avg(f.hours_to_pick)` |  |

### Cutting (`cuts`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `cuts` | Records | `count(*)` |  |
| `stock_pieces` | Stock pieces | `sum(f.stock_pieces)` |  |
| `source_kg` | Input kg | `sum(f.source_kg)` |  |
| `cut_pieces` | Cut pieces | `sum(f.cut_pieces)` |  |
| `cut_kg` | Cut kg | `sum(f.cut_kg)` |  |
| `remnant_kg` | Offcut kg | `sum(f.remnant_kg)` |  |
| `scrap_kg` | Scrap kg | `sum(f.scrap_kg)` |  |
| `saw_loss_kg` | Saw loss kg | `sum(f.saw_loss_kg)` |  |
| `loss_value` | Saw loss value | `sum(f.loss_value)` | cost |
| `yield` | Yield % | `100 * sum(f.cut_kg) filter (where f.status = 'posted') / nullif(sum(f.source_kg) filter (where f.status = 'posted'), 0)` |  |
| `recovery` | Yield with offcuts % | `100 * sum(f.cut_kg + f.remnant_kg) filter (where f.status = 'posted') / nullif(sum(f.source_kg) filter (where f.status = 'posted'), 0)` |  |
| `waste` | Waste % | `100 * sum(f.scrap_kg + f.saw_loss_kg) filter (where f.status = 'posted') / nullif(sum(f.source_kg) filter (where f.status = 'posted'), 0)` |  |

### Stock counts (`counts`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `lines` | Bundles counted | `count(*)` |  |
| `right_lines` | Bundles right | `count(*) filter (where coalesce(f.difference, 0) = 0)` |  |
| `accuracy` | Accuracy % | `100.0 * count(*) filter (where coalesce(f.difference, 0) = 0) / nullif(count(*), 0)` |  |
| `system_qty` | System | `sum(f.system_qty)` |  |
| `counted_qty` | Counted | `sum(f.counted_qty)` |  |
| `difference` | Difference | `sum(f.difference)` |  |
| `system_kg` | System kg | `sum(f.system_kg)` |  |
| `difference_kg` | Difference kg | `sum(f.difference_kg)` |  |
| `shortage_kg` | Short kg | `-sum(f.difference_kg) filter (where f.difference_kg < 0)` |  |
| `shrinkage` | Shrinkage % | `-100 * sum(f.difference_kg) / nullif(sum(f.system_kg), 0)` |  |
| `difference_value` | Difference value | `sum(f.difference_value)` | cost |

### Racks now (`locations`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `places` | Locations | `count(*)` |  |
| `used` | In use | `count(*) filter (where f.bundles > 0)` |  |
| `occupancy` | In use % | `100.0 * count(*) filter (where f.bundles > 0) / nullif(count(*), 0)` |  |
| `bundles` | Bundles | `sum(f.bundles)` |  |
| `pieces` | Pieces | `sum(f.pieces)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `capacity_bundles` | Room for bundles | `sum(f.capacity_bundles)` |  |
| `capacity_kg` | Capacity kg | `sum(f.capacity_kg)` |  |
| `fill` | Filled % | `avg(f.fill_percent)` |  |
| `sections` | Sections | `max(f.sections)` |  |
| `oldest` | Oldest days | `max(f.oldest)` |  |
| `stock_value` | Value | `sum(f.stock_value)` | cost |

### Weight checks (`weights`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `checks` | Checks | `count(*)` |  |
| `qty` | Pieces | `sum(f.qty)` |  |
| `theoretical_kg` | Theoretical kg | `sum(f.theoretical_kg)` |  |
| `book_kg` | Book kg | `sum(f.book_kg)` |  |
| `measured_kg` | Measured kg | `sum(f.measured_kg)` |  |
| `difference_kg` | Difference kg | `sum(f.difference_kg)` |  |
| `theory_gap` | Against theory % | `100 * (sum(f.measured_kg) - sum(f.theoretical_kg)) / nullif(sum(f.theoretical_kg), 0)` |  |
| `book_gap` | Against books % | `100 * sum(f.difference_kg) / nullif(sum(f.book_kg), 0)` |  |

### QR scans (`scans`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `scans` | Scans | `count(*)` |  |
| `failed` | Not found | `count(*) filter (where not f.ok)` |  |
| `codes` | Different codes | `count(distinct f.ref_id)` |  |

### Goods received (`purchases`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `receipts` | Receipts | `count(distinct f.doc_id)` |  |
| `lines` | Lines | `count(*)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `expected_qty` | Expected | `sum(f.expected_qty)` |  |
| `short_qty` | Short | `sum(greatest(f.expected_qty - f.qty, 0))` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `theoretical_kg` | Theoretical kg | `sum(f.theoretical_kg)` |  |
| `weight_gap` | Weight difference % | `100 * (sum(f.kg) - sum(f.theoretical_kg)) / nullif(sum(f.theoretical_kg), 0)` |  |
| `amount` | Goods value | `sum(f.amount)` | cost |
| `landed` | Freight and other cost | `sum(f.landed)` | cost |
| `landed_amount` | Landed cost | `sum(f.landed_amount)` | cost |
| `rate_per_kg` | Rate per kg | `sum(f.amount) filter (where f.product_kind = 'profile') / nullif(sum(f.kg) filter (where f.product_kind = 'profile' and f.amount is not null), 0)` | cost |
| `landed_per_kg` | Landed per kg | `sum(f.landed_amount) filter (where f.product_kind = 'profile') / nullif(sum(f.kg) filter (where f.product_kind = 'profile' and f.amount is not null), 0)` | cost |
| `lowest_rate` | Lowest rate | `min(f.rate)` | cost |
| `highest_rate` | Highest rate | `max(f.rate)` | cost |
| `variance` | Change from the last rate | `sum((f.rate - f.last_rate) * f.basis_qty)` | cost |
| `order_variance` | Against the order rate | `sum((f.rate - f.order_rate) * f.basis_qty)` | cost |
| `lead_days` | Average lead days | `avg(f.lead_days)` |  |
| `on_time_percent` | On time % | `100.0 * count(distinct f.doc_id) filter (where f.on_time) / nullif(count(distinct f.doc_id) filter (where f.on_time is not null), 0)` |  |
| `problem_percent` | Lines with a problem % | `100.0 * count(*) filter (where f.problem) / nullif(count(*), 0)` |  |
| `rejected_qty` | Rejected | `sum(f.qty) filter (where f.rejected)` |  |
| `rejected_percent` | Rejected % | `100.0 * coalesce(sum(f.kg) filter (where f.rejected), 0) / nullif(sum(f.kg), 0)` |  |
| `last_day` | Last received | `max(f.day)` |  |

### Purchase orders and requests (`supply`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `orders` | Orders | `count(distinct f.doc_id)` |  |
| `ordered` | Ordered | `sum(f.ordered)` |  |
| `received` | Received | `sum(f.received)` |  |
| `pending` | Pending | `sum(f.pending)` |  |
| `pending_kg` | Pending kg | `sum(f.pending_kg)` |  |
| `ordered_kg` | Ordered kg | `sum(f.ordered_kg)` |  |
| `amount` | Value | `sum(f.amount)` | cost |
| `pending_value` | Pending value | `sum(f.amount * f.pending / nullif(f.ordered, 0))` | cost |
| `fulfilled` | Received % | `100 * sum(f.received) / nullif(sum(f.ordered), 0)` |  |
| `lead_days` | Average lead days | `avg(f.lead_days)` |  |
| `hours_to_approve` | Hours to approve | `avg(f.hours_to_approve)` |  |

### Supplier account (`payables`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `billed` | Billed | `sum(f.billed)` |  |
| `paid` | Paid | `sum(f.paid)` |  |
| `credited` | Credited | `sum(f.credited)` |  |
| `owed` | Balance | `sum(f.owed)` |  |
| `due` | Due | `sum(f.due)` |  |
| `taxable` | Taxable | `sum(f.taxable)` |  |
| `input_tax` | Input GST | `sum(f.input_tax)` |  |
| `b30` | Up to 30 days | `sum(f.due) filter (where f.age <= 30)` |  |
| `b60` | 31 to 60 days | `sum(f.due) filter (where f.age between 31 and 60)` |  |
| `b90` | 61 to 90 days | `sum(f.due) filter (where f.age between 61 and 90)` |  |
| `b91` | Over 90 days | `sum(f.due) filter (where f.age > 90)` |  |

### Accounting entries (`ledger`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `dr` | Debit | `sum(f.dr)` |  |
| `cr` | Credit | `sum(f.cr)` |  |
| `net` | Balance | `sum(f.net)` |  |
| `income` | Income | `sum(f.income)` |  |
| `expense` | Expense | `sum(f.expense)` |  |
| `profit` | Profit | `sum(f.income - f.expense)` |  |

### Vouchers (`vouchers`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `vouchers` | Vouchers | `count(*)` |  |
| `amount` | Amount | `sum(f.amount)` |  |
| `gst` | GST | `sum(f.gst)` |  |
| `before_tax` | Before GST | `sum(f.amount - f.gst)` |  |

### Bank and GST statements (`statement`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `lines` | Lines | `count(*)` |  |
| `money_in` | Deposits | `sum(f.money_in)` |  |
| `money_out` | Withdrawals | `sum(f.money_out)` |  |
| `taxable` | Taxable | `sum(f.taxable)` |  |
| `tax` | GST in the portal | `sum(f.tax)` |  |
| `book_tax` | GST in the books | `sum(f.book_tax)` |  |
| `tax_difference` | Difference | `sum(f.tax_difference)` |  |
| `open_lines` | Not matched | `count(*) filter (where f.state = 'open')` |  |

### Day closings (`days`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `days` | Days | `count(*)` |  |
| `opening_kg` | Opening kg | `sum(f.opening_kg)` |  |
| `received_kg` | Received kg | `sum(f.received_kg)` |  |
| `sold_kg` | Sold kg | `sum(f.sold_kg)` |  |
| `closing_kg` | Closing kg | `sum(f.closing_kg)` |  |
| `sales` | Sales | `sum(f.sales)` |  |
| `bills` | Bills | `sum(f.bills)` |  |
| `cash_expected` | Cash due | `sum(f.cash_expected)` |  |
| `cash_counted` | Cash counted | `sum(f.cash_counted)` |  |
| `difference` | Difference | `sum(f.difference)` |  |
| `short` | Short | `-sum(f.difference) filter (where f.difference < 0)` |  |
| `excess` | Excess | `sum(f.difference) filter (where f.difference > 0)` |  |
| `upi` | UPI | `sum(f.upi)` |  |
| `bank` | Bank and cheque | `sum(f.bank)` |  |

### Sales orders (`orders`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `orders` | Orders | `count(distinct f.doc_id)` |  |
| `ordered` | Ordered | `sum(f.ordered)` |  |
| `reserved` | Reserved | `sum(f.reserved)` |  |
| `picked` | Picked | `sum(f.picked)` |  |
| `invoiced` | Invoiced | `sum(f.invoiced)` |  |
| `dispatched` | Dispatched | `sum(f.dispatched)` |  |
| `pending` | Pending | `sum(f.pending)` |  |
| `back_order` | Back order | `sum(f.back_order)` |  |
| `pending_kg` | Pending kg | `sum(f.pending_kg)` |  |
| `pending_value` | Pending value | `sum(f.pending_value)` | finance_view |
| `fulfilled` | Fulfilled % | `100 * sum(f.invoiced) / nullif(sum(f.ordered), 0)` |  |

### All documents (`docs`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `documents` | Documents | `count(*)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `taxable` | Taxable | `sum(f.taxable)` | finance_view |
| `total` | Total | `sum(f.total)` | finance_view |
| `converted_count` | Converted | `count(*) filter (where f.converted)` |  |
| `conversion` | Conversion % | `100.0 * count(*) filter (where f.converted and f.status not in ('draft', 'approval', 'cancelled')) / nullif(count(*) filter (where f.status not in ('draft', 'approval', 'cancelled')), 0)` |  |
| `hours_to_approve` | Hours to approve | `avg(f.hours_to_approve)` |  |

### Approvals (`approvals`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `approvals` | Approvals | `count(*)` |  |
| `waiting` | Waiting | `count(*) filter (where f.status = 'pending')` |  |
| `amount` | Amount | `sum(f.amount)` | finance_view |
| `hours` | Average hours | `avg(f.hours)` |  |

### Alerts and exceptions (`alerts`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `alerts` | Exceptions | `count(*)` |  |
| `open` | Open | `count(*) filter (where f.status <> 'resolved')` |  |
| `critical` | Critical and high | `count(*) filter (where f.severity in ('critical', 'high') and f.status <> 'resolved')` |  |
| `hours_open` | Average hours open | `avg(f.hours_open)` |  |

### Audit trail (`audit`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `entries` | Entries | `count(*)` |  |
| `people` | People | `count(distinct f.actor_name)` |  |
| `failed` | Refused | `count(*) filter (where f.status = 'failed')` |  |

### Customers (`customers`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `customers` | Customers | `count(*)` |  |
| `bills` | Bills | `sum(f.bills)` |  |
| `sales` | Sales | `sum(f.sales)` |  |
| `sales_year` | Sales in a year | `sum(f.sales_year)` |  |
| `due` | Due | `sum(f.due)` |  |
| `overdue` | Overdue | `sum(f.overdue)` |  |
| `on_account` | On account | `sum(f.on_account)` |  |
| `credit_limit` | Credit limit | `sum(f.credit_limit)` |  |
| `credit_used` | Limit used % | `100 * sum(f.due) filter (where f.credit_limit > 0) / nullif(sum(f.credit_limit), 0)` |  |
| `days_delayed` | Average days late | `avg(f.days_delayed)` |  |
| `returns` | Returns | `sum(f.returns)` |  |
| `gp` | Gross profit | `sum(f.gp)` | cost |
| `complaints` | Complaints | `sum(f.complaints)` |  |

### Suppliers (`suppliers`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `suppliers` | Suppliers | `count(*)` |  |
| `due` | Due | `sum(f.due)` | finance_view |

### Products (`products`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `products` | Products | `count(*)` |  |
| `on_hand` | On hand | `sum(f.on_hand)` |  |
| `free` | Free | `sum(f.free)` |  |
| `sold_30` | Sold in 30 days | `sum(f.sold_30)` |  |
| `sold_90` | Sold in 90 days | `sum(f.sold_90)` |  |
| `sold_365` | Sold in a year | `sum(f.sold_365)` |  |
| `shortage` | Below the level | `sum(greatest(coalesce(f.reorder_level, f.min_stock, 0) - f.free, 0))` |  |
| `excess_qty` | Above need | `sum(greatest(f.on_hand - coalesce(f.max_stock, f.sold_90 / greatest(least(f.days_known, 90), 1) * private.trade_threshold(f.unit_id, 'excess_days')), 0)) filter (where f.days_known >= 30)` |  |
| `stock_value` | Value | `sum(f.stock_value)` | cost |
| `excess_value` | Value above need | `sum(greatest(f.on_hand - coalesce(f.max_stock, f.sold_90 / greatest(least(f.days_known, 90), 1) * private.trade_threshold(f.unit_id, 'excess_days')), 0) * f.cost_rate) filter (where f.days_known >= 30)` | cost |
| `cost_rate` | Cost rate | `avg(f.cost_rate)` | cost |

### Demand not met (`demand`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `requests` | Requests | `count(*)` |  |
| `customers` | Customers | `count(distinct f.customer)` |  |
| `qty` | Quantity | `sum(f.qty)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `est_value` | Expected value | `sum(f.est_value)` |  |

### Complaints (`complaints`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `complaints` | Complaints | `count(*)` |  |
| `open` | Open | `count(*) filter (where f.status in ('open', 'investigating'))` |  |
| `days_open` | Average days open | `avg(f.days_open)` |  |

### Price rules (`prices`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `rules` | Rules | `count(*)` |  |

### Statutory records (`records`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `records` | Records | `count(*)` |  |

### Aluminium price (`metal`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `rate_per_kg` | Aluminium per kg | `avg(f.rate_per_kg)` |  |
| `lowest` | Lowest | `min(f.rate_per_kg)` |  |
| `highest` | Highest | `max(f.rate_per_kg)` |  |

### Quotation follow-ups (`followups`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `followups` | Follow-ups | `count(*)` |  |
| `total` | Quotation value | `sum(f.total)` |  |

### People (`staff`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `people` | Roles | `count(*)` |  |

### Issued papers (`papers`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `papers` | Papers | `count(*)` |  |

### Transporters (`transporters`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `transporters` | Transporters | `count(*)` |  |

### Pieces now (`pieces`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `pieces` | Pieces | `sum(f.pieces)` |  |
| `kg` | Weight kg | `sum(f.kg)` |  |
| `kg_piece` | kg a piece | `sum(f.kg) / nullif(sum(f.pieces), 0)` |  |
| `bundles` | Bundles | `count(distinct f.lot_id)` |  |

### Quotation revisions (`revisions`)

| Measure | Label | Formula | Right |
|---|---|---|---|
| `documents` | Documents | `count(*)` |  |
| `total` | Total | `sum(f.total)` |  |
| `previous_total` | Total before | `sum(f.previous_total)` |  |
| `difference` | Difference | `sum(f.difference)` |  |
