export const planning = `
# PPC-01 | Master production schedule | मुख्य उत्पादन योजना | register | period | area=press_preparation size=A4L
[@period]
{Schedule} data=schedule cols=label,press,planned_date,shift,order_number,customer,profile,alloy,planned_kg,status,expected_dispatch_date
> Planner; Production manager
# PPC-02 | Weekly production schedule | साप्ताहिक उत्पादन योजना | register | period | area=press_preparation size=A4L
[@period]
{Schedule} data=schedule cols=label,press,planned_date,shift,order_number,profile,alloy,die,required_billet_count,planned_kg
> Planner
# PPC-03 | Monthly production schedule | मासिक उत्पादन योजना | register | period | area=press_preparation size=A4L
[@period]
{Press loading} data=press_load cols=*
{Schedule} data=schedule cols=label,press,planned_date,order_number,profile,planned_kg,status
> Planner; Production manager
# PPC-04 | Press loading report | प्रेस लोडिंग योजना | register | period | area=press_preparation
[@period]
{Load} data=press_load cols=*
> Planner
# PPC-05 | Production queue report | उत्पादन कतार | register | period | area=press_preparation size=A4L
[@period]
{Queue} data=schedule cols=label,press,planned_date,shift,priority,order_number,profile,die,status
> Planner
# PPC-06 | Production capacity availability report | क्षमता उपलब्धता रिपोर्ट | mgmt | period | area=press_preparation
[@period]
{Capacity} data=press_load cols=label,capacity_kg,planned_kg,free_kg,load_percent
> Planner
# PPC-07 | Order-wise production progress report | ऑर्डर-वार प्रगति | mgmt | period | area=press_preparation size=A4L
[@period]
{Orders} data=order_progress cols=label,customer,order_date,expected_dispatch_date,stage,ordered_kg,produced_kg,packed_kg,dispatched_kg
> Planner
# PPC-08 | Production backlog report | उत्पादन बैकलॉग | mgmt | none | area=press_preparation size=A4L
{Backlog} data=backlog cols=*
> Planner; Production manager
# PPC-09 | Billet requirement planning report | बिलेट आवश्यकता योजना | register | period | area=press_preparation
[@period]
{Need} data=schedule cols=label,planned_date,press,alloy,required_billet_count,planned_kg
{On hand by alloy} data=billet_stock:alloy cols=label,billets,weight_kg,allocated,available
> Planner; Foundry
# PPC-10 | Die readiness report | डाई तैयारी योजना | register | period | area=press_preparation
[@period]
{Dies needed} data=schedule cols=label,planned_date,shift,press,die,profile
Die ready: yn | Preheat start: time
> Die shop; Planner
# PPC-11 | Production feasibility approval | उत्पादन व्यवहार्यता स्वीकृति | approve | order | area=press_preparation
[@order]
{Lines} list=lines cols=profile_code,alloy,temper,quantity_kg,length_per_piece_m,finishing_type
{#Feasibility}
Die available or on order; Billet alloy and diameter available; Press capacity available; Ageing and finishing capacity available; Tolerance achievable; Date achievable
[Decision]
Feasible*: pick(Yes/With conditions/No) | Conditions: note
> Planner; Production manager
# PPC-12 | Production order release form | उत्पादन आदेश रिलीज़ | approve | job | area=press_preparation trig=job_ready
[@job]
{#Release}
Approved drawing available; Die ready; Billets allocated; Press available; Quality plan available; Special instructions read
> Planner; Production manager
# PPC-13 | Production schedule revision report | योजना संशोधन रिपोर्ट | mgmt | period | area=press_preparation
[@period]
{Present plan} data=schedule cols=label,press,planned_date,shift,order_number,status
{Changes} blank=10
Job number* | Old date*: date | New date*: date | Reason* | Approved by*
> Planner; Production manager
# PPC-14 | Production delay investigation | उत्पादन विलंब जाँच | sop | job | area=press_preparation
[@job]
{Stops} list=stops cols=reason,starts_at,ends_at,minutes
{Holds} list=holds cols=reason,note,held_at,closed_at
[Investigation]
Delay*: num h | Cause*: note | Effect on dispatch*: note | Corrective action*: note
> Planner; Production manager
# PPC-15 | Urgent order priority authorization | तत्काल प्राथमिकता अनुमति | approve | order | area=press_preparation
[@order]
[Priority]
Reason*: note | Jobs moved back*: note | Customers affected*: note | New date*: date
> Sales; Planner; Approved by
# PPC-16 | Order completion reconciliation | उत्पादन आदेश समापन मिलान | mgmt | order | area=press_preparation
[@order]
[Balance]
Planned: num kg =calc.planned_kg | Produced: num kg =calc.produced_kg | Packed: num kg =calc.packed_kg | Dispatched: num kg =calc.dispatched_kg
{Jobs} list=jobs cols=job_number,status,machine_name,planned_quantity_kg,actual_quantity_kg,completed_on
[Explanation]
Reason for difference: note
> Planner; Production manager
# PPC-17 | Production plan versus actual report | योजना बनाम वास्तविक | mgmt | period | area=press_preparation
[@period]
{By press} data=production:press cols=label,jobs,planned_kg,output_kg,attainment_percent
{By day} data=production:day cols=label,jobs,planned_kg,output_kg,attainment_percent
> Production manager
`;
export const billets = `
# BIL-01 | Billet stock statement | बिलेट स्टॉक विवरण | register | none | area=billet_release
{By batch} data=billet_stock:batch cols=label,billets,weight_kg,allocated,available,oldest_on
> Billet store
# BIL-02 | Alloy-wise billet stock report | मिश्रधातु-वार बिलेट स्टॉक | register | none | area=billet_release
{By alloy} data=billet_stock:alloy cols=*
> Billet store
# BIL-03 | Diameter-wise billet stock report | व्यास-वार बिलेट स्टॉक | register | none | area=billet_release
{By diameter} data=billet_stock:diameter cols=*
> Billet store
# BIL-04 | Billet allocation register | बिलेट आवंटन रजिस्टर | register | none | area=billet_release size=A4L
{Allocated billets} data=billet_allocations cols=*
> Billet store; Planner
# BIL-05 | Billet batch genealogy report | बिलेट वंशावली रिपोर्ट | mgmt | heat | area=billet_release size=A4L
[@heat]
{Scrap charged} list=charge cols=source_label,scrap_number,alloy,charge_kg
{Billets} list=billets cols=billet_code,weight_kg,status,rejected_reason
{Chemistry} list=chemistry cols=sample_stage,si,mg,fe,cu,mn,result
> Quality
# BIL-06 | Billet consumption reconciliation | बिलेट खपत मिलान | mgmt | period | area=billet_release
[@period]
{Issued} data=billet_issues cols=label,batch,alloy,weight_kg,job_number,press,issued_at
{Reconciliation} data=reconciliation:billet cols=*
> Billet store; Production
# BIL-07 | Purchased billet inspection report | खरीदे बिलेट की जाँच | inspect | billet_lot | area=billet_release
[@billet_lot]
{Billets} list=billets cols=billet_code,billet_length_mm,weight_kg blank=10
Diameter*: num mm | Surface*: pick(OK/Defect)
[Decision]
Mill certificate received*: yn | Chemistry checked*: yn | Accepted*: pick(All/Part/None) | Remarks: note
> Inspector; Quality
# BIL-08 | Billet return authorization | बिलेट वापसी अनुमति | approve | billet_lot | area=billet_release
[@billet_lot]
[Return]
Billets returned*: int | Weight*: num kg | Reason*: note | Return gate pass* | Supplier agreed*: yn
> Store; Quality; Approved by
# BIL-09 | Billet rejection report | बिलेट अस्वीकृति रिपोर्ट | mgmt | period | area=billet_release
[@period]
{Rejected billets} data=billet_rejects cols=*
> Quality; Foundry manager
# BIL-10 | Billet ageing inventory report | बिलेट आयु रिपोर्ट | register | none | area=billet_release
{By age} data=billet_stock:age cols=label,billets,weight_kg,allocated,oldest_on
> Billet store
`;
const card = (code: string, title: string, hi: string, columns: string) => `# ${code} | ${title} | ${hi} | card | finishing | area=machining trig=secondary_created
[@finishing]
[Set-up]
Drawing and revision* | Machine* | Program or fixture | Set-up approved by
{Work} blank=10
${columns}
[Result]
Good pieces*: int | Rejected pieces*: int | Good weight*: num kg | Finished at*: datetime
> Operator; Supervisor; Quality
`;
export const secondary = `
${card("MCH-01", "CNC machining job card", "सीएनसी जॉब कार्ड", "Operation*: int | Start*: time | End: time | Pieces*: int | Rejected: int | Tool changed: yn | Remarks")}${card("MCH-02", "Precision cutting job card", "प्रिसीजन कटिंग जॉब कार्ड", "Cut length*: num mm | Tolerance*: num mm | Pieces*: int | Rejected: int | Checked length: num mm | Time: time").replace(" trig=secondary_created", "").replace("area=machining", "area=cutting")}${card("MCH-03", "Drilling job card", "ड्रिलिंग जॉब कार्ड", "Hole*: text | Diameter*: num mm | Pieces*: int | Rejected: int | Gauge check: pick(OK/Not OK) | Time: time").replace(" trig=secondary_created", "")}${card("MCH-04", "Milling job card", "मिलिंग जॉब कार्ड", "Feature*: text | Depth or width*: num mm | Pieces*: int | Rejected: int | Check: pick(OK/Not OK) | Time: time").replace(" trig=secondary_created", "")}${card("MCH-05", "Punching job card", "पंचिंग जॉब कार्ड", "Punch tool*: text | Pitch: num mm | Pieces*: int | Rejected: int | Burr: pick(OK/Not OK) | Time: time").replace(" trig=secondary_created", "")}${card("MCH-06", "Bending job card", "बेंडिंग जॉब कार्ड", "Bend*: text | Angle*: num deg | Radius: num mm | Pieces*: int | Rejected: int | Template check: pick(OK/Not OK) | Time: time").replace(" trig=secondary_created", "")}${card("MCH-07", "Fabrication job card", "फैब्रिकेशन जॉब कार्ड", "Operation*: text | Joint or assembly: text | Fasteners or filler: text | Pieces*: int | Rejected: int | Fit-up check: pick(OK/Not OK) | Time: time").replace(" trig=secondary_created", "")}
# MCH-08 | Deburring inspection sheet | डीबरिंग जाँच शीट | inspect | finishing | area=machining
[@finishing]
{Samples} blank=10
Piece*: int | Edges*: pick(OK/Burr) | Holes*: pick(OK/Burr) | Surface marked*: yn | Result*: pick(OK/Rework)
> Inspector; Supervisor
# MCH-09 | Machining setup verification | मशीनिंग सेटअप सत्यापन | inspect | finishing | area=machining
[@finishing]
{#Set-up}
Correct drawing revision; Fixture clean and located; Datum set and checked; Tool offsets checked; Program number correct; Coolant on; Guards closed; First piece made
> Operator; Supervisor
# MCH-10 | Tool verification checklist | टूल सत्यापन सूची | inspect | finishing | area=machining
[@finishing]
{Tools} blank=8
Tool* | Size*: num mm | Condition*: pick(New/Good/Replace) | Pieces run: int | Offset checked*: yn
> Operator
# MCH-11 | First-piece machining inspection | पहला पीस मशीनिंग जाँच | inspect | finishing | area=machining
[@finishing]
{Dimensions} blank=10
Dimension* | Nominal*: num mm | Tolerance* | Measured*: num mm | Result*: pick(OK/Not OK)
[Decision]
First piece accepted*: yn | Instrument*
> Operator; Quality
# MCH-12 | In-process machining inspection | प्रक्रिया-मध्य मशीनिंग जाँच | inspect | finishing | area=machining size=A4L
[@finishing]
{Checks} blank=12
Time*: time | Piece*: int | Dimension 1: num mm | Dimension 2: num mm | Dimension 3: num mm | Result*: pick(OK/Not OK)
> Operator; Quality
# MCH-13 | Secondary operation rejection report | मशीनिंग अस्वीकृति रिपोर्ट | form | finishing | area=machining
[@finishing]
[Recorded]
Rejected weight: num kg =finishing.rejection_weight_kg
{Rejections} blank=8
Defect* | Pieces*: int | Cause* | Decision*: pick(Scrap/Rework)
> Operator; Quality
# MCH-14 | Secondary operation reconciliation | सेकेंडरी मिलान रिपोर्ट | mgmt | period | area=machining
[@period]
{By operation} data=secondary:type cols=label,jobs,input_kg,output_kg,reject_kg,unexplained_kg
{Reconciliation} data=reconciliation:secondary cols=*
> Production manager
# MCH-15 | Outsourced anodizing job-work order | बाहरी एनोडाइज़िंग आदेश | form | finishing | area=finishing
[@finishing]
[Specification]
Micron*: num µm | Colour* | Surface preparation*: pick(Etch/Polish/Satin) | Test needed*: pick(Thickness/Seal/Both) | Return by*: date | Racking marks allowed*: note
> Production; Vendor
# MCH-16 | Outsourced powder coating job-work order | बाहरी पाउडर कोटिंग आदेश | form | finishing | area=finishing
[@finishing]
[Specification]
Colour code =finishing.color_code | Shade =finishing.shade_name | Thickness*: num µm | Gloss* | Pre-treatment* | Test needed*: pick(Thickness/Adhesion/Both) | Return by*: date
> Production; Vendor
# MCH-17 | Job-work material issue slip | जॉब वर्क निर्गम पर्ची | move | finishing | area=finishing size=A5
[@finishing]
[Issue]
Weight*: num kg =finishing.input_weight_kg | Pieces =finishing.issued_pieces | Sent on =finishing.sent_date | Vehicle* | Challan*
> Store; Vendor
# MCH-18 | Job-work material receipt inspection | जॉब वर्क प्राप्ति जाँच | inspect | finishing | area=finishing
[@finishing]
[Receipt]
Received on =finishing.received_date | Good: num kg =finishing.output_weight_kg | Rejected: num kg =finishing.rejection_weight_kg
{#Finish check}
Colour matches the approved sample; Thickness within limit; Adhesion or seal test passed; No scratches or dents; Packing intact; Vendor test report received
[Decision]
Accepted*: pick(All/Part/None) | Remarks: note
> Inspector; Quality
# MCH-19 | Job-work quantity reconciliation | जॉब वर्क मात्रा मिलान | mgmt | finishing | area=finishing
[@finishing]
[Balance]
Sent: num kg =finishing.input_weight_kg | Received good: num kg =finishing.output_weight_kg | Rejected: num kg =finishing.rejection_weight_kg | Difference*: num kg | Reason: note
> Store; Purchase
# MCH-20 | Secondary operation release certificate | सेकेंडरी रिलीज़ प्रमाण | approve | finishing | area=finishing
[@finishing]
[Release]
First-piece document* | Final inspection result*: pick(Accepted/Rejected) | Quantity released*: num kg | Released to*: pick(Packing/Next operation)
> Quality; Production
`.replace(" | Hole*: text", " | Hole*").replace(/: text/g, "");
export const goods = `
# FG-01 | Finished goods inventory statement | तैयार माल विवरण | register | none | area=warehouse_movement
{By profile} data=fg_stock:profile cols=label,bundles,pieces,weight_kg,reserved_kg,held_kg
> Store
# FG-02 | Customer-wise finished goods inventory | ग्राहक-वार तैयार माल | register | none | area=warehouse_movement
{By customer} data=fg_stock:customer cols=label,bundles,pieces,weight_kg,reserved_kg,held_kg
> Store
# FG-03 | Profile-wise finished goods inventory | प्रोफाइल-वार तैयार माल | register | none | area=warehouse_movement
{By profile} data=fg_stock:profile cols=*
> Store
# FG-04 | Finished goods ageing report | तैयार माल आयु रिपोर्ट | register | none | area=warehouse_movement
{By age} data=fg_stock:age cols=label,bundles,pieces,weight_kg,reserved_kg,oldest_on
> Store; Sales
# FG-05 | Bundle-wise stock register | बंडल-वार रजिस्टर | register | none | area=warehouse_movement size=A4L
{Bundles} data=fg_stock:bundle cols=label,profile,pieces,weight_kg,reserved_kg,held_kg,location,oldest_on
> Store
# FG-06 | Finished goods reservation report | आरक्षण रिपोर्ट | register | none | area=warehouse_movement size=A4L
{Reservations} data=reservations cols=*
> Store; Sales
# FG-07 | Finished goods discrepancy report | तैयार माल अंतर रिपोर्ट | sop | period | area=warehouse_movement
[@period]
{Count differences} data=count_differences cols=*
[Explanation]
Cause: note | Action: note
> Store; Accounts
# FG-08 | Partial dispatch balance report | आंशिक डिस्पैच शेष | mgmt | none | area=dispatch size=A4L
{Balances} data=pending_dispatch cols=*
> Dispatch; Sales
# FG-09 | Customer return material report | ग्राहक वापसी सामग्री रिपोर्ट | inspect | dispatch | area=customer_complaints
[@dispatch]
{Bundles sent} list=bundles cols=bundle_number,profile_code,number_of_pieces,net_weight_kg
Returned pieces: int | Condition: pick(Good/Damaged/Wrong)
[Return]
Return reason*: note | Received weight*: num kg | Received on*: date | Decision*: pick(Restock/Rework/Remelt)
> Store; Quality; Sales
# FG-10 | Finished goods stock reconciliation | तैयार माल मिलान | mgmt | period | area=warehouse_movement
[@period]
{Reconciliation} data=reconciliation:fg cols=*
{Count differences} data=count_differences cols=label,location,expected_pieces,expected_kg,status
> Store; Accounts
`;
const cost = (n: string, title: string, hi: string, body: string) => `# CST-${n} | ${title} | ${hi} | mgmt | period | area=period_closure size=A4L
[@period]
${body}
> Accounts; Factory manager
`;
export const costing = `
${cost("01", "Foundry conversion cost report", "फाउंड्री रूपांतरण लागत", "{Finalised heats} data=heat_costs cols=*")}${cost("02", "Extrusion conversion cost report", "एक्सट्रूज़न रूपांतरण लागत", "{Production} data=production:month cols=label,jobs,output_kg,recovery_percent\n{Energy} data=energy:machine cols=label,energy_type,unit,consumption,per_tonne,cost\n{Job costs} data=job_costs:month cols=label,jobs,costed_jobs,good_kg,conversion_cost,energy_cost\n{Department costs} data=expenses:department cols=label,total_amount")}${cost("03", "Press-wise manufacturing cost report", "प्रेस-वार लागत", "{Job costs} data=job_costs:press cols=label,jobs,costed_jobs,good_kg,metal_cost,conversion_cost,energy_cost,die_cost,finishing_cost,packing_cost,total_cost,cost_per_kg\n{Production} data=production:press cols=label,output_kg,input_kg,recovery_percent,downtime_min\n{Energy cost} data=energy:machine cols=label,energy_type,consumption,unit,cost\n{Breakdown cost} data=breakdowns:machine cols=label,breakdowns,minutes,cost")}${cost("04", "Alloy-wise manufacturing cost report", "मिश्रधातु-वार लागत", "{Heat costs} data=heat_costs cols=label,alloy,accepted_kg,net_cost,actual_per_kg\n{Job costs} data=job_costs:alloy cols=label,jobs,costed_jobs,good_kg,metal_cost,conversion_cost,energy_cost,die_cost,finishing_cost,packing_cost,total_cost,cost_per_kg")}${cost("05", "Profile-wise manufacturing cost report", "प्रोफाइल-वार लागत", "{Job costs} data=job_costs:profile cols=label,jobs,costed_jobs,good_kg,metal_cost,conversion_cost,energy_cost,die_cost,finishing_cost,packing_cost,total_cost,cost_per_kg")}${cost("06", "Die-wise manufacturing cost report", "डाई-वार लागत", "{Job costs} data=job_costs:die cols=label,jobs,costed_jobs,good_kg,metal_cost,conversion_cost,energy_cost,die_cost,finishing_cost,packing_cost,total_cost,cost_per_kg")}${cost("07", "Order-wise manufacturing cost report", "ऑर्डर-वार लागत", "{Job costs} data=job_costs:order cols=label,jobs,costed_jobs,good_kg,metal_cost,conversion_cost,energy_cost,die_cost,finishing_cost,packing_cost,total_cost,cost_per_kg")}${cost("08", "Fuel consumption cost report", "ईंधन लागत रिपोर्ट", "{Fuel and energy} data=energy:source cols=label,energy_type,unit,consumption,production_kg,per_tonne,cost")}${cost("09", "Electricity consumption cost report", "बिजली लागत रिपोर्ट", "{Meters} data=press_meters cols=label,shift_day,shift_name,kwh\n{Cost} data=energy:day cols=label,energy_type,unit,consumption,cost")}${cost("10", "Labour utilization cost report", "श्रम उपयोग रिपोर्ट", "{By operator} data=production:operator cols=label,jobs,output_kg,downtime_min\n{By shift} data=production:shift cols=label,jobs,output_kg,downtime_min")}${cost("11", "Rejection cost report", "अस्वीकृति लागत रिपोर्ट", "{Rejections} data=rejections:reason cols=label,entries,reject_kg\n{Rejection cost by profile} data=job_costs:profile cols=label,jobs,costed_jobs,rejected_kg,rejection_cost")}${cost("12", "Rework cost report", "पुनर्कार्य लागत रिपोर्ट", "{Rework} data=rework cols=*")}${cost("13", "Scrap recovery value report", "स्क्रैप रिकवरी मूल्य", "{Scrap by category} data=scrap:category cols=label,scrap_kg,recoverable_kg\n{Value by alloy} data=job_costs:alloy cols=label,jobs,recoverable_kg,scrap_value\n{Scrap stock} data=scrap_stock cols=label,alloy,available_kg")}${cost("14", "Packaging cost report", "पैकिंग लागत रिपोर्ट", "{Packing cost by profile} data=job_costs:profile cols=label,jobs,good_kg,packing_cost\n{Costs by category} data=expenses:category cols=label,entries,total_amount")}${cost("15", "Maintenance cost report", "रखरखाव लागत रिपोर्ट", "{Breakdowns} data=breakdowns:machine cols=label,breakdowns,minutes,cost\n{Spares} data=spares_used cols=label,part_name,quantity,cost\n{Work orders} data=work_orders:all cols=label,machine,title,labour_hours,cost")}${cost("16", "Actual versus approved cost variance report", "वास्तविक बनाम स्वीकृत लागत", "{Foundry actual} data=heat_costs cols=label,alloy,accepted_kg,net_cost,actual_per_kg\n{Department actual} data=expenses:department cols=label,total_amount\n[Approved standard]\nApproved standard per kg: money INR/kg | Approval reference | Variance explanation: note")}`;
export const cross = `
# XDC-01 | Complete manufacturing route card | संपूर्ण निर्माण रूट कार्ड | card | order | area=press_preparation trig=order_confirmed size=A4D
[@order]
{Order lines} list=lines cols=profile_code,item_description,alloy,temper,quantity_pieces,length_per_piece_m,quantity_kg,die_number
{Production} list=jobs cols=job_number,machine_name,die_number,planned_date,planned_quantity_kg,actual_quantity_kg,status
{Billets} list=billets cols=billet_code,source_batch,heat_number,weight_kg,status
{Ageing} list=ageing cols=batch_number,job_number,quantity_kg,accepted_kg,status
{Quality} list=inspections cols=job_number,inspection_date,status,quantity_checked_kg
{Secondary operations} list=finishing cols=finishing_type,vendor_name,input_weight_kg,output_weight_kg,status
{Packing} list=bundles cols=bundle_number,profile_code,number_of_pieces,net_weight_kg
{Dispatch} list=dispatches cols=dispatch_number,dispatch_date,delivery_status,total_weight_kg
{Department handover signatures} blank=8
Department* | Received at*: datetime | Quantity in*: num kg | Quantity out*: num kg | Signature
> Planner; Production manager
# XDC-02 | End-to-end batch genealogy report | संपूर्ण बैच वंशावली | mgmt | order | area=quality_inspection size=A4L
[@order]
{Billets and heats} list=billets cols=billet_code,source_batch,heat_number,alloy,weight_kg,job_number
{Jobs} list=jobs cols=job_number,machine_name,die_number,actual_quantity_kg,completed_on
{Ageing} list=ageing cols=batch_number,recipe_code,job_number,accepted_kg
{Bundles} list=bundles cols=bundle_number,net_weight_kg,dispatch_number
> Quality
# XDC-03 | Material movement history report | सामग्री आवागमन इतिहास | register | period | area=warehouse_movement size=A4L
[@period]
{Movements} data=movements:movement cols=*
> Store
# XDC-04 | Order-to-dispatch traceability report | ऑर्डर से डिस्पैच ट्रेसेबिलिटी | mgmt | order | area=dispatch size=A4L
[@order]
{Stages} list=stages cols=stage,changed_at,changed_by_name,remarks
{Bundles} list=bundles cols=bundle_number,profile_code,net_weight_kg,dispatch_number
{Dispatches} list=dispatches cols=dispatch_number,dispatch_date,vehicle_number,lr_number,eway_bill_number,delivered_at
{Non-conformances} list=ncrs cols=ncr_number,title,status
> Production manager
# XDC-05 | Pending approval report | लंबित स्वीकृति रिपोर्ट | mgmt | none | area=period_closure
{Waiting for a decision} data=pending_approvals cols=*
> Factory manager
# XDC-06 | Pending document report | लंबित दस्तावेज़ रिपोर्ट | mgmt | period | area=period_closure
[@period]
{Pending} data=documents:pending cols=label,title,reference,state,missing_items,responsible,due_on
> Factory manager
# XDC-07 | Missing document report | अनुपलब्ध दस्तावेज़ रिपोर्ट | mgmt | period | area=period_closure
[@period]
{Incomplete documents} data=documents:missing cols=label,title,reference,missing_items,responsible
{Missing records} data=missing_records cols=*
> Factory manager
# XDC-08 | Missing inspection report | अनुपलब्ध जाँच रिपोर्ट | mgmt | period | area=quality_inspection
[@period]
{Missing} data=missing_records cols=*
> Quality manager
# XDC-09 | Unresolved material hold report | लंबित होल्ड रिपोर्ट | mgmt | none | area=quality_inspection
{Open holds} data=holds cols=*
> Quality manager
# XDC-10 | Unresolved non-conformance report | लंबित एनसीआर रिपोर्ट | mgmt | none | area=quality_inspection size=A4L
{Open NCRs} data=open_ncrs cols=*
> Quality manager
# XDC-11 | Overdue corrective action report | विलंबित सुधार रिपोर्ट | mgmt | none | area=quality_inspection
{Overdue} data=actions:overdue cols=*
> Factory manager
# XDC-12 | Departmental handover discrepancy report | विभागीय हैंडओवर अंतर | mgmt | period | area=warehouse_movement
[@period]
{Extrusion} data=reconciliation:extrusion cols=*
{Ageing} data=reconciliation:ageing cols=*
{Packing} data=reconciliation:packing cols=*
> Production manager
# XDC-13 | Unreconciled production batch report | अमिलान उत्पादन बैच | mgmt | period | area=extrusion
[@period]
{Foundry} data=reconciliation:foundry cols=*
{Extrusion} data=reconciliation:extrusion cols=*
> Production manager
# XDC-14 | Workflow bypass and exception report | वर्कफ़्लो अपवाद रिपोर्ट | mgmt | period | area=period_closure
[@period]
{Exceptions} data=exceptions cols=*
> Factory manager; Owner
# XDC-15 | Document amendment history report | दस्तावेज़ संशोधन इतिहास | mgmt | period | area=period_closure
[@period]
{Amended documents} data=documents:amended cols=label,title,reference,state,raised_on,amend_reason
{All status changes} data=document_history cols=*
> Document controller
# XDC-16 | SOP deviation report | एसओपी विचलन रिपोर्ट | mgmt | period | area=period_closure
[@period]
{Runs not completed} data=sop:procedure cols=label,runs,completed,awaiting_check,unfinished
{Exceptions} data=exceptions cols=label,reference,reason,status
> Factory manager
# XDC-17 | Employee operational compliance report | कर्मचारी परिचालन अनुपालन | mgmt | period | area=period_closure
[@period]
{SOP runs} data=sop:performer cols=*
{Documents} data=documents:employee cols=label,documents,approved,missing_items
> Factory manager
`;
type R = [string, string, string];
const reports = (prefix: string, area: string, rows: R[], extra = "") => rows.map(([title, data, cols], i) => {
  const asof = data.startsWith("!"); const d = asof ? data.slice(1) : data;
  return `# ${prefix}-${String(i + 1).padStart(2, "0")} | ${title} |  | analysis | ${asof ? "none" : "period"} | area=${area}${extra}\n${asof ? "" : "[@period]\n"}{Report} data=${d} cols=${cols}\n`;
}).join("");
const P = "label,jobs,planned_kg,input_kg,output_kg,scrap_kg,reject_kg,recovery_percent,jobs_without_input";
export const analysis = [
  reports("RPR", "extrusion", [["Daily production", "production:day", P], ["Weekly production", "production:week", P], ["Monthly production", "production:month", P], ["Quarterly production", "production:quarter", P], ["Annual production", "production:year", P], ["Press-wise production", "production:press", P], ["Shift-wise production", "production:shift", P], ["Operator-wise production", "production:operator", P], ["Supervisor-wise production", "production:supervisor", P], ["Alloy-wise production", "production:alloy", P], ["Profile-wise production", "production:profile", P], ["Die-wise production", "production:die", P], ["Customer-wise production", "production:customer", P], ["Order-wise production", "production:order", P], ["Planned versus actual production", "production:press", "label,jobs,planned_kg,output_kg,attainment_percent"], ["Production backlog", "!backlog", "*"], ["Production lead time", "order_progress", "label,customer,order_date,expected_dispatch_date,dispatched_on,lead_days"], ["Production capacity utilization", "press_load", "*"], ["Production downtime", "stops:reason", "label,stops,minutes,still_open"], ["Production yield", "production:press", "label,jobs,input_kg,output_kg,recovery_percent,jobs_without_input"], ["Production rejection", "rejections:reason", "*"], ["Scrap generation", "scrap:category", "*"]]),
  reports("RFN", "melting_degassing", [["Scrap consumption", "heats:heat", "label,charged_kg"], ["Scrap inventory", "!scrap_stock", "*"], ["Supplier-wise scrap quality", "scrap_receipts:supplier", "label,receipts,net_kg,accepted_kg,rejected_kg,reject_percent"], ["Melt batch performance", "heats:heat", "*"], ["Chemistry deviation frequency", "chemistry:alloy", "label,tests,passed,borderline,failed,deviation_percent"], ["Alloy addition consumption", "additions", "*"], ["Billet production", "heats:alloy", "label,heats,good_billets,good_kg"], ["Billet rejection", "billet_rejects", "*"], ["Metal recovery", "heats:month", "label,heats,charged_kg,good_kg,recovery_percent,heats_without_result"], ["Dross generation", "heats:month", "label,heats,charged_kg,dross_kg"], ["Melt loss", "heats:month", "label,heats,charged_kg,melt_loss_kg,unexplained_kg"], ["Fuel consumption", "energy:source", "label,energy_type,unit,consumption,production_kg,per_tonne"]]),
  reports("RFN", "melting_degassing", [["Foundry conversion cost", "heat_costs", "*"]], " conf roles=accounts").replace("RFN-01", "RFN-13"),
  reports("RQL", "quality_inspection", [["Inspection completion", "inspections:day", "label,inspections,approved,rejected,rework,pending"], ["First-piece acceptance", "first_piece:press", "*"], ["First-pass yield", "inspections:press", "label,inspections,first_pass_percent"], ["Rejection by profile", "rejections:profile", "*"], ["Rejection by die", "rejections:die", "*"], ["Rejection by press", "rejections:press", "*"], ["Rejection by alloy", "rejections:alloy", "*"], ["Rejection by defect", "rejections:reason", "*"], ["Rework", "rework", "label,profile,method,input_kg,good_kg,rejected_kg,recovered_percent,ordered_on"], ["Quality holds", "!holds", "*"], ["Customer complaints", "complaints", "*"], ["NCR ageing", "ncrs:age", "label,ncrs,rejected_qty,average_days"], ["CAPA closure", "ncrs:status", "label,ncrs,open_ncrs,average_days"], ["Calibration compliance", "!instruments", "label,name,location,checked_on,valid_until,calibration"]]),
  reports("RMN", "breakdown_maintenance", [["Equipment availability", "reliability", "label,planned_hours,downtime_min,availability_percent"], ["Breakdown frequency", "breakdowns:machine", "label,breakdowns,still_open"], ["Breakdown duration", "breakdowns:machine", "label,breakdowns,minutes,mttr_minutes"], ["Spare parts consumption", "spares_used", "label,part_name,unit,quantity,breakdowns"], ["Preventive maintenance compliance", "pm", "*"], ["MTBF", "reliability", "label,planned_hours,breakdowns,mtbf_hours"], ["MTTR", "reliability", "label,breakdowns,downtime_min,mttr_minutes"], ["Recurring equipment failures", "breakdowns:category", "label,breakdowns,minutes"], ["Pending maintenance work orders", "work_orders:open", "label,machine,title,priority,status,technician,due_on"]]).replace(/RMN-0([4-9])/g, (_, n) => `RMN-${String(Number(n) + 1).padStart(2, "0")}`),
  reports("RMN", "breakdown_maintenance", [["Maintenance cost", "breakdowns:month", "label,breakdowns,minutes,cost"]], " conf roles=accounts").replace("RMN-01", "RMN-04"),
  reports("RIN", "warehouse_movement", [["Raw material inventory", "!stock:all", "label,item_name,item_category,unit,current_stock,reorder_level,location"], ["Billet inventory", "!billet_stock:alloy", "*"], ["Work-in-progress", "!backlog", "label,customer,stage,ordered_kg,produced_kg,balance_kg"], ["Finished goods inventory", "!fg_stock:profile", "label,bundles,pieces,weight_kg,reserved_kg,held_kg"], ["Inventory ageing", "!fg_stock:age", "label,bundles,weight_kg,oldest_on"], ["Stock movement", "movements:type", "label,entries,quantity_in,quantity_out"], ["Inventory discrepancies", "count_differences", "*"], ["Dispatch performance", "dispatches:customer", "label,dispatches,bundles,weight_kg,on_time,on_time_percent"], ["Pending dispatch", "!pending_dispatch", "*"], ["On-time delivery", "dispatches:day", "label,dispatches,on_time,on_time_percent"], ["Order fulfilment", "order_progress", "label,customer,ordered_kg,dispatched_kg,fulfilment_percent"], ["Partial dispatch balances", "!pending_dispatch", "label,customer,ordered_kg,dispatched_kg,balance_kg"]]),
  reports("RMG", "period_closure", [["Daily plant performance summary", "plant_summary", "*"], ["Weekly manufacturing review", "plant_summary", "*"], ["Monthly plant performance review", "plant_summary", "*"], ["Departmental performance comparison", "documents:code", "label,title,documents,approved,missing_items"]]),
  reports("RMG", "period_closure", [["Manufacturing cost summary", "expenses:department", "*"]], " conf roles=accounts").replace("RMG-01", "RMG-05"),
  reports("RMH", "period_closure", [["Quality and rejection summary", "inspections:profile", "label,inspections,approved,rejected,rework,first_pass_percent"], ["Material reconciliation summary", "reconciliation:extrusion", "*"], ["Safety performance summary", "incidents:kind", "label,incidents,lost_time,still_open"], ["SOP compliance summary", "sop:procedure", "*"], ["Pending approval summary", "!pending_approvals", "*"], ["Overdue operational actions", "!actions:overdue", "*"], ["Manufacturing risk and exception summary", "exceptions", "*"]]).replace(/RMH-0(\d)/g, (_, n) => `RMG-${String(Number(n) + 5).padStart(2, "0")}`)
].join("");
