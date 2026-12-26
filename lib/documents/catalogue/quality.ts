export const quality = `
# QLT-01 | Incoming material inspection report | आवक सामग्री जाँच रिपोर्ट | inspect | grn | area=quality_inspection
[@grn]
{Material} list=lines cols=line_number,description,specification,unit,received_quantity,accepted_quantity,rejected_quantity,held_quantity
Test certificate seen: yn | Condition*: pick(OK/Damaged)
[Decision]
Decision*: pick(Accept/Accept with concession/Reject) | Sample checked* | Remarks: note
> Inspector; Quality
# QLT-02 | First article inspection report | प्रथम नमूना जाँच रिपोर्ट | inspect | job | area=quality_inspection size=A4L
[@job]
{Characteristics} list=characteristics cols=seq,characteristic,unit,method,nominal,lower_limit,upper_limit,critical blank=12
Measured*: num | Instrument | Result*: pick(OK/Not OK)
[Conclusion]
Drawing revision checked* | Alloy and temper confirmed*: yn | First article accepted*: yn | Remarks: note
> Inspector; Quality manager; Customer (if required)
# QLT-03 | Profile dimensional inspection sheet | प्रोफाइल माप जाँच शीट | inspect | inspection | area=quality_inspection size=A4L
[@inspection]
{Results} list=results cols=seq,characteristic,unit,nominal,lower_limit,upper_limit,observed,outcome,recorded_by_name blank=12
> Inspector; Quality
# QLT-04 | Customer drawing verification sheet | ग्राहक ड्राइंग सत्यापन | inspect | order | area=quality_inspection
[@order]
{Order lines} list=lines cols=profile_code,item_description,alloy,temper,quantity_kg
Drawing revision ordered* | Revision in use* | Match*: yn
[Conclusion]
All drawings match the order*: yn | Differences: note
> Checked by; Technical
# QLT-05 | Surface finish inspection checklist | सतह फिनिश जाँच सूची | inspect | inspection | area=quality_inspection
[@inspection]
[Recorded result]
Surface accepted =inspection.surface_finish_ok
{#Surface}
No die lines beyond the surface class; No scratches or handling marks; No blisters; No streaks or colour bands; No corrosion or water stain; No pick-up; Edges free of burr
> Inspector; Quality
# QLT-06 | Hardness testing report | कठोरता जाँच रिपोर्ट | inspect | inspection | area=quality_inspection
[@inspection]
[Hardness]
Recorded hardness: num HW =inspection.hardness_webster | Required =profile.hardness_requirement
{Readings} blank=10
Sample* | Position* | Reading*: num HW | Result*: pick(OK/Not OK)
[Instrument]
Instrument* | Checked on standard block*: yn
> Lab technician; Quality
# QLT-07 | Tensile strength & elongation report | तन्यता परीक्षण रिपोर्ट | inspect | lab | area=quality_inspection
[@lab]
[Requirement]
Tensile strength: num MPa =profile.tensile_strength_mpa | Yield strength: num MPa =profile.yield_strength_mpa | Elongation: num % =profile.elongation_percent
{Results} list=results cols=test_code,statement,lab_outcome,report_ref,recorded_at
{Specimens} blank=4
Specimen* | Area: num mm² | Yield*: num MPa | Tensile*: num MPa | Elongation*: num % | Result*: pick(OK/Not OK)
> Lab technician; Quality
# QLT-08 | Chemical composition test report | रासायनिक संरचना रिपोर्ट | inspect | heat | area=quality_inspection
[@heat]
{Composition %} list=chemistry cols=sample_stage,spectrometer_reference,si,mg,fe,cu,mn,cr,zn,ti,result,tested_at
[Conclusion]
Meets the specification*: yn | Specification used* | Remarks: note
> Lab technician; Quality
# QLT-09 | Straightness & twist inspection report | सीधापन व मरोड़ रिपोर्ट | inspect | job | area=quality_inspection
[@job]
{Readings} blank=10
Piece*: int | Length*: num mm | Straightness*: num mm | Allowed*: num mm | Twist*: num ° | Allowed twist*: num ° | Result*: pick(OK/Not OK)
> Inspector; Quality
# QLT-10 | Wall thickness verification sheet | दीवार मोटाई जाँच शीट | inspect | job | area=quality_inspection
[@job]
[Limits]
Nominal: num mm =profile.nominal_wall_thickness_mm | Minimum: num mm =profile.min_wall_thickness_mm | Maximum: num mm =profile.max_wall_thickness_mm | Critical: num mm =profile.critical_wall_thickness_mm
{Readings} blank=12
Piece*: int | Position* | Thickness*: num mm | Result*: pick(OK/Not OK)
> Inspector; Quality
# QLT-11 | Weight-per-metre verification report | प्रति मीटर वज़न रिपोर्ट | inspect | job | area=quality_inspection
[@job]
[Limits]
Section weight: num kg/m =profile.section_weight_kg_per_m | Tolerance: num % =profile.weight_tolerance_percent
{Recorded checks} list=inspections cols=inspection_date,weight_per_meter_actual,status
{Samples} blank=8
Sample*: int | Length*: num m | Weight*: num kg | Weight per metre*: num kg/m | Result*: pick(OK/Not OK)
> Inspector; Quality
# QLT-12 | Final quality inspection report | अंतिम गुणवत्ता रिपोर्ट | inspect | job | area=quality_inspection
[@job]
{Inspections} list=inspections cols=inspection_date,status,quantity_checked_kg,hardness_webster,weight_per_meter_actual,surface_finish_ok,inspector_name
[Final check]
Weight offered*: num kg | Accepted*: num kg | Rejected: num kg | Hardness report | Ageing batch | Certificate reference | Remarks: note
> Inspector; Quality manager
# QLT-13 | Non-conformance report | गैर-अनुरूपता रिपोर्ट | sop | ncr | area=quality_inspection trig=ncr_opened
[@ncr]
[Detail]
Description =ncr.description | Rejected quantity: num kg =ncr.rejected_qty | Cause =ncr.cause | Action =ncr.action | Raised by =@ncr.created_by | Confirmed by =@ncr.confirmed_by | Closed at =ncr.closed_at
[Disposition]
Disposition*: pick(Use as is/Rework/Scrap/Return) | Immediate containment*: note
> Raised by; Quality; Department head
# QLT-14 | Material hold notice | सामग्री होल्ड सूचना | tag | hold | area=quality_inspection trig=hold_opened size=L100x150
[Hold]
Hold* =hold.containment_number | Profile =profile.profile_code | Job =job.job_number | Defect =hold.defect | Quantity: num kg =hold.scope_kg | Held on =hold.opened_at | Held by =@hold.opened_by | Status =hold.status
~ DO NOT USE, MOVE OR DISPATCH / इस्तेमाल न करें
# QLT-15 | Material rejection authorization | सामग्री अस्वीकृति अनुमति | approve | inspection | area=quality_inspection trig=inspection_rejected
[@inspection]
[Rejection]
Status =inspection.status | Quantity: num kg =inspection.quantity_checked_kg | Reason*: note | Disposal*: pick(Remelt/Return to supplier/Sell as scrap) | Rejection tag fixed*: yn
> Inspector; Quality manager
# QLT-16 | Rework authorization form | पुनर्कार्य अनुमति | approve | rework | area=rework
[@rework]
[Rework]
Method =rework.method | Instructions =rework.instructions | Input: num kg =rework.input_kg | Ordered by =@rework.ordered_by | Reinspection required*: yn | Extra cost approved: money INR
[Result]
Good: num kg =rework.good_kg | Rejected: num kg =rework.rejected_kg | Loss: num kg =rework.loss_kg
> Quality; Production manager
# QLT-17 | Customer concession approval record | ग्राहक छूट स्वीकृति रिकॉर्ड | approve | ncr | area=quality_inspection
[@ncr]
[Concession]
Deviation offered*: note | Quantity*: num kg | Customer contact* | Customer reply reference* | Approved on*: date | Valid until*: date | Conditions: note
> Quality; Sales; Customer
# QLT-18 | Corrective and preventive action report | सुधारात्मक व निवारक कार्रवाई | sop | ncr | area=quality_inspection
[@ncr]
[Cause]
Recorded cause =ncr.cause | Root cause*: note
{Actions} blank=6
Action* | Kind*: pick(Corrective/Preventive) | Responsible* | Due*: date | Done on: date | Evidence
[Effectiveness]
Checked on: date | Effective: yn | Remarks: note
> Responsible; Quality manager
# QLT-19 | Root cause analysis worksheet | मूल कारण विश्लेषण | sop | ncr | area=quality_inspection
[@ncr]
[Five whys]
Problem*: note | Why 1*: note | Why 2*: note | Why 3: note | Why 4: note | Why 5: note | Root cause*: note
{Cause groups} blank=6
Group*: pick(Man/Machine/Material/Method/Measurement/Environment) | Possible cause* | Evidence* | Confirmed*: yn
> Team leader; Quality
# QLT-20 | Measuring instrument calibration register | माप उपकरण कैलिब्रेशन रजिस्टर | register | none | area=quality_inspection size=A4L
{Instruments} data=instruments cols=label,name,unit,range_min,range_max,location,checked_on,valid_until,result,certificate_ref,calibration
> Quality
# QLT-21 | Customer complaint investigation report | ग्राहक शिकायत जाँच रिपोर्ट | sop | complaint | area=customer_complaints
[@complaint]
[Investigation]
Evidence =complaint.evidence | Containment =complaint.containment_action | Root cause =complaint.root_cause | Corrective action =complaint.corrective_action | Preventive action =complaint.preventive_action | Resolution =complaint.resolution
[Reply]
Reply sent to customer on: date | Customer accepted: yn | Remarks: note
> Investigator; Quality manager; Sales
# QLT-22 | 8D problem-solving report | 8D रिपोर्ट | sop | complaint | area=customer_complaints
[@complaint]
[Eight disciplines]
D1 Team*: note | D2 Problem*: note | D3 Containment*: note | D4 Root cause*: note | D5 Permanent action chosen*: note | D6 Action implemented*: note | D7 Prevent recurrence*: note | D8 Team recognised: note
> Team leader; Quality manager
# QLT-23 | Material test certificate | सामग्री परीक्षण प्रमाणपत्र | inspect | job | area=quality_inspection
[@job]
{Billet heats} list=billets cols=heat_number,source_batch,alloy
{Inspections} list=inspections cols=inspection_date,status,hardness_webster,weight_per_meter_actual,surface_finish_ok
{Ageing} list=ageing cols=batch_number,status,started_at,ended_at
[Certificate]
Chemistry report* | Mechanical test report | Standard certified to* | Certificate number*
> Quality manager
# QLT-24 | Final material release authorization | अंतिम सामग्री रिलीज़ अनुमति | approve | inspection | area=quality_inspection trig=inspection_approved
[@inspection]
[Release]
Status* =inspection.status | Quantity: num kg =inspection.quantity_checked_kg | Hardness: num HW =inspection.hardness_webster | Weight per metre: num kg/m =inspection.weight_per_meter_actual | Decided by =@inspection.dispositioned_by | Released to*: pick(Packing/Finishing/Dispatch) | Open holds checked*: yn
> Inspector; Quality manager
# QLT-25 | Daily quality performance report | दैनिक गुणवत्ता रिपोर्ट | mgmt | period | area=quality_inspection
[@period]
{Inspections by press} data=inspections:press cols=label,inspections,approved,rejected,rework,pending,first_pass_percent
{Rejections by reason} data=rejections:reason cols=label,entries,reject_kg
{Open non-conformances} data=open_ncrs cols=label,title,profile,rejected_qty,days_open
> Quality manager
`;
export const packing = `
# PKG-01 | Packaging job card | पैकिंग जॉब कार्ड | card | packing | area=packaging trig=packing_created
[@packing]
{Packing material} list=materials cols=material_code,material_name,unit,quantity_required
Used: num
{Bundles} list=bundles cols=bundle_number,number_of_pieces,net_length_m,gross_weight_kg,tare_weight_kg,net_weight_kg blank=8
[Result]
Pieces packed*: int | Pieces rejected: int | Finished at*: datetime
> Packer; Supervisor; Quality
# PKG-02 | Customer packaging specification sheet | ग्राहक पैकिंग विनिर्देश | form | customer | area=packaging
[@customer]
[Specification]
Standard requirement =customer.default_packing_requirements | Maximum bundle weight*: num kg | Maximum pieces: int | Wrapping*: pick(Stretch film/Paper/Bubble/None) | Interleaving paper*: yn | Battens per bundle: int | Label language: pick(English/Hindi/Both) | Special marks: note
> Sales; Packing supervisor
# PKG-03 | Packaging material requisition | पैकिंग सामग्री माँग | move | packing | area=packaging size=A5
[@packing]
{Material} list=materials cols=material_code,material_name,unit,quantity_required,current_stock blank=6
Issued: num
> Packer; Store
# PKG-04 | Profile quantity verification sheet | प्रोफाइल मात्रा सत्यापन | inspect | packing | area=packaging
[@packing]
{Bundles} list=bundles cols=bundle_number,number_of_pieces,net_length_m blank=8
Counted*: int | Match*: yn
> Counted by; Checked by
# PKG-05 | Bundle weight verification sheet | बंडल वज़न सत्यापन | inspect | bundle | area=packaging
[@bundle]
{Weighings} list=weighings cols=source,indicator_ref,gross_kg,tare_kg,net_kg,theoretical_kg,deviation_percent,flagged,recorded_at,recorded_by_name
[Check]
Reason for difference: note | Accepted*: yn
> Weighed by; Checked by
# PKG-06 | Bundle identification label | बंडल पहचान लेबल | tag | bundle | area=packaging trig=bundle_created size=L100x150
[Bundle]
Bundle* =bundle.bundle_number | Order =order.order_number | Customer =customer.customer_name | Profile =profile.profile_code | Alloy =profile.alloy | Temper =profile.temper | Pieces =bundle.number_of_pieces | Length: num m =bundle.net_length_m | Gross: num kg =bundle.gross_weight_kg | Tare: num kg =bundle.tare_weight_kg
# PKG-07 | Packaging inspection checklist | पैकिंग जाँच सूची | inspect | packing | area=packaging
[@packing]
{#Packing check}
Correct profile and length; Piece count matches the label; Surface protected; Bundle tight and square; Straps not cutting the profile; Label fixed and readable; Weight recorded; Customer requirement followed
> Packer; Quality
# PKG-08 | Finished goods transfer slip | तैयार माल ट्रांसफर पर्ची | move | fg_transfer | area=warehouse_movement size=A5
[Transfer]
Transfer* =fg_transfer.transfer_number | To =location.location_name | Status =fg_transfer.status | Bundles =fg_transfer.bundle_count | Net weight: num kg =fg_transfer.net_kg | Sent by =@fg_transfer.sent_by | Sent at =fg_transfer.sent_at | Closed by =@fg_transfer.closed_by | Closed at =fg_transfer.closed_at
[Receipt]
Bundles received*: int | Damage seen: note
> Packing; Finished-goods store
# PKG-09 | Dispatch authorization slip | डिस्पैच अनुमति पर्ची | approve | dispatch | area=dispatch trig=dispatch_created
[@dispatch]
{Bundles} list=bundles cols=bundle_number,profile_code,number_of_pieces,net_weight_kg
{#Before dispatch}
Quality release available; Credit check clear; Packing list matches; Invoice or challan ready; E-way bill ready
> Dispatch; Quality; Accounts; Authorised by
# PKG-10 | Vehicle inspection checklist | वाहन जाँच सूची | inspect | dispatch | area=dispatch
[@dispatch]
{#Vehicle}
Floor clean and dry; No sharp edges or nails; Tarpaulin in good condition; Tyres and lights in order; Driver licence valid; Registration and insurance valid; Load capacity enough; Wheel chocks in place
> Security; Dispatch
# PKG-11 | Vehicle loading plan | वाहन लोडिंग योजना | form | dispatch | area=dispatch size=A4L
[@dispatch]
[Vehicle]
Payload*: num kg | Body length*: num m
{Load} list=bundles cols=bundle_number,profile_code,net_weight_kg blank=10
Layer: int | Position: pick(Front/Middle/Rear)
> Dispatch supervisor
# PKG-12 | Loading verification sheet | लोडिंग सत्यापन शीट | inspect | dispatch | area=dispatch trig=loading_done
[@dispatch]
[Totals]
Bundles listed =calc.listed_bundles | Bundles scanned =calc.scanned_bundles | Net weight: num kg =calc.listed_net_kg
{Scanned bundles} list=scans cols=raw_tag,outcome,pieces,net_kg,scanned_at,scanned_by_name blank=10
[Check]
Load tied and covered*: yn | Loading finished*: datetime | Differences: note
> Loader; Dispatch supervisor; Driver
# PKG-13 | Dispatch documentation checklist | डिस्पैच दस्तावेज़ सूची | inspect | dispatch | area=dispatch
[@dispatch]
{#Papers with the vehicle}
Tax invoice or delivery challan; Packing list; E-way bill; LR copy; Material test certificate; Gate pass; Customer purchase order reference
> Dispatch; Security
# PKG-14 | Finished goods gate pass | तैयार माल गेट पास | move | dispatch | area=dispatch trig=gate_exit size=A5
[@dispatch]
[Load]
Bundles* =dispatch.number_of_bundles | Weight*: num kg =dispatch.total_weight_kg | Driver =dispatch.driver_name | Driver phone =dispatch.driver_phone
{Gate exit} list=exits cols=vehicle_number,vehicle_check,document_kind,document_reference,eway_state,exited_at,recorded_by_name
> Dispatch; Security; Driver
# PKG-15 | Transporter acknowledgement | ट्रांसपोर्टर पावती | form | dispatch | area=dispatch size=A5
[@dispatch]
[Acknowledgement]
Bundles received*: int | Condition*: pick(Good/Damaged) | Driver licence number | Received at*: datetime | Remarks: note
> Driver; Dispatch
# PKG-16 | Proof of delivery register | डिलीवरी प्रमाण रजिस्टर | register | period | area=dispatch size=A4L
[@period]
{Deliveries} data=delivery_proofs cols=*
> Dispatch manager
# PKG-17 | Dispatch discrepancy report | डिस्पैच अंतर रिपोर्ट | sop | dispatch | area=dispatch
[@dispatch]
{Delivery receipts} list=receipts cols=delivered_at,receiver_name,dispatched_bundles,received_bundles,dispatched_kg,received_kg,shortage_kg,damaged_kg
[Discrepancy]
What differs*: note | Found by* | Cause*: note | Action*: note | Customer informed*: yn
> Dispatch; Quality; Sales
# PKG-18 | Daily dispatch reconciliation report | दैनिक डिस्पैच मिलान | mgmt | period | area=dispatch
[@period]
{Dispatches} data=dispatches:dispatch cols=label,customer,vehicle_number,bundles,weight_kg,received_kg,shortage_kg
{Reconciliation} data=reconciliation:dispatch cols=*
> Dispatch manager
`;
export const maintenance = `
# MNT-01 | Machine breakdown intimation slip | मशीन ब्रेकडाउन सूचना पर्ची | form | breakdown | area=breakdown_maintenance trig=breakdown_open size=A5
[@breakdown]
[Report]
Machine stopped*: yn | Safety risk*: yn | Job affected | Informed to* | Informed at*: datetime
> Reported by; Maintenance
# MNT-02 | Maintenance work order | रखरखाव कार्य आदेश | card | work_order | area=breakdown_maintenance trig=work_order_created
[@work_order]
{Parts} list=parts cols=part_code,part_name,unit,quantity_required,current_stock
Used: num
[Work]
Isolation needed*: yn | Work done*: note | Labour: num h =work_order.labour_hours | Outcome =work_order.outcome_note
> Technician; Maintenance in-charge
# MNT-03 | Preventive maintenance checklist | निवारक रखरखाव जाँच सूची | inspect | pm | area=preventive_maintenance trig=pm_due
[@pm]
{#Standard checks}
Machine isolated and locked before work; Guards inspected; Lubrication done; Fasteners tight; Leaks checked; Sensors and limits tested; Abnormal noise or heat checked; Area cleaned
[Result]
Work done =pm.done_note | Parts replaced: note | Ready for use*: yn | Next due: date
> Technician; Supervisor
# MNT-04 | Machine history card | मशीन हिस्ट्री कार्ड | card | machine | area=preventive_maintenance size=A4L
[@machine]
{Breakdowns} list=breakdowns cols=breakdown_date,issue_description,root_cause,action_taken,downtime_minutes,status
{Services} list=services cols=done_date,note,completed_by_name,next_due_date
{Work orders} list=work_orders cols=work_order_number,title,status,completed_at,labour_hours
> Maintenance in-charge
# MNT-05 | Daily machine health inspection | दैनिक मशीन जाँच | inspect | machine | area=preventive_maintenance
[@machine]
{#Health}
Oil level normal; No oil, air or water leaks; Temperature normal; Noise normal; Vibration normal; Guards fitted; Gauges readable; Emergency stop tested; Area clean
[Readings]
Date and shift* | Oil temperature: num °C | Main pressure: num bar | Remarks: note
> Operator; Maintenance
# MNT-06 | Hydraulic system inspection sheet | हाइड्रोलिक जाँच शीट | inspect | machine | area=preventive_maintenance
[@machine]
{Readings} blank=8
Pump or circuit* | Pressure*: num bar | Oil temperature*: num °C | Filter condition*: pick(OK/Change) | Leak*: yn | Remarks
[Oil]
Oil level*: pick(OK/Low) | Oil added: num l | Last oil test on: date
> Technician; Maintenance in-charge
# MNT-07 | Lubrication schedule & record | स्नेहन अनुसूची व रिकॉर्ड | register | machine | area=preventive_maintenance
[@machine]
{Lubrication} blank=12
Point* | Lubricant* | Interval*: num days | Done on*: date | Quantity: num | Done by*
> Technician
# MNT-08 | Electrical panel inspection checklist | विद्युत पैनल जाँच सूची | inspect | machine | area=preventive_maintenance safety
[@machine]
{#Panel}
Isolated and proved dead before opening; Doors and seals intact; No burnt smell or marks; Terminals tight; Cooling fan working; Earthing continuous; Labels readable; No open cable entries; Protection settings unchanged
[Readings]
Highest terminal temperature: num °C | Insulation resistance: num MΩ | Remarks: note
> Electrician; Maintenance in-charge
# MNT-09 | Compressor inspection logbook | कंप्रेसर लॉगबुक | register | machine | area=preventive_maintenance
[@machine]
{Readings} blank=12
Date*: date | Running hours*: num h | Pressure*: num bar | Discharge temperature*: num °C | Oil level*: pick(OK/Low) | Drained*: yn | Checked by*
> Technician
# MNT-10 | Cooling tower inspection sheet | कूलिंग टावर जाँच शीट | inspect | machine | area=preventive_maintenance
[@machine]
[Readings]
Date*: date | Inlet*: num °C | Outlet*: num °C | TDS*: num ppm | pH*: num | Water level*: pick(OK/Low)
{#Tower}
Fan and belt in good condition; Nozzles clear; Fill clean; Basin clean; Float valve working; Dosing done
> Technician; Utility in-charge
# MNT-11 | Furnace maintenance checklist | भट्ठी रखरखाव जाँच सूची | inspect | machine | area=preventive_maintenance safety
[@machine]
{#Furnace}
Furnace cooled and drained; Gas isolated and tested; Refractory free of cracks; Burner cleaned; Flame safety tested; Thermocouples checked; Door and seal in order; Flue clear; Tapping block sound
[Decision]
Fit for use*: yn | Repairs needed: note
> Technician; Foundry supervisor
# MNT-12 | Spare parts requisition slip | स्पेयर पार्ट माँग पर्ची | move | work_order | area=breakdown_maintenance size=A5
[@work_order]
{Parts} list=parts cols=part_code,part_name,unit,quantity_required,current_stock blank=6
Issued: num
> Technician; Store
# MNT-13 | Spare parts consumption register | स्पेयर खपत रजिस्टर | register | period | area=breakdown_maintenance
[@period]
{Consumption} data=spares_used cols=label,part_name,unit,quantity,breakdowns
> Maintenance in-charge
# MNT-14 | Critical spare parts inventory sheet | महत्वपूर्ण स्पेयर सूची | register | none | area=preventive_maintenance
{Critical spares} data=spares:critical cols=label,part_name,machine_type,unit,current_stock,reorder_level,location,position
> Maintenance in-charge; Store
# MNT-15 | Maintenance completion certificate | रखरखाव पूर्णता प्रमाण | form | work_order | area=breakdown_maintenance
[@work_order]
[Completion]
Completed at* =work_order.completed_at | Completed by =@work_order.completed_by | Outcome =work_order.outcome_note | Labour: num h =work_order.labour_hours
{#Handing back}
Tools and loose parts removed; Guards refitted; Locks and tags removed; Trial run done; Leaks checked; Area clean
> Technician; Production supervisor
# MNT-16 | Machine restart authorization | मशीन पुनः चालू अनुमति | approve | breakdown | area=breakdown_maintenance trig=breakdown_resolved safety
[@breakdown]
[Repair]
Cause =breakdown.root_cause | Action taken =breakdown.action_taken | Resolved at =breakdown.resolved_at
{#Before restart}
Repair complete; Guards refitted; Locks and tags removed by their owners; People clear of the machine; Emergency stop tested; Trial run normal
> Maintenance; Production supervisor; Authorised by
# MNT-17 | Breakdown root cause analysis | ब्रेकडाउन मूल कारण विश्लेषण | sop | breakdown | area=breakdown_maintenance
[@breakdown]
[Analysis]
Recorded cause =breakdown.root_cause | Why 1*: note | Why 2*: note | Why 3: note | Root cause*: note | Corrective action*: note | Preventive action*: note | Responsible* | Due*: date
> Maintenance in-charge; Production manager
# MNT-18 | Maintenance shift handover sheet | रखरखाव शिफ्ट हैंडओवर | form | shift | area=breakdown_maintenance
[@shift]
{Open work orders} data=work_orders:open cols=label,machine,title,priority,status
[Handover]
Machines down*: note | Isolation still in place*: note | Spares awaited: note | Work to continue*: note
> Outgoing technician; Incoming technician
# MNT-19 | Annual maintenance planning sheet | वार्षिक रखरखाव योजना | register | period | area=preventive_maintenance size=A4L
[@period]
{Planned maintenance} data=pm cols=label,machine,due_from,due_to,status,done_on,compliance
{Shutdown plan} blank=8
Machine* | Work* | Month* | Duration: num days | Agency
> Maintenance in-charge; Factory manager
# MNT-20 | Equipment modification approval form | उपकरण संशोधन स्वीकृति | approve | machine | area=preventive_maintenance safety
[@machine]
[Modification]
Change proposed*: note | Reason*: note | Safety effect*: note | Load or electrical effect*: note | Drawings updated*: yn | Cost estimate: money INR | Trial plan*: note
> Proposed by; Maintenance; Safety; Factory manager
# MNT-21 | MTBF & MTTR monitoring report | एमटीबीएफ व एमटीटीआर रिपोर्ट | mgmt | period | area=breakdown_maintenance
[@period]
{Reliability} data=reliability cols=*
> Maintenance in-charge; Factory manager
# MNT-22 | Utility consumption monitoring sheet | यूटिलिटी खपत शीट | register | period | area=preventive_maintenance
[@period]
{Consumption} data=energy:source cols=label,energy_type,unit,consumption,production_kg,per_tonne
> Utility in-charge
`;
