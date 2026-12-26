export const hr = `
# HR-01 | Manpower requisition form | जनशक्ति माँग प्रपत्र | approve | none | area=safety
[Need]
Department* | Role* | People*: int | Shift*: pick(Day/Night/Rotating) | Needed from*: date | Reason*: pick(New work/Replacement/Leave cover) | Skill needed*: note
> Department head; Approved by
# HR-02 | Employee joining checklist | कर्मचारी ज्वाइनिंग सूची | inspect | employee | area=safety
[@employee]
{#Joining}
Identity proof verified; Address proof verified; Bank details received; PF and ESI details received; Medical fitness received; Emergency contact recorded; Safety induction done; PPE issued; ID card issued; Login created if needed
> Employee; HR
# HR-03 | Employee induction record | प्रेरण रिकॉर्ड | form | employee | area=safety
[@employee]
{#Topics}
Company and plant layout; Safety rules and emergency exits; Molten metal and hot surface hazards; Lockout and tagout; PPE use; Quality basics; Attendance and leave; Who to report to
[Result]
Induction date*: date | Understood*: yn
> Employee; Trainer
# HR-04 | Employee training record | प्रशिक्षण रिकॉर्ड | form | none | area=safety
[Training]
Topic* | Trainer* | Date*: date | Duration*: num h | Procedure followed
{Attendance} blank=16
Employee* | Department | Understood*: yn | Score: num
> Trainer; Department head
# HR-05 | Operator competency assessment | ऑपरेटर योग्यता मूल्यांकन | inspect | employee | area=safety
[@employee]
{Granted competencies} list=competencies cols=code,name,level,granted_at,granted_by_name,expires_at
{Assessment} blank=8
Task* | Theory*: num % | Practical*: num % | Result*: pick(Competent/Needs training)
> Assessor; Department head
# HR-06 | Machine operation authorization card | मशीन संचालन अनुमति कार्ड | tag | employee | area=safety safety size=L85x54
[Operator]
Name* =employee.full_name | Department =employee.department
~ Valid only with current competency in ExtrusionOS. Scan to check.
# HR-07 | Shift allocation sheet | शिफ्ट आवंटन शीट | register | none | area=safety size=A4L
[Plan]
Department* | Week starting*: date
{Allocation} blank=16
Employee* | Machine or area* | Mon | Tue | Wed | Thu | Fri | Sat | Sun
> Supervisor; Department head
# HR-08 | Overtime authorization form | ओवरटाइम अनुमति | approve | none | area=safety
[Overtime]
Date*: date | Department* | Reason*: note
{Employees} blank=8
Employee* | From*: time | To*: time | Hours*: num h | Agreed*: yn
> Supervisor; Department head
# HR-09 | Leave application form | छुट्टी आवेदन | approve | employee | area=safety size=A5
[@employee]
[Leave]
From*: date | To*: date | Days*: num | Kind*: pick(Casual/Sick/Earned/Unpaid) | Reason*: note | Work covered by*
> Employee; Department head
# HR-10 | Employee gate pass | कर्मचारी गेट पास | move | employee | area=safety size=A5
[@employee]
[Pass]
Date*: date | Out*: time | Expected in*: time | Purpose*: pick(Official/Personal/Medical) | Actual in: time
> Employee; Supervisor; Security
# HR-11 | Disciplinary incident report | अनुशासनात्मक घटना रिपोर्ट | form | employee | area=safety
[@employee]
[Incident]
Date and time*: datetime | Place* | What happened*: note | Witnesses: note | Employee statement*: note
> Reported by; Department head; HR
# HR-12 | Employee warning notice | चेतावनी सूचना | approve | employee | area=safety
[@employee]
[Notice]
Level*: pick(First/Second/Final) | Reason*: note | Improvement expected*: note | Review on*: date
> HR; Employee
# HR-13 | Employee grievance form | शिकायत प्रपत्र | form | none | area=safety
[Grievance]
Name (optional) | Department | Subject* | Details*: note | Help wanted*: note | Reply given: note | Reply date: date
> Employee; HR
# HR-14 | Employee performance evaluation | प्रदर्शन मूल्यांकन | form | employee | area=safety
[@employee]
[Review]
Period* | Quality of work*: int | Quantity of work*: int | Safety*: int | Attendance*: int | Teamwork*: int | Strengths*: note | To improve*: note | Employee remarks: note
~ Score each item from 1 (poor) to 5 (excellent).
> Department head; Employee; HR
# HR-15 | Departmental responsibility acknowledgement | ज़िम्मेदारी स्वीकृति | form | employee | area=safety
[@employee]
[Responsibility]
Responsibilities*: note | Procedures given*: note | Reports to* | Accepted*: yn
> Employee; Department head
# HR-16 | Employee transfer and handover form | स्थानांतरण व हैंडओवर | form | employee | area=safety
[@employee]
[Transfer]
From department* | To department* | From date*: date | Work handed over*: note | Tools and keys returned*: yn | Taken over by*
> Employee; Taking over; Department head
# HR-17 | Employee exit clearance checklist | निकास मंज़ूरी सूची | inspect | employee | area=safety
[@employee]
{#Clearance}
Tools returned; PPE returned; Keys and ID card returned; Advances settled; Work handed over; Login disabled; Company papers returned; Final dues calculated
> Employee; Department head; Accounts; HR
# HR-18 | Contractor manpower attendance register | ठेकेदार उपस्थिति रजिस्टर | register | none | area=safety size=A4L
[Contractor]
Contractor* | Date*: date | Work order
{Attendance} blank=20
Name* | Skill* | In*: time | Out: time | Hours: num h | Safety induction*: yn
> Contractor; Supervisor
# HR-19 | Employee skill matrix | कौशल मैट्रिक्स | register | none | area=safety size=A4L
{Skills} data=skills cols=*
> Department head
# HR-20 | Training effectiveness evaluation | प्रशिक्षण प्रभाव मूल्यांकन | form | none | area=safety
[Evaluation]
Training* | Employee* | Trained on*: date | Checked on*: date | Before: num % | After*: num % | Applied at work*: yn | More training needed*: yn | Remarks: note
> Supervisor
`;
export const safety = `
# EHS-01 | Daily workplace safety checklist | दैनिक सुरक्षा जाँच सूची | inspect | shift | area=safety safety
[@shift]
{#Workplace}
Walkways clear; Floor dry and free of oil; Guards in place; Emergency exits clear; Fire extinguishers accessible; First-aid box complete; Lighting enough; PPE worn by all; Hot metal areas marked; Loose wires absent
[Result]
Points to correct: note | Corrected by: date
> Supervisor; Safety
# EHS-02 | PPE issue & acknowledgement register | पीपीई निर्गम रजिस्टर | register | period | area=safety
[@period]
{Issues} data=ppe cols=*
Received signature
> Store; Safety
# EHS-03 | Hot work permit | हॉट वर्क परमिट | approve | permit | area=safety safety
[@permit]
{#Hot work}
Area cleared of combustibles for 11 m; Fire extinguisher at the place; Fire watch named; Gas cylinders upright and secured; Hoses and arrestors checked; Drains covered; Sparks contained; Area watched for 60 minutes after work
> Requested by; Safety; Issued by; Accepted by
# EHS-04 | Electrical work permit | विद्युत कार्य परमिट | approve | permit | area=safety safety
[@permit]
{#Electrical work}
Supply isolated; Lock and tag fitted; Proved dead with a tested tester; Earthing applied; Insulated tools used; Adjacent live parts screened; Second person present; Correct arc and shock PPE worn
> Requested by; Electrical in-charge; Issued by; Accepted by
# EHS-05 | Confined space entry permit | सीमित स्थान प्रवेश परमिट | approve | permit | area=safety safety
[@permit]
[Gas test]
Oxygen*: num % | Flammable gas*: num % LEL | Carbon monoxide*: num ppm | Tested at*: datetime | Tested by*
{#Entry}
All lines isolated and blanked; Space ventilated; Attendant at the entry; Rescue equipment ready; Communication agreed; Low-voltage lighting; Harness and lifeline worn; Retest interval agreed
> Requested by; Safety; Issued by; Accepted by
# EHS-06 | Work-at-height permit | ऊँचाई पर कार्य परमिट | approve | permit | area=safety safety
[@permit]
{#Work at height}
Scaffold inspected and tagged; Ladder sound and tied; Full-body harness worn; Anchor point checked; Area below barricaded; Tools tied; Fragile roof boards used; Weather suitable
> Requested by; Safety; Issued by; Accepted by
# EHS-07 | Lockout/tagout authorization | लोटो अनुमति | approve | permit | area=safety safety
[@permit]
{Isolation points} blank=8
Energy*: pick(Electrical/Hydraulic/Pneumatic/Gas/Thermal/Gravity) | Point* | Lock number* | Locked by* | Tested zero energy*: yn | Unlocked at: time
{#Lockout}
Everyone affected informed; Stored energy released; Each worker has a personal lock; Try-start done
> Maintenance; Production; Safety
# EHS-08 | General permit to work | सामान्य कार्य परमिट | approve | permit | area=safety safety
[@permit]
{#Preparation}
Job explained to all workers; Hazards identified; Isolation complete; PPE decided and worn; Area barricaded; Emergency contact known
> Requested by; Safety; Issued by; Accepted by
# EHS-09 | Job safety analysis sheet | कार्य सुरक्षा विश्लेषण | form | none | area=safety safety
[Job]
Job* | Place* | Team* : note | Date*: date
{Steps} blank=10
Step* | Hazard* | Control* | Responsible*
> Prepared by; Supervisor; Safety
# EHS-10 | Hazard Identification & Risk Assessment | जोखिम पहचान व मूल्यांकन | form | none | area=safety safety size=A4L
[Scope]
Department* | Activity* | Date*: date
{Risks} blank=10
Hazard* | Who may be hurt* | Likelihood*: int | Severity*: int | Risk before*: int | Control* | Risk after*: int | Responsible*
~ Likelihood and severity scales must follow the approved company risk matrix.
> Prepared by; Department head; Safety
# EHS-11 | Near-miss reporting form | नियर-मिस रिपोर्ट | form | incident | area=safety
[@incident]
[Report]
What could have happened*: note | Suggestion: note
> Reported by; Safety
# EHS-12 | Accident & incident report | दुर्घटना रिपोर्ट | sop | incident | area=safety trig=incident_reported
[@incident]
[Investigation]
Root cause =incident.root_cause | Cause group =incident.root_cause_category | Investigated by =@incident.investigated_by | Closure =incident.closure_note
[Injury]
Treatment given: note | Days lost: num | Authority informed: pick(Not required/Yes/Pending) | Corrective action*: note
> Supervisor; Safety; Factory manager
# EHS-13 | Unsafe act observation card | असुरक्षित कार्य कार्ड | form | none | area=safety size=A5
[Observation]
Date*: datetime | Place* | What was seen*: note | Told the person*: yn | Agreed action*: note
> Observer
# EHS-14 | Unsafe condition reporting card | असुरक्षित स्थिति कार्ड | form | none | area=safety size=A5
[Condition]
Date*: datetime | Place* | Condition*: note | Risk*: pick(Low/Medium/High) | Made safe now*: yn | Corrected on: date
> Reported by; Safety
# EHS-15 | Emergency evacuation drill report | आपात निकासी अभ्यास रिपोर्ट | form | none | area=safety
[Drill]
Date*: datetime | Scenario* | People in plant*: int | People counted*: int | Time to assemble*: num min | Alarm heard everywhere*: yn | Problems found*: note | Actions*: note
> Safety; Factory manager
# EHS-16 | Fire extinguisher inspection register | अग्निशामक जाँच रजिस्टर | register | none | area=safety safety
{Extinguishers} blank=16
Number* | Place* | Type*: pick(ABC/CO2/Class D/Foam/Water) | Pressure*: pick(OK/Low) | Seal intact*: yn | Refill due*: date | Checked on*: date
> Safety
# EHS-17 | Crane & lifting equipment checklist | क्रेन व लिफ्टिंग जाँच सूची | inspect | machine | area=safety safety
[@machine]
{#Lifting}
Test certificate in date; Hook and latch sound; Wire rope or chain free of damage; Upper limit switch works; Brakes hold; Pendant and emergency stop work; Safe load marked; Slings tagged and sound; Operator authorised
[Decision]
Fit for use*: yn | Defects: note
> Operator; Maintenance
# EHS-18 | Forklift pre-operation checklist | फोर्कलिफ्ट जाँच सूची | inspect | machine | area=safety safety
[@machine]
{#Forklift}
Brakes work; Steering free; Horn and lights work; Reverse alarm works; Forks sound; Mast chain sound; Tyres good; No oil or fuel leak; Seat belt works; Operator authorised
[Decision]
Fit for use*: yn | Defects: note
> Operator; Supervisor
# EHS-19 | Contractor safety clearance | ठेकेदार सुरक्षा मंज़ूरी | approve | none | area=safety safety
[Contractor]
Contractor* | Work* | From*: date | To*: date | Workers*: int
{#Clearance}
Insurance valid; Safety induction done; Method statement reviewed; Tools and equipment inspected; PPE available; Site supervisor named; Permits explained
> Contractor; Safety; Factory manager
# EHS-20 | Hazardous waste generation register | खतरनाक अपशिष्ट रजिस्टर | register | none | area=safety
{Waste} blank=14
Date*: date | Waste*: pick(Dross/Caustic sludge/Used oil/Oily rags/ETP sludge/Other) | Quantity*: num kg | Stored at* | Sent to | Manifest number | Sent on: date
> Department; Safety
# EHS-21 | Chemical handling inspection sheet | रसायन जाँच शीट | inspect | none | area=safety safety
[Chemical]
Chemical* | Place* | Date*: date | Quantity: num kg
{#Handling}
Safety data sheet available; Container labelled; Secondary containment in place; Eye wash and shower working; Correct PPE used; Incompatible chemicals apart; Spill kit ready; Exhaust working
> Department; Safety
# EHS-22 | Toolbox talk attendance sheet | टूलबॉक्स टॉक उपस्थिति | register | none | area=safety
[Talk]
Topic* | Given by* | Date*: datetime | Department* | Main points*: note
{Attendance} blank=20
Name* | Department | Signature
> Supervisor
# EHS-23 | Safety corrective action report | सुरक्षा सुधार रिपोर्ट | sop | incident | area=safety
[@incident]
{Actions} blank=6
Action* | Responsible* | Due*: date | Done on: date | Checked by
> Safety; Factory manager
# EHS-24 | Environmental monitoring register | पर्यावरण निगरानी रजिस्टर | register | none | area=safety
{Monitoring} blank=12
Date*: date | Point* | Parameter*: pick(Stack/Ambient air/Noise/Effluent pH/Effluent TDS/Other) | Result*: num | Unit* | Limit | Report number | Agency
> Safety
# EHS-25 | Monthly safety performance report | मासिक सुरक्षा रिपोर्ट | mgmt | period | area=safety
[@period]
{By kind} data=incidents:kind cols=label,incidents,lost_time,still_open
{Incidents} data=incidents:incident cols=label,severity,area,occurred_on
{Permits} data=permits cols=label,permit_type,area,status
> Safety; Factory manager
`;
export const security = `
# SEC-01 | Visitor entry register | आगंतुक रजिस्टर | register | period | area=safety
[@period]
{Visitors} data=gate:visitor cols=name,purpose,entered_at,exited_at,entered_by
{Handwritten entries} blank=10
Name* | Company | To meet* | In*: time | Out: time | ID checked*: yn
> Security
# SEC-02 | Incoming material gate register | आवक गेट रजिस्टर | register | period | area=procurement size=A4L
[@period]
{Gate entries} data=gate:vehicle cols=label,name,purpose,po_number,entered_at,exited_at
{Material} data=receipts cols=label,receipt_date,po_number,supplier,description,received_quantity,unit
> Security; Store
# SEC-03 | Outgoing material gate register | जावक गेट रजिस्टर | register | period | area=dispatch size=A4L
[@period]
{Gate exits} data=gate_out cols=*
> Security; Dispatch
# SEC-04 | Vehicle entry & exit register | वाहन प्रवेश-निकास रजिस्टर | register | period | area=dispatch size=A4L
[@period]
{Vehicles} data=gate:vehicle cols=*
> Security
# SEC-05 | Returnable gate pass | वापसी योग्य गेट पास | move | gate_pass | area=warehouse_movement size=A5
[Pass]
Pass* =gate_pass.pass_number | Item* =gate_pass.item_label | Serial =gate_pass.serial_ref | Quantity* =gate_pass.quantity | Given to =gate_pass.custodian_name | Purpose =gate_pass.purpose | Return by =gate_pass.due_date | Left at =gate_pass.departed_at | Status =gate_pass.status
{Returns} list=returns cols=quantity,condition,note,recorded_at,received_by_name
> Issued by; Security; Received by
# SEC-06 | Non-returnable gate pass | अवापसी गेट पास | move | none | area=warehouse_movement size=A5
[Pass]
Material* | Quantity* | Unit* | Sent to* | Reason*: note | Vehicle | Bill or challan* | Left at: datetime
> Department; Authorised by; Security
# SEC-07 | Contractor entry authorization | ठेकेदार प्रवेश अनुमति | approve | none | area=safety
[Contractor]
Contractor* | Work* | From*: date | To*: date | Safety clearance number*
{Workers} blank=10
Name* | ID number checked*: yn | Skill
> Department; Safety; Security
# SEC-08 | Security shift handover register | सुरक्षा शिफ्ट हैंडओवर | register | shift | area=safety
[@shift]
{Vehicles today} data=gate:vehicle cols=label,purpose,entered_at,exited_at
[Handover]
Vehicles inside*: int | Visitors inside*: int | Keys handed over*: yn | Unusual events: note
> Outgoing guard; Incoming guard
# SEC-09 | Security incident report | सुरक्षा घटना रिपोर्ट | sop | none | area=safety
[Incident]
Date*: datetime | Place* | What happened*: note | People involved: note | Loss or damage: note | Police informed*: yn | Action taken*: note
> Guard; Security in-charge; Factory manager
# SEC-10 | Gate pass reconciliation report | गेट पास मिलान रिपोर्ट | mgmt | none | area=warehouse_movement size=A4L
{Open passes} data=gate_passes cols=*
> Security; Store
`;
export const management = `
# MGT-01 | Daily departmental review sheet | दैनिक विभागीय समीक्षा | mgmt | period | area=period_closure
[@period]
{Plant figures} data=plant_summary cols=*
[Review]
Main problems*: note | Actions today*: note | Help needed: note
> Department head; Factory manager
# MGT-02 | Morning production meeting record | सुबह की बैठक रिकॉर्ड | form | period | area=period_closure
[@period]
{Plant figures} data=plant_summary cols=*
{Points} blank=10
Point* | Department* | Action* | Responsible* | Due*: date
> Chair; Recorded by
# MGT-03 | Management meeting minutes | प्रबंधन बैठक कार्यवृत्त | form | none | area=period_closure
[Meeting]
Date*: datetime | Chair* | Present*: note | Absent: note | Agenda*: note
{Decisions} blank=10
Decision* | Responsible* | Due*: date | Status: pick(Open/Done)
> Chair; Recorded by
# MGT-04 | Action item & responsibility tracker | कार्य सूची | register | none | area=period_closure size=A4L
{Open actions} data=actions:all cols=*
> Factory manager
# MGT-05 | Departmental KPI review sheet | विभागीय केपीआई समीक्षा | mgmt | period | area=period_closure
[@period]
{Production} data=production:month cols=label,output_kg,recovery_percent,attainment_percent,reject_kg,downtime_min
{Quality} data=inspections:press cols=label,inspections,first_pass_percent
{Dispatch} data=dispatches:day cols=label,dispatches,weight_kg,on_time_percent
[Review]
Below target*: note | Action*: note
> Department head; Factory manager
# MGT-06 | Internal audit checklist | आंतरिक ऑडिट सूची | inspect | none | area=period_closure
[Audit]
Department* | Auditor* | Date*: date | Scope*: note
{Questions} blank=14
Requirement* | Evidence seen* | Result*: pick(Conforms/Observation/Non-conformance) | Remarks
> Auditor; Department head
# MGT-07 | SOP compliance audit sheet | एसओपी अनुपालन ऑडिट | inspect | period | area=period_closure
[@period]
{SOP runs} data=sop:procedure cols=*
{Checked at the workplace} blank=10
Procedure* | Step checked* | Followed*: pick(Yes/Partly/No) | Evidence*
> Auditor; Department head
# MGT-08 | Delegation of authority matrix | अधिकार प्रत्यायोजन | approve | none | area=period_closure
{Authority} blank=16
Decision* | Limit | Approver* | Backup* | From*: date | Until: date
~ Digital approval limits are set in Settings, Authority. This document records the signed delegation.
> Prepared by; Owner
# MGT-09 | Management exception approval | प्रबंधन अपवाद स्वीकृति | approve | none | area=period_closure
[Exception]
Rule or procedure* | Reference* | Exception asked*: note | Risk*: note | Reason*: note | Valid until*: date
> Requested by; Department head; Approved by
# MGT-10 | Interdepartmental escalation form | विभागीय एस्केलेशन | form | none | area=period_closure
[Escalation]
From department* | To department* | Matter*: note | First raised on*: date | Effect on production or customer*: note | Decision needed by*: datetime | Decision: note
> Raised by; Department head; Factory manager
# MGT-11 | Process change authorization | प्रक्रिया परिवर्तन अनुमति | approve | none | area=period_closure
[Change]
Process* | Present method*: note | New method*: note | Reason*: note | Risk to quality or safety*: note | Trial result*: note | Procedures to update*: note | Start on*: date
> Proposed by; Quality; Safety; Approved by
# MGT-12 | Document revision request | दस्तावेज़ संशोधन अनुरोध | approve | none | area=period_closure
[Request]
Document code* | Present revision* | Change asked*: note | Reason*: note | Forms already in use affected*: yn
> Requested by; Document controller; Approved by
# MGT-13 | Controlled document distribution register | नियंत्रित दस्तावेज़ वितरण | register | none | area=period_closure
{Copies} blank=16
Document code* | Revision* | Copy number*: int | Issued to* | Issued on*: date | Old copy returned*: yn
> Document controller
# MGT-14 | Business risk register | व्यावसायिक जोखिम रजिस्टर | register | none | area=period_closure size=A4L
{Risks} blank=12
Risk* | Area* | Likelihood*: pick(Low/Medium/High) | Effect*: pick(Low/Medium/High) | Control* | Owner* | Review on*: date
> Factory manager; Owner
# MGT-15 | Continuous improvement proposal | निरंतर सुधार प्रस्ताव | form | none | area=period_closure
[Proposal]
Proposed by* | Department* | Problem*: note | Idea*: note | Expected gain*: note | Cost: money INR | Decision: pick(Try/Accept/Decline)
> Proposed by; Department head
# MGT-16 | Monthly management review report | मासिक प्रबंधन समीक्षा | mgmt | period | area=period_closure
[@period]
{Plant figures} data=plant_summary cols=*
{Production by press} data=production:press cols=label,jobs,output_kg,recovery_percent
{Foundry} data=heats:month cols=label,charged_kg,good_kg,recovery_percent
{Non-conformances} data=ncrs:status cols=label,ncrs,rejected_qty,average_days
{Safety} data=incidents:kind cols=label,incidents,lost_time
[Decisions]
Decisions: note
> Factory manager; Owner
`;
