# Permissions, procedures and alerts

Taken from the replayed database, not written by hand. Every right is checked inside `trade_command` and `trade_read`; the screens only follow it. Test `OU-C16` tries 19 kinds of work and reading as each of the 16 roles, 304 checks.

## Permission matrix

The dealer's owner (`dealer_admin`) and Omalco's owner and admins hold every right in that dealer. Any role can be limited to one site. A person can hold several roles. All rights end at the dealer: see [ARCHITECTURE.md](ARCHITECTURE.md).

Only Omalco's owner and admins add, close, reopen and delete dealers, create dealer-owner logins and link a dealer to Omalco's books. A dealer's owner creates staff logins of the own dealer.

| Right | DIR | ADM | INV | WHM | SUP | KEEP | SM | SE | CTR | PM | PE | FM | ACC | DSP | QI | AUD |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Receive |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  | ● |  |
| Receipt approve | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| Move |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |
| Transfer |  | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| Transfer approve | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| Adjust |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |
| Adjust approve | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Count |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |
| Count approve | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |  |
| Issue |  | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |  |
| Cut |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  |
| Pick |  | ● | ● | ● | ● | ● | ● |  | ● |  |  |  |  | ● |  |  |
| Dispatch |  | ● | ● | ● | ● |  |  |  |  |  |  |  |  | ● |  |  |
| Return |  | ● | ● | ● | ● |  | ● |  | ● |  |  |  |  |  |  |  |
| Return inspect | ● | ● | ● | ● |  |  |  |  |  |  |  |  |  |  | ● |  |
| Damage |  | ● | ● | ● | ● | ● |  |  |  |  |  |  |  |  | ● |  |
| Labels |  | ● | ● | ● | ● | ● |  |  | ● |  |  |  |  |  |  |  |
| Replenish |  | ● | ● | ● | ● |  |  |  |  | ● | ● |  |  |  |  |  |
| Reverse | ● | ● | ● | ● |  |  | ● |  |  |  |  | ● |  |  |  |  |
| Sell |  | ● |  | ● |  |  | ● | ● | ● |  |  |  |  |  |  |  |
| Quote |  | ● |  | ● |  |  | ● | ● | ● |  |  |  |  |  |  |  |
| Order |  | ● |  | ● |  |  | ● | ● | ● |  |  |  |  |  |  |  |
| Customer |  | ● |  | ● |  |  | ● | ● | ● |  |  |  |  |  |  |  |
| Price |  | ● |  |  |  |  | ● |  |  |  |  |  |  |  |  |  |
| Price approve | ● | ● |  |  |  |  | ● |  |  |  |  |  |  |  |  |  |
| Credit approve | ● | ● |  |  |  |  |  |  |  |  |  | ● |  |  |  |  |
| Payment |  | ● |  | ● |  |  | ● | ● | ● |  |  | ● | ● |  |  |  |
| Refund |  | ● |  |  |  |  |  |  |  |  |  | ● |  |  |  |  |
| Procure |  | ● |  |  |  |  |  |  |  | ● | ● |  |  |  |  |  |
| Procure approve | ● | ● |  |  |  |  |  |  |  | ● |  |  |  |  |  |  |
| Supplier |  | ● |  |  |  |  |  |  |  | ● | ● |  |  |  |  |  |
| Cost | ● | ● |  |  |  |  | ● |  |  | ● |  | ● |  |  |  | ● |
| Finance |  | ● |  |  |  |  |  |  |  |  |  | ● | ● |  |  |  |
| Finance view | ● | ● |  |  |  |  | ● |  |  |  |  | ● | ● |  |  | ● |
| Close day |  | ● | ● | ● | ● |  | ● |  |  |  |  |  |  |  |  |  |
| Reopen day | ● | ● |  |  |  |  |  |  |  |  |  | ● |  |  |  |  |
| Master |  | ● | ● |  |  |  |  |  |  |  |  |  |  |  |  |  |
| Ai |  | ● |  |  |  |  | ● | ● |  |  |  |  |  |  |  |  |
| Export | ● | ● | ● |  |  |  | ● |  |  | ● |  | ● |  |  |  | ● |
| Audit | ● | ● |  |  |  |  |  |  |  |  |  | ● |  |  |  | ● |

DIR Director · ADM Business unit administrator · INV Inventory manager · WHM Warehouse manager · SUP Store supervisor · KEEP Storekeeper · SM Sales manager · SE Sales executive · CTR Counter sales executive · PM Procurement manager · PE Procurement executive · FM Finance manager · ACC Accounts executive · DSP Dispatch executive · QI Quality inspector · AUD Auditor

Every role can view stock and documents. Cost, margin and purchase rates need the cost right; they are left out of the data, not just hidden.

## Separation of duties, enforced in the database

- Nobody decides an approval they asked for. This includes owners.
- Whoever verified the material cannot approve its receipt.
- Whoever dispatched a transfer cannot receive it, and whoever recorded a shortage cannot resolve it.
- Whoever counted, recounted or proposed a correction cannot approve the count. A blind count that differs needs a second counter.
- Whoever received a return cannot inspect it.
- Whoever loaded a data import cannot approve it.

**Ai** is asking the AI to read an enquiry, seeing AI sales and stopping it. Approving a message of the AI is a right of its own, held by the sales manager and the dealer's owner.

## What needs approval

| Event | Approved by |
|---|---|
| Single piece without a piece price, missing or conflicting price, rate below the minimum, discount above the role's limit | Sales Manager, Director |
| Credit above the limit or with overdue bills | Finance Manager, Director |
| Receipt with a discrepancy, manual receipt, opening stock | Inventory or Warehouse Manager, Store Supervisor, Director |
| Transfer | Inventory or Warehouse Manager, Director |
| Stock correction | Inventory Manager, Director |
| Count difference | Inventory or Warehouse Manager, Director |
| Requisition, purchase order, Omalco request | Procurement Manager, Director |
| Supplier return | Inventory or Warehouse Manager, Quality Inspector, Director |
| Cancelling an invoice | Director, Inventory, Warehouse, Sales or Finance Manager |
| A debit note that raises a customer's bill | Director, Inventory, Warehouse, Sales or Finance Manager |
| Moving a reservation to another order | Sales Manager, Director |
| A message or paper written by the AI, unless the dealer lets it leave by itself | Sales Manager, the dealer's owner |
| Reopening a closed day | Finance Manager, Director |

## Procedure to workflow map

26 procedures. "Stops the work" means the database refuses the step until the checklist is ticked. An administrator can change a checklist or switch a gate, with a reason; every change makes a new revision.

| Procedure | Step it controls | Stops the work | Checklist | Usually done by |
|---|---|:-:|---|---|
| Bundle merging | Join bundles | Yes | Same section, length and finish confirmed; Old labels removed | Storekeeper |
| Bundle splitting | Split a bundle | Yes | Original bundle scanned; Removed pieces counted twice | Storekeeper |
| Counter sale | Post a counter bill | Yes | Section, length and pieces checked with the customer; Weight taken where the rate is per kg | Counter Sales Executive |
| Credit authorisation | Approve credit | Yes | Overdue bills reviewed; Payment date agreed | Finance Manager |
| Customer return | Receive a return | Yes | Matched with the original invoice; Condition seen on arrival | Counter Sales Executive |
| Cutting | Post a cut | Yes | First cut measured; Guard and eye protection used; Remnant measured and labelled | Storekeeper |
| Damaged stock | Mark damage | Yes | Damaged pieces separated and marked | Storekeeper |
| End-of-day closing | Close the day | Yes | Cash counted; UPI and bank receipts matched; Open items reviewed; Store locked | Store Supervisor |
| Goods receipt approval | Approve a receipt | Yes | Discrepancies reviewed; Accept, quarantine or reject decided for every line | Store Supervisor |
| Handover and dispatch | Hand over a bill's material | Yes | Material counted against the bill; Receiver identified | Dispatch Executive |
| Inventory adjustment | Ask for a correction | Yes | Bundle recounted; Cause investigated | Store Supervisor |
| Invoice posting | Bill an order | Yes | Picked material matches the bill; GST details checked | Sales Executive |
| Material picking | Pick a reserved bundle | Yes | Bundle code matches the pick list; Pieces counted | Storekeeper |
| Material receiving | Submit a goods receipt | Yes | Papers match the material; Every bundle counted; Length and finish checked; Physical condition checked | Storekeeper |
| Physical verification | Verify a receipt line | Guidance | Section number read from the bundle; Length measured; Scale reading taken | Storekeeper |
| Pricing approval | Approve a price or discount | Yes | Cost and minimum price considered | Sales Manager |
| Procurement | Raise a purchase order | Yes | Rates compared with the last purchase; Stock and open orders checked | Procurement Executive |
| Proforma invoice | Save a proforma | Guidance | Customer GST details checked; Validity and terms checked | Sales Executive |
| Put-away | Move a bundle to a rack | Guidance | Bundle is physically in the rack | Storekeeper |
| QR label printing | Record a label reprint | Guidance | Old label removed when replaced; Label fixed to the right bundle | Storekeeper |
| Quotation | Save a quotation | Guidance | Requirement read back to the customer | Sales Executive |
| Scrap handling | Classify scrap | Yes | Scrap weighed; Confirmed that no usable length remains | Store Supervisor |
| Stock reconciliation | Submit a count | Yes | Every bundle scanned; Floor and corners checked for loose material | Storekeeper |
| Stock reservation | Reserve more stock for an order | Guidance | Customer has confirmed the order | Sales Executive |
| Stock transfer | Dispatch a transfer | Yes | Every bundle scanned while loading; Challan handed to the driver | Store Supervisor |
| Supplier return | Ask to return material | Yes | Reason agreed with the supplier; Pieces and weight recorded | Store Supervisor |

## Alert matrix

The brief's 24 triggers, one for scheduled counts, one for Omalco's dispatches, eight for the floor and four for customers' messages. Alerts reach people through the existing notification centre, close themselves when the cause is gone, and escalate only after management sets the hours for each one. No hours are set by default.

| Alert | Told first | Priority | Escalates to |
|---|---|---|---|
| Credit limit exceeded | Finance manager | High | Director |
| Customer requirement received | Sales executive, Sales manager | Normal | Sales manager |
| Damaged stock | Warehouse manager | Normal | Inventory manager |
| Dead stock | Director, Inventory manager | Normal | Nobody |
| Discount above authority | Sales manager | High | Director |
| End-of-day closing pending | Store supervisor, Warehouse manager | High | Inventory manager |
| Enquiry needs clarification | Sales executive, Sales manager | Normal | Sales manager |
| Incoming material to verify | Store supervisor, Storekeeper | Normal | Warehouse manager |
| Omalco to supply | Procurement manager, Inventory manager | Normal | Director |
| Offline sale needs a decision | Sales manager, Store supervisor, Warehouse manager | High | Director |
| Omalco dispatch on its way | The dealer's owner, Warehouse manager, Store supervisor, Storekeeper | High | Inventory manager |
| Order past its delivery date | Sales executive, Warehouse manager | High | Sales manager |
| Order to pick | Warehouse manager, Store supervisor, Storekeeper | Normal | Warehouse manager |
| Payment overdue | Finance manager, Accounts executive | Normal | Director |
| Price needed from the Sales Manager | Sales manager | High | Director |
| Proforma accepted | Sales executive, Finance manager, Accounts executive | High | Sales manager |
| Quotation follow-up due | Sales executive | Normal | Sales manager |
| Ready for dispatch | Dispatch executive | Normal | Warehouse manager |
| Reservation about to expire | Sales executive | Normal | Sales manager |
| Return awaiting inspection | Store supervisor, Warehouse manager, Quality inspector | Normal | Inventory manager |
| Scheduled count to do | Storekeeper, Store supervisor | Normal | Warehouse manager |
| WhatsApp message not delivered | Sales executive, Sales manager | Normal | Sales manager |
| Slow-moving stock | Director, Inventory manager | Low | Nobody |
| Stock below reorder level | Procurement manager | Normal | Inventory manager |
| Stock discrepancy | Inventory manager, Warehouse manager | High | Director |
| Stock ran out | Sales manager, Procurement manager | High | Director |
| Transfer on its way | Warehouse manager, Store supervisor, Storekeeper | Normal | Inventory manager |
| Unauthorised transaction attempted | Business unit administrator | High | Director |
| Bundle not on its rack (from an audit) | Warehouse manager, Store supervisor | High | Inventory manager |
| Problem reported from the floor | Warehouse manager, Store supervisor | High | Inventory manager |
| Nightly stock check found differences | The dealer's owner | Critical | Nobody |
| Something is worth a look | The dealer's owner | Normal | Nobody |
| Transfer late | Warehouse manager, Store supervisor | High | Inventory manager |
| Omalco dispatch not received | Warehouse manager, Store supervisor | High | Inventory manager |
| Bundles without a rack | Warehouse manager, Store supervisor | Normal | Nobody |
| Dispute open for long | Procurement manager, Inventory manager | Normal | Director |
| A customer wrote | Sales executive, Sales manager | Normal | Sales manager |
| Not certain whether a message arrived | Sales executive, Sales manager | High | Sales manager |
| A customer needs a person | Sales executive, Sales manager | High | Sales manager |
| A message of the AI waits for approval | Sales manager | Normal | Sales manager |


## Rights in customer messages and AI sales

| Step | Who |
|---|---|
| Record or close a dealer's WhatsApp number and email address | Omalco's owner and admins |
| Read and answer conversations, take over, give back, link the customer | Those who may quote, for their sites |
| See AI sales; stop the AI at once | Sales manager, Sales executive, the dealer's owner |
| Approve, change or refuse a message of the AI | Sales manager, the dealer's owner |
| Change how the AI works; start it again after a stop | The dealer's owner |

Rules the database holds, whoever asks: nothing is written to a contact after STOP; no free text on WhatsApp later than 24 hours after the customer's last message; no paper that is not approved or has expired; no order without the customer's own words on record; no price, approval or checklist from the AI. A stored paper shows its reader only the money that the record itself would show.

## Rights on the floor

| Step | Who |
|---|---|
| Audit a rack | Inventory manager, Warehouse manager, Store supervisor, Storekeeper, Counter sales, the dealer's owner |
| Put bundles on racks, move them on the map, put them back | Those who may move stock at that site |
| Set a minimum for one length | Those who may ask for replenishment at that site |
| Approve several corrections together | Whoever may approve each of them; never the person who asked |
| Record the rest of an open count as seen and right | Those who may count at that site. Refused in a blind count and in a recount; a bundle already counted keeps what was written down |
| Report a problem | Anybody at the site |
| Close a problem report | Warehouse manager, Store supervisor, the person it was given to, the dealer's owner |
| Switch "scan every bundle that leaves" on or off | The dealer's owner |
| See and close what is worth a look; see the nightly stock check | The dealer's owner and Omalco |
| Change the expected arrival of a transfer | Those who may send stock from the site it left |
| Add or remove other names of a product | Inventory manager, the dealer's owner |
| Tell a customer that the order is ready | Those who may take orders, pick or sell at that site |
| Turn alerts on or off for a phone | Each person, for their own devices |
| Open the combined reports | Anybody at the dealer, for their own sites. The management dashboard and pack need the right to see finance; the weekly report is for the dealer's owner and Omalco |
| Download a combined report as PDF | Those who may export reports |
