// Format: see lib/documents/parse.ts. One document per '#' header.
export const foundry = `
# FND-01 | Scrap purchase requisition | स्क्रैप खरीद माँग पत्र | approve | scrap_request | area=procurement trig=scrap_request
[Requirement]
Request number* =scrap_request.request_number | Scrap type =scrap_type.name | Alloy =scrap_request.alloy | Quantity* : num kg =scrap_request.quantity_kg | Required by* =scrap_request.required_by | Purpose =scrap_request.purpose | Requested by =@scrap_request.requested_by | Requested on =scrap_request.requested_at
[Commercial check]
Stock on hand checked*: yn | Suggested supplier | Target rate: money INR/kg | Remarks: note
> Requested by; Foundry manager; Approved by
# FND-02 | Scrap receiving inspection sheet | स्क्रैप प्राप्ति जाँच पत्र | inspect | scrap_receipt | area=scrap_receiving trig=scrap_receipt
[@scrap_receipt]
[Inspection]
Quality accepted =scrap_receipt.quality_ok | Rejected weight: num kg =scrap_receipt.rejected_kg | Rejection reason =scrap_receipt.rejection_reason | Inspection notes =scrap_receipt.inspection_notes | Inspected at =scrap_receipt.inspected_at | Processing needed: pick(None/Shearing/Baling/Drying/Decoating) | Moisture seen*: yn | Oil or paint*: pick(None/Light/Heavy)
{Photographs and papers} list=files cols=kind,file_name,uploaded_at,uploaded_by_name
> Receiver; Quality inspector; Foundry supervisor
# FND-03 | Weighbridge verification slip | धर्मकाँटा सत्यापन पर्ची | move | scrap_receipt | area=scrap_receiving size=A5
[Vehicle]
Receipt number* =scrap_receipt.receipt_number | Vehicle number* =scrap_receipt.vehicle_number | Challan number =scrap_receipt.challan_number | Weighbridge slip* =scrap_receipt.weighbridge_reference | Supplier =vendor.vendor_name
[Weight]
Gross*: num kg =scrap_receipt.gross_kg | Tare*: num kg =scrap_receipt.tare_kg | Net*: num kg =scrap_receipt.net_kg | Challan weight*: num kg | Difference: num kg
> Weighbridge operator; Driver; Receiver
# FND-04 | Scrap contamination inspection checklist | स्क्रैप मिलावट जाँच सूची | inspect | scrap_receipt | area=scrap_receiving
[@scrap_receipt]
{#Contamination}
No sealed containers or cylinders; No water, ice or wet scrap; No oil, grease or cutting fluid; No iron, steel or attachments; No zinc, lead or copper pieces; No magnesium alloy; No plastic, rubber or wood; No explosive or military scrap; No radioactive marking; Lot is one alloy as declared
[Result]
Contamination estimate: num % | Action*: pick(Accept/Sort and accept/Reject) | Remarks: note
> Inspector; Foundry supervisor
# FND-05 | Scrap acceptance/rejection form | स्क्रैप स्वीकृति/अस्वीकृति प्रपत्र | approve | scrap_receipt | area=scrap_receiving
[@scrap_receipt]
[Decision]
Accepted weight*: num kg =scrap_receipt.accepted_kg | Rejected weight: num kg =scrap_receipt.rejected_kg | Rejection scope =scrap_receipt.rejection_scope | Rejection reason =scrap_receipt.rejection_reason | Accepted lot =lot.scrap_number | Completed by =@scrap_receipt.completed_by | Completed at =scrap_receipt.completed_at
[Rejected material]
Returned on the same vehicle: yn | Return gate pass | Supplier informed: yn | Remarks: note
> Inspector; Foundry manager
# FND-06 | Scrap segregation & identification tag | स्क्रैप पहचान टैग | tag | scrap_receipt | area=scrap_receiving trig=scrap_accepted size=L100x150
[Lot]
Lot* =lot.scrap_number | Alloy =lot.alloy | Type =scrap_type.name | Weight: num kg =lot.weight_kg | Bin =lot.bin_label | Received =lot.received_date | Receipt =scrap_receipt.receipt_number
# FND-07 | Scrap charging authorization slip | स्क्रैप चार्जिंग अनुमति पर्ची | approve | heat | area=melting_degassing size=A5
[@heat]
{Lots authorised} list=charge cols=source_label,scrap_number,alloy,charge_kg blank=6
Moisture checked: yn
{#Before charging}
Scrap dry and preheated; Lot tags match the list; Correct alloy group; No sealed items
> Foundry supervisor; Authorised by
# FND-08 | Furnace charging sheet | भट्ठी चार्जिंग शीट | form | heat | area=melting_degassing
[@heat]
[Charge]
Total charged*: num kg =calc.charged_kg | Charging started: datetime | Charging finished: datetime | Heel left in furnace: num kg | Furnace temperature at start: num °C
{Charge lines} list=charge cols=source_label,scrap_number,scrap_category,alloy,charge_kg,weight_reference blank=10
> Charging operator; Foundry supervisor
# FND-09 | Melt batch manufacturing card | मेल्ट बैच निर्माण कार्ड | card | heat | area=melting_degassing trig=heat_created size=A4D
[@heat]
[Melt]
Charged: num kg =calc.charged_kg | Chemistry result =calc.last_chemistry_result | Melt-down complete: datetime | Tapping temperature: num °C | Holding time: num min
{Charge} list=charge cols=source_label,scrap_number,alloy,charge_kg blank=6
{Chemistry} list=chemistry cols=sample_stage,si,mg,fe,cu,mn,cr,zn,ti,result blank=3
{Treatment} list=treatment cols=treatment,value,unit,reference,recorded_at blank=4
[Casting result]
Good billets =calc.good_billet_count | Rejected billets =calc.rejected_billet_count | Good weight: num kg =calc.good_kg | Dross: num kg =calc.dross_kg | Melt loss: num kg =calc.melt_loss_kg | Recovery: num % =calc.recovery_percent
> Melter; Casting operator; Foundry supervisor; Quality
# FND-10 | Alloy addition calculation sheet | मिश्रधातु मिलान गणना शीट | form | heat | area=melting_degassing
[@heat]
{Chemistry before addition} list=chemistry cols=sample_stage,si,mg,fe,cu,mn,cr,zn,ti,result
{Additions} blank=8
Element*: pick(Si/Mg/Cu/Mn/Cr/Ti/Fe/Other) | Target*: num % | Actual*: num % | Melt weight*: num kg | Master alloy | Element in master alloy: num % | Expected recovery: num % | Addition*: num kg | Added at: time
> Calculated by; Checked by quality
# FND-11 | Spectrometer analysis report | स्पेक्ट्रोमीटर विश्लेषण रिपोर्ट | inspect | heat | area=melting_degassing
[@heat]
{Results %} list=chemistry cols=sample_stage,spectrometer_reference,si,mg,fe,cu,mn,cr,zn,ti,result,tested_at,tested_by_name,approved_by_name blank=4
[Conclusion]
Meets the alloy specification*: yn | Remarks: note
> Spectrometer operator; Quality
# FND-12 | Melt chemistry correction sheet | मेल्ट रसायन सुधार शीट | form | heat | area=melting_degassing
[@heat]
{Chemistry history} list=chemistry cols=sample_stage,si,mg,fe,cu,mn,result,notes
{Corrections} blank=5
Element out of range* | Found*: num % | Limit* | Correction made* | Quantity: num kg | Time*: time | Retest reference
[Outcome]
Retest passed*: yn | Remarks: note
> Melter; Quality
# FND-13 | Furnace temperature logbook | भट्ठी तापमान लॉगबुक | register | heat | area=melting_degassing
[@heat]
{Temperature readings} blank=16
Time*: time | Furnace chamber: num °C | Metal*: num °C | Setpoint: num °C | Burner: pick(High/Low/Off) | Thermocouple | Remarks
> Furnace operator; Shift in-charge
# FND-14 | Degassing & fluxing record | डीगैसिंग व फ्लक्सिंग रिकॉर्ड | form | heat | area=melting_degassing
[@heat]
{Treatment recorded} list=treatment cols=treatment,value,unit,reference,recorded_at,recorded_by_name blank=4
[Degassing]
Gas: pick(Argon/Nitrogen/Tablet) | Gas flow: num l/min | Rotor speed: num rpm | Duration*: num min | Metal temperature*: num °C | Dross skimmed: num kg | Density index: num %
> Operator; Foundry supervisor
# FND-15 | Casting parameter recording sheet | कास्टिंग पैरामीटर शीट | form | heat | area=casting
[@heat]
[Casting setup]
Mould table | Billet diameter: num in =heat.billet_diameter_inch | Cast start*: time | Cast end*: time | Mould lubrication: yn | Grain refiner rate: num kg/t
{Casting readings} blank=10
Time*: time | Cast length: num mm | Casting speed*: num mm/min | Metal temperature*: num °C | Water flow*: num m³/h | Water temperature: num °C | Remarks
> Casting operator; Foundry supervisor
# FND-16 | Billet casting inspection report | बिलेट कास्टिंग जाँच रिपोर्ट | inspect | heat | area=casting trig=heat_cast
[@heat]
[Result]
Planned billets =calc.planned_billet_count | Good billets* =calc.good_billet_count | Rejected billets =calc.rejected_billet_count | Reject reason =calc.reject_reason
{Billets} list=billets cols=billet_code,billet_length_mm,weight_kg,status,rejected_reason blank=12
Surface: pick(OK/Lap/Crack/Bleed) | Straight: yn
{#Macro inspection}
No centre cracks; No surface tears or laps; No bleeding; Diameter within limit; Cut ends square; Macro etch sample accepted
> Quality inspector; Foundry supervisor
# FND-17 | Billet homogenization cycle record | बिलेट होमोजनाइज़ेशन रिकॉर्ड | form | heat | area=homogenization
[@heat]
[Cycle]
Loaded weight: num kg =calc.homog_loaded_kg | Started =calc.homog_started_at | Ended =calc.homog_ended_at | Status =calc.homog_status | Chart reference =calc.homog_reference | Soak temperature*: num °C | Soak time*: num h | Cooling method: pick(Air/Forced air/Water mist)
{Temperature readings} list=homogenising cols=observed_at,temperature_c,reference blank=12
> Furnace operator; Quality
# FND-18 | Billet batch identification tag | बिलेट बैच पहचान टैग | tag | heat | area=billet_release trig=heat_ready size=L100x150
[Billets]
Batch* =heat.batch_number | Heat =heat.heat_number | Alloy* =heat.alloy | Temper =heat.temper | Diameter: num in =heat.billet_diameter_inch | Length: num mm =heat.billet_length_mm | Good billets =calc.good_billet_count | Cast on =heat.production_date
# FND-19 | Billet release authorization | बिलेट रिलीज़ अनुमति | approve | heat | area=homogenization trig=heat_ready
[@heat]
[Evidence]
Chemistry result* =calc.last_chemistry_result | Good billets =calc.good_billet_count | Good weight: num kg =calc.good_kg | Homogenising status =calc.homog_status | Casting inspection document* | Restrictions on use: note
{Chemistry} list=chemistry cols=sample_stage,si,mg,fe,cu,mn,cr,zn,ti,result
[Release]
Release for*: pick(All presses/Trial only/Restricted) | Remarks: note
> Quality; Foundry manager
# FND-20 | Billet transfer challan | बिलेट ट्रांसफर चालान | move | job | area=billet_release trig=billet_issued size=A5
[@job]
{Billets transferred} list=billets cols=billet_code,source_batch,alloy,billet_length_mm,weight_kg,issued_at blank=8
[Totals]
Billets =calc.issued_billets | Weight: num kg =calc.issued_kg
> Issued by store; Received by press
# FND-21 | Dross generation & recovery register | ड्रॉस रजिस्टर | register | period | area=melting_degassing
[@period]
{Dross by heat} data=heats:heat cols=label,charged_kg,dross_kg,melt_loss_kg,recovery_percent
Dross disposal: pick(Stored/Recovered/Sold)
> Foundry supervisor
# FND-22 | Metal recovery & melt loss report | धातु रिकवरी व हानि रिपोर्ट | mgmt | period | area=melting_degassing
[@period]
{Recovery by heat} data=heats:heat cols=label,charged_kg,good_kg,reject_kg,dross_kg,melt_loss_kg,unexplained_kg,recovery_percent,heats_without_result
{Reconciliation} data=reconciliation:foundry cols=*
> Foundry manager
# FND-23 | Furnace fuel consumption register | भट्ठी ईंधन रजिस्टर | register | period | area=melting_degassing
[@period]
{Fuel} data=energy:day cols=label,energy_type,unit,consumption,production_kg,per_tonne
> Foundry supervisor
# FND-24 | Foundry shift handover sheet | फाउंड्री शिफ्ट हैंडओवर शीट | form | shift | area=melting_degassing trig=shift_closed
[@shift]
{Heats in the shift} data=heats:heat cols=label,charged_kg,good_billets,rejected_billets
[Condition left]
Furnace status*: pick(Holding/Melting/Empty/Breakdown) | Metal in furnace: num kg | Metal temperature: num °C | Open safety points: note | Pending work*: note | Tools and dies handed over: yn
> Outgoing in-charge; Incoming in-charge
# FND-25 | Daily foundry production report | दैनिक फाउंड्री उत्पादन रिपोर्ट | mgmt | period | area=melting_degassing
[@period]
{Heats} data=heats:heat cols=*
{Chemistry} data=chemistry:test cols=label,alloy,passed,borderline,failed
{Scrap received} data=scrap_receipts:receipt cols=label,supplier,net_kg,accepted_kg,rejected_kg
> Foundry manager
`;
