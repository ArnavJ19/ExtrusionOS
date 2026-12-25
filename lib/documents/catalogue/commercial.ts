export const stores = `
# STR-01 | Material purchase requisition | सामग्री खरीद माँग | approve | requisition | area=procurement
[Need]
Item* =requisition.item_label | Quantity*: num =requisition.quantity | Unit =requisition.unit | Needed by =requisition.need_by | Status =requisition.status | Raised by =@requisition.created_by
[Check]
Stock checked*: yn | Used for* | Remarks: note
> Requested by; Store; Approved by
# STR-02 | Goods receipt note | माल प्राप्ति नोट | move | grn | area=procurement trig=grn_created
[@grn]
{Material} list=lines cols=line_number,description,unit,ordered_quantity,received_quantity,accepted_quantity,rejected_quantity,held_quantity
Location
[Receipt]
Vehicle | Supplier challan* | Packages: int
> Store; Quality
# STR-03 | Material receiving checklist | सामग्री प्राप्ति जाँच सूची | inspect | grn | area=procurement
[@grn]
{#Receiving}
Purchase order available; Challan matches the order; Quantity checked; Packing undamaged; Item labels correct; Certificate received; Placed in the right location; Shelf life checked
> Store; Quality
# STR-04 | Material inspection clearance | सामग्री जाँच मंज़ूरी | approve | grn | area=procurement
[@grn]
{Material} list=lines cols=line_number,description,accepted_quantity,rejected_quantity,held_quantity,note
[Clearance]
Cleared for use*: pick(All/Part/None) | Inspection report* | Remarks: note
> Quality; Store
# STR-05 | Material issue slip | सामग्री निर्गम पर्ची | move | item | area=warehouse_movement size=A5
[@item]
[Issue]
Department* | Used for* | Quantity*: num | Issued at*: datetime
> Store; Received by
# STR-06 | Material return slip | सामग्री वापसी पर्ची | move | item | area=warehouse_movement size=A5
[@item]
[Return]
Department* | Issue slip | Quantity*: num | Condition*: pick(Good/Damaged/Used) | Reason*: note
> Returned by; Store
# STR-07 | Interdepartmental material transfer note | विभागीय सामग्री ट्रांसफर नोट | move | transfer | area=warehouse_movement
[Transfer]
Transfer* =transfer.transfer_number | To =location.location_name | Destination =transfer.destination | Status =transfer.status | Requested by =@transfer.requested_by | Issued by =@transfer.issued_by | Issued at =transfer.issued_at | Gate reference =transfer.gate_ref
{Material} list=lines cols=bundle_label,profile_code,pieces,weight_kg,source_location,state
Received: yn
> Issued by; Received by
# STR-08 | Stock bin card | स्टॉक बिन कार्ड | card | item | area=warehouse_movement
[@item]
{Movements} list=movements cols=movement_date,movement_type,quantity,unit,notes,created_by_name blank=12
> Store
# STR-09 | Inventory adjustment authorization | स्टॉक समायोजन अनुमति | approve | adjustment | area=warehouse_movement
[Adjustment]
Item* =item.item_name | Code =item.item_code | Direction* =adjustment.direction | Quantity*: num =adjustment.quantity | Unit =item.unit | Reason* =adjustment.reason | Requested by =@adjustment.requested_by | Status =adjustment.status | Decided by =@adjustment.decided_by | Decision reason =adjustment.decision_reason
[Check]
Recounted by* | Recount quantity*: num
> Store; Accounts; Approved by
# STR-10 | Physical stock verification sheet | भौतिक स्टॉक सत्यापन शीट | inspect | count | area=warehouse_movement
[Count]
Location* =count.location | Cut-off =count.cutoff_at | Status =count.status | Opened by =@count.opened_by
{Lines} list=lines cols=bundle_number,profile_code blank=14
Counted pieces*: int | Counted weight: num kg | Remarks
> Counted by; Witness; Store
# STR-11 | Stock discrepancy report | स्टॉक अंतर रिपोर्ट | sop | period | area=warehouse_movement
[@period]
{Differences} data=count_differences cols=*
[Explanation]
Cause: note | Action: note
> Store; Accounts
# STR-12 | Minimum stock monitoring sheet | न्यूनतम स्टॉक शीट | register | none | area=warehouse_movement
{At or below reorder level} data=stock:low cols=label,item_name,item_category,unit,current_stock,reorder_level,location
> Store
# STR-13 | Slow-moving inventory register | धीमा स्टॉक रजिस्टर | register | none | area=warehouse_movement
{Not issued for over 90 days} data=stock:slow cols=label,item_name,unit,current_stock,location,last_moved_on,idle_days
> Store
# STR-14 | Dead stock disposal authorization | मृत स्टॉक निपटान अनुमति | approve | item | area=warehouse_movement
[@item]
[Disposal]
Last used: date | Quantity to dispose*: num | Method*: pick(Sell/Scrap/Return to supplier/Use elsewhere) | Expected value: money INR | Reason*: note
> Store; Accounts; Approved by
# STR-15 | Scrap return slip | स्क्रैप वापसी पर्ची | move | job | area=scrap_remelting size=A5
[@job]
{Scrap} list=scrap cols=category,alloy,weight_kg blank=5
Bin
[Return]
Weighed at store*: num kg | Received at*: datetime
> Production; Store
# STR-16 | Scrap disposal authorization | स्क्रैप निपटान अनुमति | approve | scrap_sale | area=scrap_remelting
[Sale]
Sale* =scrap_sale.sale_number | Grade =grade.name | Ordered: num kg =scrap_sale.ordered_kg | Net weight: num kg =scrap_sale.net_kg | Vehicle =scrap_sale.vehicle_registration | Weighbridge =scrap_sale.weighbridge_ref | Rate: money INR/kg =scrap_sale.rate_per_kg | Reason not best offer =scrap_sale.not_best_reason
> Store; Accounts; Approved by
# STR-17 | Tool issue & return register | टूल निर्गम व वापसी रजिस्टर | register | none | area=warehouse_movement
{Tools} blank=14
Tool* | Number | Issued to* | Issued at*: datetime | Condition out*: pick(Good/Worn) | Returned at: datetime | Condition in: pick(Good/Worn/Damaged/Lost)
> Tool store
# STR-18 | Daily material reconciliation sheet | दैनिक सामग्री मिलान शीट | mgmt | period | area=warehouse_movement
[@period]
{Movements} data=movements:item cols=label,item_name,unit,quantity_in,quantity_out
{Finished goods} data=reconciliation:fg cols=*
> Store; Accounts
`;
export const purchase = `
# PUR-01 | Purchase requisition approval form | खरीद माँग स्वीकृति | approve | requisition | area=procurement
[Need]
Item* =requisition.item_label | Quantity: num =requisition.quantity | Unit =requisition.unit | Needed by =requisition.need_by | Reference =requisition.reference
[Approval]
Budget available*: yn | Estimated value*: money INR | Suggested suppliers*: note | Remarks: note
> Requested by; Department head; Approved by
# PUR-02 | Supplier quotation comparison sheet | आपूर्तिकर्ता तुलना शीट | form | requisition | area=procurement size=A4L
[Need]
Item* =requisition.item_label | Quantity: num =requisition.quantity | Unit =requisition.unit
{Offers} blank=6
Supplier* | Quotation number* | Basic rate*: money INR | Freight: money INR | GST*: num % | Landed rate*: money INR | Delivery*: num days | Payment terms* | Technical match*: yn
[Recommendation]
Recommended supplier* | Reason*: note
> Purchase; Accounts; Approved by
# PUR-03 | Supplier selection approval | आपूर्तिकर्ता चयन स्वीकृति | approve | vendor | area=procurement
[@vendor]
[Selection]
Material or service* | Comparison sheet* | Reason chosen*: note | Not the lowest offer*: yn | Reason if not lowest: note
> Purchase; Approved by
# PUR-04 | New supplier registration form | नया आपूर्तिकर्ता पंजीकरण | form | vendor | area=procurement
[@vendor]
[Registration]
GSTIN =vendor.gst_number | Registration type =vendor.gst_registration | PAN checked*: yn | Bank details verified by accounts*: yn | MSME number | Products supplied*: note | References: note
> Supplier; Purchase; Accounts
# PUR-05 | Supplier qualification checklist | आपूर्तिकर्ता योग्यता जाँच | inspect | vendor | area=procurement
[@vendor]
{#Qualification}
GST and PAN verified; Production capacity enough; Quality system in place; Test facilities available; Samples accepted; Past supply references checked; Payment terms agreed; Safety and labour compliance
[Result]
Qualified*: pick(Yes/Conditional/No) | Conditions: note
> Purchase; Quality
# PUR-06 | Purchase order amendment form | क्रय आदेश संशोधन | approve | po | area=procurement
[@po]
{Order lines} list=lines cols=line_number,description,unit,ordered_quantity,received_quantity,unit_rate
[Amendment]
What changes*: note | Reason*: note | Supplier agreed*: yn | Effect on value*: money INR
> Purchase; Accounts; Approved by
# PUR-07 | Emergency purchase authorization | आपात खरीद अनुमति | approve | none | area=procurement
[Emergency]
Material* | Quantity* | Why it cannot wait*: note | Production at risk*: note | Supplier* | Rate*: money INR | Paid by*: pick(Credit/Cash/Online) | Regular order to follow*: yn
> Requested by; Department head; Approved by
# PUR-08 | Supplier material rejection notice | आपूर्तिकर्ता अस्वीकृति सूचना | form | claim | area=procurement
[Claim]
Claim* =claim.claim_number | Supplier* =vendor.vendor_name | Purchase order =po.po_number | Kind =claim.claim_type | Quantity: num =claim.claimed_quantity | Remedy asked =claim.requested_remedy | Reply due =claim.response_due | Status =claim.status
[Notice]
Defect found*: note | Evidence attached*: yn | Material kept at*
> Quality; Purchase
# PUR-09 | Supplier performance evaluation | आपूर्तिकर्ता प्रदर्शन | mgmt | period | area=procurement
[@period]
{Suppliers} data=suppliers cols=*
> Purchase; Factory manager
# PUR-10 | Purchase order follow-up register | क्रय आदेश अनुवर्ती रजिस्टर | register | period | area=procurement size=A4L
[@period]
{Pending orders} data=purchase_orders:pending cols=label,order_date,supplier,description,unit,ordered_quantity,received_quantity,pending_quantity,promised_on,days_late
> Purchase
# PUR-11 | Job-work outward challan | जॉब वर्क चालान | move | finishing | area=finishing
[@finishing]
[Challan]
Challan number* | HSN code* | Vehicle* | Expected return*: date | Value for GST: money INR | Pieces =finishing.issued_pieces | Weight*: num kg =finishing.input_weight_kg
> Dispatch; Vendor
# PUR-12 | Job-work material reconciliation | जॉब वर्क सामग्री मिलान | mgmt | period | area=finishing
[@period]
{By vendor} data=secondary:vendor cols=label,jobs,input_kg,output_kg,reject_kg,unexplained_kg
{By job} data=secondary:job cols=label,vendor,input_kg,output_kg,reject_kg,unexplained_kg,sent_on,received_on
> Purchase; Accounts
# PUR-13 | Vendor development report | आपूर्तिकर्ता विकास रिपोर्ट | mgmt | vendor | area=procurement
[@vendor]
{Orders} list=orders cols=po_number,order_date,status,received_quantity,rejected_quantity
[Development]
Weak points*: note | Support given: note | Actions agreed*: note | Review on*: date
> Purchase; Quality
# PUR-14 | Supplier audit checklist | आपूर्तिकर्ता ऑडिट सूची | inspect | vendor | area=procurement
[@vendor]
{#Audit}
Incoming material control; Process control records; Inspection and test records; Calibration in date; Traceability of lots; Storage and packing; Handling of rejected material; Corrective action system; Safety practices
[Result]
Audit date*: date | Score: num % | Result*: pick(Pass/Conditional/Fail) | Findings*: note
> Auditor; Supplier
# PUR-15 | Purchase cost variation report | खरीद लागत अंतर रिपोर्ट | mgmt | period | area=procurement conf roles=accounts
[@period]
{Order rates} data=purchase_orders:all cols=label,order_date,supplier,description,unit,ordered_quantity,rate,previous_rate,change_percent
> Purchase; Accounts
`;
export const sales = `
# SAL-01 | New customer registration form | नया ग्राहक पंजीकरण | form | customer | area=sales_enquiry
[@customer]
[Details]
GSTIN =customer.gst_number | Billing address =customer.billing_address | Shipping address =customer.shipping_address | Contact person =customer.contact_person | Phone =customer.phone | Email =customer.email | Payment terms =customer.payment_terms | GST certificate seen*: yn | Business type | Expected monthly quantity: num kg
> Customer; Sales; Accounts
# SAL-02 | Customer requirement capture sheet | ग्राहक आवश्यकता पत्र | form | lead | area=sales_enquiry
[@lead]
[Requirement]
Application*: note | Alloy and temper* | Finish*: pick(Mill/Anodised/Powder coated/Wood finish) | Colour or micron | Lengths* | Quantity*: num kg | Drawing or sample received*: yn | Packing need: note | Needed by*: date | Target price: money INR/kg
> Sales
# SAL-03 | RFQ registration form | आरएफक्यू पंजीकरण | form | lead | area=sales_enquiry
[@lead]
[RFQ]
RFQ number* | Received on*: date | Reply due*: date | Received by*: pick(Email/WhatsApp/Visit/Phone/Portal) | Profiles requested*: int | Papers attached*: note
> Sales
# SAL-04 | Technical feasibility request | तकनीकी व्यवहार्यता अनुरोध | approve | lead | area=sales_enquiry
[@lead]
{#Feasibility}
Section fits the press circle; Wall thickness can be extruded; Alloy and temper available; Tolerance can be held; Finish can be done; Existing die can be used; Quantity suits the press
[Decision]
Feasible*: pick(Yes/With changes/No) | Changes needed: note | Suggested press
> Sales; Technical; Production manager
# SAL-05 | Profile drawing approval form | प्रोफाइल ड्राइंग स्वीकृति | approve | none | area=order_verification
[Drawing]
Customer* | Profile* | Drawing number* | Revision* | Alloy and temper* | Weight per metre*: num kg/m | Tolerance standard* | Visible surfaces marked*: yn | Customer approval reference*
> Sales; Technical; Customer
# SAL-06 | Internal costing worksheet | आंतरिक लागत पत्र | form | quote | area=quotation_costing conf roles=sales_manager,accounts
[@quote]
{Lines} list=lines cols=profile_code,total_weight_kg,billet_rate_per_kg,raw_material_cost,conversion_cost,finishing_cost,die_amortization_amount,packing_charge,transport_charge,margin_percent,margin_amount,line_total_before_gst
[Assumptions]
Recovery assumed*: num % | Metal rate date*: date | Remarks: note
> Costing; Sales manager
# SAL-07 | Quotation approval sheet | कोटेशन स्वीकृति पत्र | approve | quote | area=quotation_costing conf roles=sales_manager,accounts
[@quote]
[Value]
Before GST: money INR =quote.total_before_gst | Margin: money INR =quote.total_margin_amount | Grand total: money INR =quote.grand_total | Low margin approval needed =quote.low_margin_approval_required | Approved by =@quote.approved_by | Approval note =quote.approval_notes
> Prepared by; Sales manager; Approved by
# SAL-08 | Discount authorization form | छूट अनुमति प्रपत्र | approve | quote | area=pricing_discounts conf roles=sales_manager,accounts
[@quote]
[Discount]
Discount asked*: num % | Value*: money INR | Margin after discount*: num % | Reason*: note | Competitor offer: note | Valid until*: date
> Sales; Sales manager; Approved by
# SAL-09 | Customer meeting report | ग्राहक बैठक रिपोर्ट | form | customer | area=customer_negotiation
[@customer]
[Meeting]
Date*: date | Place | People met* : note | Points discussed*: note | Commitments made*: note | Next step*: note | Follow up on*: date
> Sales
# SAL-10 | Sample development requisition | नमूना विकास माँग | approve | lead | area=die_development
[@lead]
[Sample]
Profile* | Alloy and temper* | Quantity*: num kg | Finish* | Needed by*: date | Chargeable*: yn | Purpose*: note
> Sales; Production manager
# SAL-11 | Customer sample approval record | ग्राहक नमूना स्वीकृति | approve | customer | area=order_verification
[@customer]
[Sample]
Sample reference* | Profile* | Sent on*: date | Customer decision*: pick(Approved/Approved with remarks/Rejected) | Customer reference* | Remarks: note
> Sales; Quality; Customer
# SAL-12 | Die development authorization | डाई विकास अनुमति | approve | customer | area=die_development
[@customer]
[Die]
Profile* | Drawing revision* | Die charge*: money INR | Who pays*: pick(Customer/Omalco/Shared) | Advance received*: yn | Expected order*: num kg | Remarks: note
> Sales; Technical; Approved by
# SAL-13 | Customer purchase order review checklist | ग्राहक पीओ समीक्षा | inspect | order | area=order_verification
[@order]
{Lines} list=lines cols=profile_code,item_description,alloy,temper,quantity_pieces,length_per_piece_m,quantity_kg
{#Review}
Rates match the quotation; Quantity and lengths clear; Alloy, temper and finish clear; Delivery date possible; Drawing revision correct; Payment terms accepted; Test certificate need recorded; Packing requirement recorded; Penalty clauses reviewed
> Sales; Production; Accounts
# SAL-14 | Sales order handover to production | उत्पादन को ऑर्डर हैंडओवर | form | order | area=order_verification trig=order_confirmed
[@order]
{Lines} list=lines cols=profile_code,item_description,alloy,temper,quantity_pieces,length_per_piece_m,quantity_kg,finishing_type,packing_instruction,die_number
[Handover]
Special instructions: note | Customer inspection needed*: yn | Partial dispatch allowed*: yn
> Sales; Production planning
# SAL-15 | Order amendment request | ऑर्डर संशोधन अनुरोध | approve | order | area=order_verification
[@order]
[Change]
Asked by*: pick(Customer/Omalco) | Reference* | What changes*: note | Material already made*: num kg | Effect on date*: note | Effect on price: money INR
> Sales; Production; Approved by
# SAL-16 | Urgent order approval form | तत्काल ऑर्डर स्वीकृति | approve | order | area=order_verification
[@order]
[Urgency]
Reason*: note | Orders pushed back*: note | Extra cost: money INR | Overtime needed*: yn | New date*: date
> Sales; Production manager; Approved by
# SAL-17 | Delivery commitment approval | डिलीवरी वचन स्वीकृति | approve | order | area=order_verification
[@order]
[Commitment]
Date asked*: date | Date production can meet*: date | Die ready*: yn | Billets ready*: yn | Press capacity checked*: yn | Date committed*: date
> Sales; Production planning; Approved by
# SAL-18 | Credit approval request | क्रेडिट स्वीकृति अनुरोध | approve | customer | area=credit_management conf roles=sales_manager,accounts
[@customer]
[Position]
Outstanding: money INR =calc.outstanding | Overdue: money INR =calc.overdue | Present limit: money INR =calc.credit_limit | Credit days =calc.credit_days
[Request]
Credit asked*: money INR | Days asked*: int | Reason*: note | Security offered: note
> Sales; Accounts; Approved by
# SAL-19 | Customer complaint registration form | ग्राहक शिकायत पंजीकरण | form | complaint | area=customer_complaints trig=complaint_opened
[@complaint]
[Registered]
Description =complaint.description | Customer reference =complaint.customer_reference | Suspected quantity: num kg =complaint.suspected_kg | Sample received*: yn | Photographs received*: yn | Reply promised by*: date
> Sales; Quality
# SAL-20 | Lost order analysis sheet | खोए ऑर्डर का विश्लेषण | form | quote | area=sales_enquiry
[@quote]
[Analysis]
Lost to | Reason*: pick(Price/Delivery/Quality/Credit/Technical/Other) | Competitor price: money INR/kg | What we could change*: note
> Sales; Sales manager
# SAL-21 | Customer visit expense report | ग्राहक यात्रा खर्च रिपोर्ट | form | none | area=sales_enquiry
[Visit]
Employee* | Customer* | From*: date | To*: date | Purpose*: note
{Expenses} blank=8
Date*: date | Kind*: pick(Travel/Stay/Food/Local/Other) | Bill number | Amount*: money INR
> Employee; Sales manager; Accounts
# SAL-22 | Daily sales activity report | दैनिक बिक्री गतिविधि रिपोर्ट | mgmt | period | area=sales_enquiry
[@period]
{Activities} data=sales_activity cols=*
> Sales manager
# SAL-23 | Weekly sales pipeline report | साप्ताहिक पाइपलाइन रिपोर्ट | mgmt | none | area=sales_enquiry
{Open opportunities} data=pipeline cols=*
> Sales manager
# SAL-24 | Customer account handover sheet | ग्राहक खाता हैंडओवर | form | customer | area=sales_enquiry
[@customer]
{Open orders} list=open_orders cols=order_number,order_date,expected_dispatch_date,current_stage
[Handover]
From* | To* | Open commitments*: note | Payment follow-up*: note | Customer informed*: yn
> Handing over; Taking over; Sales manager
# SAL-25 | Customer order cancellation approval | ऑर्डर रद्द स्वीकृति | approve | order | area=order_verification
[@order]
[Position]
Produced: num kg =calc.produced_kg | Packed: num kg =calc.packed_kg | Dispatched: num kg =calc.dispatched_kg
[Cancellation]
Reason*: note | Customer reference* | Use of material made*: note | Die cost recovery: money INR | Charges to customer: money INR
> Sales; Production; Accounts; Approved by
`;
export const finance = `
# FIN-01 | Payment requisition form | भुगतान माँग प्रपत्र | approve | expense | area=finance
[@expense]
[Request]
Amount to pay*: money INR | Pay by*: date | Bill checked*: yn | Remarks: note
> Requested by; Accounts; Approved by
# FIN-02 | Payment approval voucher | भुगतान स्वीकृति वाउचर | approve | expense | area=finance
[@expense]
[Payment]
Amount approved*: money INR | Method*: pick(NEFT/RTGS/Cheque/UPI/Cash) | Reference
> Accounts; Approved by
# FIN-03 | Petty cash voucher | पेटी कैश वाउचर | form | none | area=finance size=A5
[Voucher]
Date*: date | Paid to* | Department* | Purpose*: note | Amount*: money INR | Bill attached*: yn
> Paid by; Received by; Approved by
# FIN-04 | Employee expense reimbursement form | कर्मचारी खर्च प्रतिपूर्ति | approve | employee | area=finance
[@employee]
{Expenses} blank=10
Date*: date | Purpose* | Bill number | Amount*: money INR
[Total]
Total claimed*: money INR | Advance adjusted: money INR
> Employee; Department head; Accounts
# FIN-05 | Advance payment request | अग्रिम भुगतान अनुरोध | approve | none | area=finance
[Request]
Payee* | Kind*: pick(Supplier/Employee) | Against* | Amount*: money INR | Reason*: note | Settle by*: date
> Requested by; Accounts; Approved by
# FIN-06 | Advance settlement form | अग्रिम निपटान प्रपत्र | form | none | area=finance
[Settlement]
Advance voucher* | Payee* | Advance*: money INR | Spent*: money INR | Returned: money INR | Still payable: money INR | Bills attached*: yn
> Payee; Accounts
# FIN-07 | Customer credit limit approval | ग्राहक क्रेडिट सीमा स्वीकृति | approve | customer | area=credit_management
[@customer]
[Position]
Outstanding: money INR =calc.outstanding | Overdue: money INR =calc.overdue | Present limit: money INR =calc.credit_limit
{Open invoices} list=open_invoices cols=invoice_number,invoice_date,due_date,balance_due
[Limit]
New limit*: money INR | Credit days*: int | Basis*: note | Review on*: date
> Accounts; Sales manager; Approved by
# FIN-08 | Credit limit exception approval | क्रेडिट सीमा अपवाद स्वीकृति | approve | order | area=credit_management
[@order]
[Exception]
Amount over limit*: money INR | Reason*: note | Payment promised on*: date | Valid for*: pick(This dispatch/This order)
> Sales; Accounts; Approved by
# FIN-09 | Customer outstanding confirmation | ग्राहक बकाया पुष्टि | form | customer | area=financial_reconciliation
[@customer]
[Balance]
Outstanding: money INR =calc.outstanding | Overdue: money INR =calc.overdue
{Open invoices} list=open_invoices cols=invoice_number,invoice_date,due_date,grand_total,amount_paid,balance_due
[Confirmation]
Customer balance: money INR | Difference: money INR | Confirmed on: date
> Accounts; Customer
# FIN-10 | Supplier invoice verification checklist | आपूर्तिकर्ता बिल जाँच | inspect | bill | area=finance
[@bill]
{#Bill check}
Supplier name and GSTIN correct; Bill number and date correct; Purchase order quoted; Quantity matches the receipt; Rate matches the order; GST rate and amount correct; HSN code correct; Not a duplicate bill
> Accounts
# FIN-11 | Three-way matching checklist | त्रि-मिलान जाँच | inspect | bill | area=financial_reconciliation
[@bill]
{Lines} list=lines cols=line_number,description,unit,ordered_quantity,accepted_quantity,quantity,ordered_rate,rate
[Result]
System match =bill.match_status | Differences: note | Pass for payment*: yn
> Accounts; Approved by
# FIN-12 | Capital expenditure approval form | पूंजीगत व्यय स्वीकृति | approve | none | area=finance
[Proposal]
Asset* | Need*: note | Cost*: money INR | Benefit*: note | Payback: num months | Budgeted*: yn | Offers compared*: int
> Proposed by; Accounts; Approved by
# FIN-13 | Budget deviation approval | बजट विचलन स्वीकृति | approve | none | area=finance
[Deviation]
Department* | Head* | Budget*: money INR | Actual or expected*: money INR | Difference*: money INR | Reason*: note
> Department head; Accounts; Approved by
# FIN-14 | Credit note authorization | क्रेडिट नोट अनुमति | approve | credit_note | area=finance
[Credit note]
Number* =credit_note.credit_note_number | Invoice =invoice.invoice_number | Customer =customer.customer_name | Reason =credit_note.reason | Before tax: money INR =credit_note.subtotal | Tax: money INR =credit_note.tax_total | Total: money INR =credit_note.grand_total
> Accounts; Approved by
# FIN-15 | Debit note authorization | डेबिट नोट अनुमति | approve | claim | area=finance
[Claim]
Claim* =claim.claim_number | Supplier =vendor.vendor_name | Kind =claim.claim_type | Claimed: money INR =claim.claimed_amount | Agreed: money INR =claim.agreed_amount
[Debit note]
Amount*: money INR | GST effect*: money INR | Reason*: note
> Accounts; Approved by
# FIN-16 | Customer refund approval | ग्राहक वापसी स्वीकृति | approve | invoice | area=finance
[@invoice]
{Payments} list=payments cols=payment_date,amount,payment_method,reference_number,payment_status
[Refund]
Amount*: money INR | Reason*: note | Bank details verified*: yn
> Accounts; Approved by
# FIN-17 | Daily cash reconciliation sheet | दैनिक नकद मिलान | form | none | area=financial_reconciliation
[Cash]
Date*: date | Opening*: money INR | Received*: money INR | Paid*: money INR | Expected closing*: money INR | Counted*: money INR | Difference*: money INR | Reason for difference: note
{Notes counted} blank=8
Denomination*: int | Count*: int | Amount*: money INR
> Cashier; Accounts
# FIN-18 | Asset disposal approval | संपत्ति निपटान स्वीकृति | approve | machine | area=finance
[@machine]
[Disposal]
Book value*: money INR | Expected value*: money INR | Method*: pick(Sale/Scrap/Exchange) | Reason*: note
> Department head; Accounts; Approved by
# FIN-19 | Customer bad debt write-off approval | डूबत ऋण स्वीकृति | approve | customer | area=credit_management
[@customer]
{Open invoices} list=open_invoices cols=invoice_number,invoice_date,due_date,balance_due
[Write-off]
Amount*: money INR | Recovery steps taken*: note | Legal opinion: note | Tax treatment checked*: yn
> Accounts; Sales manager; Approved by
# FIN-20 | Monthly departmental cost report | मासिक विभागीय लागत रिपोर्ट | mgmt | period | area=period_closure
[@period]
{By department} data=expenses:department cols=*
{By category} data=expenses:category cols=label,entries,total_amount
> Accounts
`;
