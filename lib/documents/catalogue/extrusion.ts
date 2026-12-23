export const extrusion = `
# EXT-01 | Daily press production schedule | दैनिक प्रेस उत्पादन योजना | register | period | area=press_preparation size=A4L
[@period]
{Schedule} data=schedule cols=label,press,planned_date,shift,order_number,customer,profile,alloy,die,required_billet_count,planned_kg,status
> Planner; Production manager
# EXT-02 | Extrusion production job card | एक्सट्रूज़न जॉब कार्ड | card | job | area=extrusion trig=job_ready size=A4D
[@job]
[Set-up]
Billet diameter: num in =profile.billet_diameter_required_inch | Billets required =job.required_billet_count | Cut length: num m =job.length_per_piece_m | Section weight: num kg/m =profile.section_weight_kg_per_m | Cavities =die.number_of_cavities | Drawing revision =job.drawing_revision | Finish =job.finishing_type | Billet temperature range =profile.billet_temperature_range | Exit temperature range =profile.exit_temperature_range | Packing =job.packing_instruction
{Billets} list=reserved_billets cols=billet_code,source_batch,alloy,billet_length_mm,weight_kg blank=8
{Run record} blank=12
Push*: int | Billet number* | Start: time | Breakthrough: num bar | Ram speed: num mm/s | Exit temperature: num °C | Runout length: num m | Good pieces: int | Rejected pieces: int | Remarks
[Result]
Output*: num kg =calc.output_kg | Scrap: num kg =calc.scrap_kg | Downtime: num min =calc.downtime_minutes | Recovery: num % =calc.recovery_percent
> Press operator; Shift supervisor; Quality
# EXT-03 | Press startup safety checklist | प्रेस स्टार्टअप सुरक्षा जाँच सूची | inspect | shift | area=extrusion trig=shift_start safety
[@shift]
{#Before start}
Guards and covers fitted; Emergency stops tested; Hydraulic oil level and leaks checked; Container and stem clear; Die slide and shear area clear; Billet heater interlock works; Puller path clear; Fire extinguisher in place; Operators wearing PPE; Alarm and lights working
[Decision]
Fit to start*: yn | Defects found: note
> Press operator; Shift supervisor
# EXT-04 | Billet requisition slip | बिलेट माँग पर्ची | move | job | area=press_preparation trig=billet_allocated size=A5
[@job]
[Billet need]
Billets required* =job.required_billet_count | Diameter: num in =profile.billet_diameter_required_inch
{Reserved billets} list=reserved_billets cols=billet_code,source_batch,alloy,billet_length_mm,weight_kg,status blank=8
> Requested by press; Store
# EXT-05 | Billet consumption record | बिलेट खपत रिकॉर्ड | form | job | area=press_preparation
[@job]
{Billets used} list=billets cols=billet_code,source_batch,heat_number,alloy,billet_length_mm,weight_kg,issued_at blank=10
Used: pick(Yes/Returned/Scrapped) | Butt: num kg
[Totals]
Billets =calc.issued_billets | Weight: num kg =calc.issued_kg
> Press operator; Supervisor
# EXT-06 | Die requisition slip | डाई माँग पर्ची | move | die_prep | area=press_preparation trig=die_required size=A5
[@die_prep]
[Need]
Needed at the press by*: datetime | Backer and bolster needed: yn | Remarks: note
> Requested by press; Die shop
# EXT-07 | Die preheating temperature record | डाई प्रीहीट तापमान रिकॉर्ड | form | die_prep | area=press_preparation
[@die_prep]
[Preheat]
Oven =die_prep.oven_reference | Started =die_prep.preheat_started_at | Completed =die_prep.preheat_completed_at | Final temperature: num °C =die_prep.preheat_temperature_c | Soak: num min =die_prep.preheat_soak_minutes
{Readings} blank=8
Time*: time | Oven: num °C | Die*: num °C | Checked by
> Die technician; Press operator
# EXT-08 | Billet heating temperature record | बिलेट हीटिंग तापमान रिकॉर्ड | form | job | area=press_preparation
[@job]
[Limits]
Billet temperature range =profile.billet_temperature_range | Heater zone settings
{Readings} blank=14
Time*: time | Billet number | Zone 1: num °C | Zone 2: num °C | Zone 3: num °C | Billet at press*: num °C | Taper: num °C
> Heater operator; Supervisor
# EXT-09 | Press operating parameter sheet | प्रेस संचालन पैरामीटर शीट | form | job | area=extrusion
[@job]
[Guide values]
Billet temperature =profile.billet_temperature_range | Container temperature =profile.container_temperature_range | Die temperature =profile.die_temperature_range | Ram speed =profile.ram_speed_range | Exit temperature =profile.exit_temperature_range | Puller speed =profile.puller_speed_range
{Actual values} blank=12
Time*: time | Billet: num °C | Container: num °C | Die: num °C | Breakthrough: num bar | Running pressure: num bar | Ram speed*: num mm/s | Exit*: num °C | Puller: num m/min
> Press operator; Supervisor
# EXT-10 | First-piece inspection approval | फर्स्ट पीस जाँच स्वीकृति | approve | job | area=extrusion trig=job_started
[@job]
{Measured dimensions} list=characteristics cols=seq,characteristic,unit,nominal,lower_limit,upper_limit blank=10
Measured*: num | Result*: pick(OK/Not OK)
{#Visual}
No die lines beyond limit; No tearing or pick-up; Straight and free of twist; Weld lines acceptable; Section matches the drawing revision
[Decision]
Instrument used* | Weight per metre*: num kg/m | First piece accepted*: yn | Remarks: note
> Press operator; Quality inspector
# EXT-11 | Extrusion trial report | एक्सट्रूज़न ट्रायल रिपोर्ट | inspect | die_trial | area=die_development
[@die_trial]
[Conditions]
Press =die_trial.trial_press | Billet alloy =die_trial.trial_billet_alloy | Billet temperature: num °C =die_trial.trial_billet_temperature_c | Container temperature: num °C =die_trial.container_temperature_c | Ram speed: num mm/s =die_trial.ram_speed_mm_per_sec | Exit temperature: num °C =die_trial.exit_temperature_c | Quench =die_trial.quench_method
[Result]
Result* =die_trial.trial_result | Dimensions =die_trial.dimensional_status | Surface =die_trial.surface_status | Straightness =die_trial.straightness_result | Output: num kg =die_trial.trial_output_weight_kg | Recovery: num % =die_trial.trial_recovery_percent | Correction needed =die_trial.correction_required | Remarks =die_trial.remarks
> Press supervisor; Die shop; Quality
# EXT-12 | Hourly production monitoring sheet | प्रति घंटा उत्पादन शीट | register | shift | area=extrusion trig=job_running size=A4L
[@shift]
{Hourly record} blank=12
Hour*: time | Job number* | Die | Billets pushed: int | Good pieces: int | Good weight*: num kg | Rejected: num kg | Stop minutes: num min | Stop reason
> Press operator; Shift supervisor
# EXT-13 | In-process dimensional inspection sheet | प्रक्रिया-मध्य माप जाँच शीट | inspect | job | area=extrusion trig=job_started size=A4L
[@job]
{Dimensions} list=characteristics cols=seq,characteristic,unit,nominal,lower_limit,upper_limit blank=10
Check 1*: num | Check 2: num | Check 3: num | Check 4: num | Result*: pick(OK/Not OK)
[Checks]
Instruments used* | Check times*
> Inspector; Supervisor
# EXT-14 | Quenching parameter record | क्वेंचिंग पैरामीटर रिकॉर्ड | form | job | area=extrusion
[@job]
[Method]
Specified quench =profile.quench_method | Method used*: pick(Still air/Forced air/Mist/Water spray/Standing wave)
{Readings} blank=10
Time*: time | Exit: num °C | After quench*: num °C | Fan or pump setting | Water temperature: num °C
> Press operator; Quality
# EXT-15 | Stretching operation record | स्ट्रेचिंग रिकॉर्ड | form | job | area=stretcher
[@job]
[Requirement]
Requirement =profile.stretching_requirement
{Stretching} blank=10
Run*: int | Pieces*: int | Length before: num m | Length after: num m | Stretch*: num % | Twist corrected: yn | Rejected: int
> Stretcher operator; Supervisor
# EXT-16 | Cutting length verification sheet | कटिंग लंबाई जाँच शीट | inspect | job | area=cutting
[@job]
[Cut plan]
Ordered length: num m =job.length_per_piece_m | Tolerance* | Saw used
{Length checks} blank=12
Time*: time | Sample: int | Measured length*: num mm | End squareness: pick(OK/Not OK) | Burr: pick(OK/Not OK) | Pieces cut: int
> Saw operator; Quality
# EXT-17 | Profile rejection recording sheet | प्रोफाइल अस्वीकृति शीट | form | job | area=extrusion
[@job]
{Recorded rejections} list=rejections cols=recorded_date,scrap_type,reason,weight_kg,recorded_by_name
{Rejection details} blank=8
Defect*: pick(Die line/Tearing/Pick-up/Blister/Dimension/Twist/Bend/Handling/Other) | Pieces: int | Weight*: num kg | Cause | Decision: pick(Scrap/Rework/Hold)
> Operator; Quality
# EXT-18 | Extrusion scrap generation sheet | एक्सट्रूज़न स्क्रैप शीट | form | job | area=scrap_remelting
[@job]
{Scrap by category} list=scrap cols=category,alloy,weight_kg,recoverable blank=5
Bin or tag
[Total]
Scrap: num kg =calc.scrap_kg | Sent to foundry on: date | Remarks: note
> Press operator; Store
# EXT-19 | Production downtime register | उत्पादन डाउनटाइम रजिस्टर | register | period | area=extrusion size=A4L
[@period]
{Stops} data=stops:none cols=label,press,reason,job_number,minutes,still_open
{By reason} data=stops:reason cols=label,stops,minutes
> Shift supervisor; Production manager
# EXT-20 | Production deviation authorization | उत्पादन विचलन अनुमति | approve | job | area=extrusion
[@job]
[Deviation]
Requirement not met* : note | Actual condition*: note | Quantity affected*: num kg | Reason*: note | Extra checks needed*: note | Customer approval needed*: yn | Valid until*: datetime
> Requested by; Quality; Production manager
# EXT-21 | Press breakdown report | प्रेस ब्रेकडाउन रिपोर्ट | form | breakdown | area=breakdown_maintenance
[@breakdown]
[Repair]
Cause =breakdown.root_cause | Action taken =breakdown.action_taken | Metal stuck in container: yn | Job affected | Production lost: num kg | Remarks: note
{Parts used} list=parts cols=part_code,part_name,quantity_used,unit
> Press supervisor; Maintenance; Production manager
# EXT-22 | Operator-wise production report | ऑपरेटर-वार उत्पादन रिपोर्ट | mgmt | period | area=extrusion
[@period]
{By operator} data=production:operator cols=label,jobs,output_kg,input_kg,recovery_percent,reject_kg,downtime_min
> Production manager
# EXT-23 | Press shift handover sheet | प्रेस शिफ्ट हैंडओवर शीट | form | shift | area=extrusion trig=shift_closed
[@shift]
{Jobs finished} data=job_list cols=label,profile,die,output_kg,scrap_kg
{Stops} data=stops:none cols=label,reason,minutes
[Condition left]
Job on the press | Die in the press | Billets in the heater: int | Press condition*: pick(Running/Stopped/Breakdown) | Safety points*: note | Pending work*: note
> Outgoing supervisor; Incoming supervisor
# EXT-24 | Extrusion-to-ageing transfer slip | एक्सट्रूज़न से एजिंग ट्रांसफर पर्ची | move | job | area=ageing trig=job_completed size=A5
[@job]
[Transfer]
Output: num kg =calc.output_kg | Rack or trolley* | Pieces*: int | Weight sent*: num kg | Sent at*: datetime | Received weight*: num kg | Difference reason
> Press supervisor; Ageing operator
# EXT-25 | Press shutdown checklist | प्रेस शटडाउन जाँच सूची | inspect | shift | area=extrusion safety
[@shift]
{#Shutdown}
Container empty; Stem retracted; Die removed and returned; Billet heater off or holding; Hydraulic pumps off; Main isolator position confirmed; Runout table clear; Scrap removed and weighed; Area clean; Defects reported to maintenance
> Press operator; Shift supervisor
# EXT-26 | Daily production reconciliation report | दैनिक उत्पादन मिलान रिपोर्ट | mgmt | job | area=extrusion trig=job_completed
[@job]
[Metal balance]
Billets issued* =calc.issued_billets | Input*: num kg =calc.issued_kg | Output*: num kg =calc.output_kg | Scrap: num kg =calc.scrap_kg | Unexplained: num kg =calc.unexplained_kg | Recovery: num % =calc.recovery_percent
{Scrap} list=scrap cols=category,weight_kg,recoverable
{Stops} list=stops cols=reason,starts_at,ends_at,minutes
[Explanation]
Reason for unexplained difference: note
> Shift supervisor; Production manager
# EXT-27 | Die-wise productivity history | डाई-वार उत्पादकता | mgmt | period | area=die_maintenance
[@period]
{Dies} data=die_productivity cols=*
> Production manager
# EXT-28 | Press-wise energy consumption report | प्रेस-वार ऊर्जा रिपोर्ट | mgmt | period | area=extrusion
[@period]
{Shift meters} data=press_meters cols=label,shift_day,shift_name,opening_kwh,closing_kwh,kwh
{By machine} data=energy:machine cols=label,energy_type,unit,consumption,production_kg,per_tonne
> Production manager
# EXT-29 | Production yield analysis sheet | उत्पादन यील्ड विश्लेषण | mgmt | period | area=extrusion
[@period]
{By press} data=production:press cols=label,jobs,input_kg,output_kg,scrap_kg,recovery_percent,jobs_without_input
{By profile} data=production:profile cols=label,jobs,input_kg,output_kg,recovery_percent
{Scrap by category} data=scrap:category cols=label,scrap_kg,recoverable_kg
> Production manager
# EXT-30 | Process parameter validation sheet | प्रक्रिया पैरामीटर सत्यापन | approve | job | area=extrusion
[@job]
{Parameters} blank=10
Parameter* | Unit* | Proposed value* | Observed value* | Instrument | Accepted: yn
[Conclusion]
Validated for future use*: yn | Limits proposed*: note | Trial jobs reviewed*
> Process owner; Quality; Production manager
`;
export const dies = `
# DIE-01 | New die development requisition | नई डाई माँग पत्र | approve | none | area=die_development
[Need]
Customer* | Profile or drawing* | Drawing revision* | Alloy and temper* | Expected weight per metre*: num kg/m | Press*: pick(750 T/1500 T/Other) | Expected monthly quantity: num kg | Cavities: int | Needed by*: date | Die ownership*: pick(Omalco/Customer)
[Commercial]
Die charge agreed: yn | Order or enquiry reference | Remarks: note
> Requested by sales; Technical; Approved by
# DIE-02 | Die drawing approval sheet | डाई ड्राइंग स्वीकृति | approve | die | area=die_development
[@die]
[Drawing]
Drawing revision* =die.drawing_revision | Status =die.drawing_approval_status | Approved by =@die.drawing_approved_by
{#Review}
Section matches the customer drawing; Wall thickness and corner radii feasible; Tongue ratio acceptable; Extrusion ratio suits the press; Bearing lengths reviewed; Shrinkage allowance applied; Backer and bolster support checked
> Die designer; Technical; Customer or sales
# DIE-03 | Die manufacturing order | डाई निर्माण आदेश | form | die | area=die_development
[@die]
[Order]
Manufacturer =die.die_manufacturer | Purchase order =die.purchase_order_reference | Steel grade =die.die_steel_grade | Diameter: num mm =die.die_diameter_mm | Thickness: num mm =die.die_thickness_mm | Delivery required by*: date | Hardness required* | Special instructions: note
> Die shop; Approved by
# DIE-04 | Incoming die inspection report | आवक डाई जाँच रिपोर्ट | inspect | die | area=die_maintenance
[@die]
[Received]
Received on =die.receipt_date | Hardness HRC: num =die.hrc_value | Steel grade =die.die_steel_grade
{Dimensions} blank=8
Dimension* | Drawing value*: num mm | Measured*: num mm | Result*: pick(OK/Not OK)
{#Condition}
Die number engraved; Bearings polished; No cracks or dents; Backer matches; Hardness certificate received
[Decision]
Accepted*: yn | Remarks: note
> Die shop inspector; Quality
# DIE-05 | Die master history card | डाई हिस्ट्री कार्ड | card | die | area=die_maintenance size=A4L
[@die]
[Life]
Completed runs =calc.completed_runs | Output: num kg =calc.output_kg | Trials =calc.trial_count | Corrections =calc.correction_count | Last nitrided =calc.last_nitrided_on | Life target: num t =die.die_life_tons
{Trials} list=trials cols=trial_date,trial_result,dimensional_status,surface_status,trial_press
{Corrections} list=corrections cols=correction_date,correction_type,correction_reason,after_result
{Nitriding} list=nitriding cols=nitriding_cycle_number,nitriding_date,nitriding_vendor,case_depth_mm,next_nitriding_due_date
{Failures} list=failures cols=occurred_at,failure_mode,outcome
{Recent runs} list=runs cols=job_number,machine_name,completed_on,actual_quantity_kg
> Die shop
# DIE-06 | Die issue slip | डाई निर्गम पर्ची | move | die_prep | area=press_preparation trig=die_issued size=A5
[@die_prep]
[Issue]
Issued at* =die_prep.issued_at | Issued by* =@die_prep.issued_by | Temperature: num °C =die_prep.preheat_temperature_c | Backer number | Bolster number | Condition at issue*: pick(Good/Usable with care)
> Die shop; Press operator
# DIE-07 | Die return slip | डाई वापसी पर्ची | move | die_prep | area=press_preparation trig=die_returned size=A5
[@die_prep]
[Return]
Returned at* =die_prep.returned_at | Returned by =@die_prep.returned_by | Condition* =die_prep.return_condition | Pushes run: int | Next step*: pick(Clean/Correct/Nitride/Store/Investigate)
> Press operator; Die shop
# DIE-08 | Die trial evaluation report | डाई ट्रायल मूल्यांकन | inspect | die_trial | area=die_development trig=die_trial
[@die_trial]
[Result]
Result* =die_trial.trial_result | Output quality =die_trial.output_quality | Dimensions =die_trial.dimensional_status | Surface =die_trial.surface_status | Straightness =die_trial.straightness_result | Weight per metre: num kg/m | Recovery: num % =die_trial.trial_recovery_percent | Correction needed =die_trial.correction_required
{Dimensions} blank=8
Dimension* | Nominal*: num mm | Measured*: num mm | Result*: pick(OK/Not OK)
[Decision]
Decision*: pick(Approve/Correct and retry/Reject) | Remarks: note
> Die shop; Quality; Production manager
# DIE-09 | Die correction request | डाई सुधार माँग | form | die | area=die_maintenance
[@die]
[Problem]
Problem seen*: note | Seen on job | Sample attached*: yn | Suggested correction: pick(Bearing/Polish/Weld/Choke/Flow/Other) | Urgency*: pick(Normal/Urgent)
> Requested by; Die shop
# DIE-10 | Die correction history sheet | डाई सुधार इतिहास | register | die | area=die_maintenance size=A4L
[@die]
{Corrections} list=corrections cols=correction_date,correction_type,correction_reason,before_issue,after_result,correction_technician,correction_vendor,result_status
> Die shop
# DIE-11 | Die cleaning checklist | डाई सफाई जाँच सूची | inspect | die | area=press_preparation safety
[@die]
{#Cleaning}
Gloves, apron and face shield worn; Aluminium removed from pockets; Caustic soak complete; Rinsed and neutralised; Dried fully; Bearings inspected; No cracks seen; Die number readable
[Result]
Soak time: num h | Next step*: pick(Store/Correct/Nitride)
> Die technician
# DIE-12 | Caustic cleaning bath monitoring sheet | कास्टिक बाथ निगरानी शीट | register | none | area=press_preparation safety
[Bath]
Tank* | Date*: date
{Readings} blank=12
Time*: time | Concentration*: num % | Temperature*: num °C | Level | Caustic added: num kg | Exhaust working*: yn | Checked by*
> Die technician; Supervisor
# DIE-13 | Die nitriding record | डाई नाइट्राइडिंग रिकॉर्ड | register | die | area=die_maintenance size=A4L
[@die]
{Nitriding} list=nitriding cols=nitriding_cycle_number,nitriding_date,nitriding_vendor,nitriding_temperature_c,nitriding_duration_hours,case_depth_mm,surface_hardness,next_nitriding_due_date,status blank=4
> Die shop; Quality
# DIE-14 | Die preventive maintenance card | डाई रखरखाव कार्ड | card | die | area=die_maintenance
[@die]
[Life]
Output: num kg =calc.output_kg | Last nitrided =calc.last_nitrided_on
{Maintenance} blank=8
Date*: date | Work done*: pick(Clean/Polish/Nitride/Inspect/Repair) | Finding | Done by* | Next due: date
> Die shop
# DIE-15 | Die failure investigation report | डाई विफलता जाँच | sop | die | area=die_maintenance
[@die]
{Failures} list=failures cols=occurred_at,failure_mode,pushes_at_failure,description,outcome
[Investigation]
Failure studied* | Running conditions*: note | Root cause*: note | Corrective action*: note | Preventive action*: note | Repairable*: yn
> Die shop; Quality; Production manager
# DIE-16 | Die life monitoring register | डाई जीवन रजिस्टर | register | none | area=die_maintenance size=A4L
{Dies} data=dies:all cols=label,profile,status,runs,output_kg,die_life_tons,last_used_date,last_nitrided_on
> Die shop
# DIE-17 | Die storage location register | डाई स्थान रजिस्टर | register | none | area=die_maintenance
{Dies} data=dies:all cols=label,profile,customer,status,rack_location,storage_bin
> Die shop
# DIE-18 | Die scrapping authorization | डाई स्क्रैप अनुमति | approve | die | area=die_maintenance
[@die]
[Case]
Completed runs =calc.completed_runs | Output: num kg =calc.output_kg | Corrections =calc.correction_count | Reason for scrapping*: note | Replacement die | Customer consent (customer die): pick(Not needed/Received/Pending) | Customer consent reference
> Die shop; Production manager; Approved by
# DIE-19 | Customer-owned die register | ग्राहक डाई रजिस्टर | register | none | area=die_maintenance size=A4L
{Dies} data=dies:customer_owned cols=label,customer,profile,ownership_type,status,rack_location,output_kg,last_used_date
> Die shop; Sales
# DIE-20 | Die performance evaluation sheet | डाई प्रदर्शन मूल्यांकन | mgmt | period | area=die_maintenance
[@period]
{Performance} data=die_productivity cols=label,profile,runs,output_kg,recovery_percent,reject_kg,downtime_min
> Die shop; Production manager
`;
export const ageing = `
# AGE-01 | Ageing batch loading sheet | एजिंग बैच लोडिंग शीट | form | ageing | area=ageing trig=ageing_created
[@ageing]
{Material loaded} list=inputs cols=job_number,order_number,profile_code,alloy,temper,quantity_kg blank=8
Rack position | Pieces: int
[Load]
Loaded weight*: num kg =calc.loaded_kg | Load note =ageing.load_note | Airflow gap kept*: yn
> Oven operator; Supervisor
# AGE-02 | Oven startup checklist | ओवन स्टार्टअप जाँच सूची | inspect | shift | area=ageing safety
[@shift]
{#Before start}
Door seal in good condition; Fans running; Burner or heater interlock works; Over-temperature cut-out tested; Thermocouples connected; Recorder working; Calibration in date; Area clear
> Oven operator; Supervisor
# AGE-03 | Alloy & temper verification sheet | मिश्रधातु व टेम्पर सत्यापन | inspect | ageing | area=ageing
[@ageing]
{Material} list=inputs cols=job_number,profile_code,alloy,temper,quantity_kg
Marking matches*: yn
[Recipe match]
Recipe temper =recipe.target_temper | All material suits the recipe*: yn
> Oven operator; Quality
# AGE-04 | Ageing cycle authorization | एजिंग साइकल अनुमति | approve | ageing | area=ageing
[@ageing]
[Cycle]
Minimum temperature: num °C =recipe.temp_min_c | Maximum temperature: num °C =recipe.temp_max_c | Minimum soak: num min =recipe.soak_min_minutes | Maximum soak: num min =recipe.soak_max_minutes | Recipe status =recipe.status | Special instruction: note
> Quality; Production manager
# AGE-05 | Time-temperature recording sheet | समय-तापमान रिकॉर्ड शीट | register | ageing | area=ageing
[@ageing]
[Limits]
Minimum: num °C =recipe.temp_min_c | Maximum: num °C =recipe.temp_max_c | Highest reading: num °C =calc.max_temperature_c | Lowest reading: num °C =calc.min_temperature_c
{Readings} list=readings cols=observed_at,temperature_c,instrument_ref,note,recorded_by_name blank=14
> Oven operator; Quality
# AGE-06 | Oven load identification tag | ओवन लोड टैग | tag | ageing | area=ageing trig=ageing_created size=L100x150
[Load]
Batch* =ageing.batch_number | Oven =machine.machine_name | Recipe =recipe.recipe_code | Temper =recipe.target_temper | Weight: num kg =calc.loaded_kg | Started =ageing.started_at | Status =ageing.status
# AGE-07 | Heat treatment deviation report | ताप उपचार विचलन रिपोर्ट | sop | ageing | area=ageing
[@ageing]
[Deviation]
What went out of limit*: note | From*: datetime | To*: datetime | Temperature reached*: num °C | Cause*: note | Decision*: pick(Test and release/Re-age/Reject) | Material held*: yn
> Oven operator; Quality
# AGE-08 | Post-ageing hardness test report | एजिंग बाद कठोरता रिपोर्ट | inspect | ageing | area=quality_inspection trig=ageing_ended
[@ageing]
{Hardness} list=hardness cols=job_number,profile_code,observed_hw,required_min_hw,instrument_reference,passed,recorded_by_name blank=8
[Conclusion]
All samples accepted*: yn | Remarks: note
> Lab technician; Quality
# AGE-09 | Re-ageing authorization form | पुनः एजिंग अनुमति | approve | ageing | area=ageing
[@ageing]
[Request]
Weight to re-age: num kg =calc.retreat_kg | Hardness found*: num HW | Reason*: note | New cycle* | Times aged already*: int
> Quality; Production manager
# AGE-10 | Ageing batch release sheet | एजिंग बैच रिलीज़ शीट | approve | ageing | area=ageing trig=ageing_ended
[@ageing]
[Result]
Loaded: num kg =calc.loaded_kg | Accepted: num kg =calc.accepted_kg | Rejected: num kg =calc.rejected_kg | To re-age: num kg =calc.retreat_kg | Not decided: num kg =calc.open_kg | Reviewed by =@ageing.reviewed_by
{Material} list=inputs cols=job_number,profile_code,quantity_kg,accepted_kg,rejected_kg,retreat_kg
[Release]
Hardness report* | Released for*: pick(Packing/Finishing/Hold)
> Quality; Production supervisor
# AGE-11 | Oven calibration register | ओवन कैलिब्रेशन रजिस्टर | register | none | area=ageing
{Instruments} data=instruments cols=label,name,location,checked_on,valid_until,result,certificate_ref,calibration
{Oven survey} blank=6
Oven* | Date*: date | Setpoint*: num °C | Highest*: num °C | Lowest*: num °C | Uniformity*: pick(OK/Not OK) | Agency
> Quality
# AGE-12 | Ageing-to-quality transfer slip | एजिंग से क्वालिटी ट्रांसफर पर्ची | move | ageing | area=ageing size=A5
[@ageing]
{Material} list=inputs cols=job_number,profile_code,quantity_kg blank=5
Pieces: int
[Transfer]
Handed over at*: datetime | Location*
> Oven operator; Quality
`;
