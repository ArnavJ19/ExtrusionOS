import type { Station } from "../floor/shop-floor.ts";

type StationStep = { en: string; hi: string };

export const stationGuides: Record<Station, readonly StationStep[]> = {
  press: [
    { en: "Identify yourself on the shared tablet and scan the press label. Match the job number to the current shift's press list.", hi: "साझा टैबलेट पर अपनी पहचान दर्ज करें और प्रेस का लेबल स्कैन करें। जॉब नंबर को मौजूदा शिफ्ट की प्रेस सूची से मिलाएँ।" },
    { en: "In Start work, confirm the job and approved die before recording billet pushes or a changeover.", hi: "काम शुरू करें में बिलेट पुश या डाई बदलने की एंट्री से पहले जॉब और मंज़ूर डाई की पुष्टि करें।" },
    { en: "Record any stop on the job and use Call for help to notify the team responsible.", hi: "जॉब पर रुकावट दर्ज करें और संबंधित टीम के लिए मदद बुलाएँ बटन दबाएँ।" },
  ],
  saw: [
    { en: "Match the material and job number before opening the job in Start work.", hi: "काम शुरू करें में जॉब खोलने से पहले सामग्री और जॉब नंबर मिलाएँ।" },
    { en: "Read the specified cut length and piece count from the job. Record actual output and losses against the same job.", hi: "जॉब पर दी गई कट लंबाई और पीस की संख्या देखें। उसी जॉब पर असली उत्पादन और नुकसान दर्ज करें।" },
    { en: "If the material, drawing or job disagrees, pause and call for help.", hi: "सामग्री, ड्रॉइंग या जॉब में अंतर हो तो रुकें और मदद बुलाएँ।" },
  ],
  ageing: [
    { en: "Match the batch and job before selecting the approved ageing instructions.", hi: "मंज़ूर एजिंग निर्देश चुनने से पहले बैच और जॉब मिलाएँ।" },
    { en: "Record the actual batch and oven times where the job requests them.", hi: "जॉब में जहाँ पूछा जाए, वहाँ असली बैच और ओवन का समय दर्ज करें।" },
    { en: "Report a different cycle or unreadable batch label before handing the lot to QC.", hi: "अलग साइकल या अस्पष्ट बैच लेबल की सूचना लॉट को QC को देने से पहले दें।" },
  ],
  qc_bench: [
    { en: "Open the pending inspection and match the sample to its job or bundle.", hi: "लंबित जाँच खोलें और नमूने को उसके जॉब या बंडल से मिलाएँ।" },
    { en: "Check the applicable limits and record the measured results with their units.", hi: "लागू सीमाएँ देखें और असली माप उसकी इकाई के साथ दर्ज करें।" },
    { en: "Keep failed or uncertain material on hold and record the issue in the inspection workflow.", hi: "फेल या संदिग्ध सामग्री को होल्ड पर रखें और जाँच के वर्कफ़्लो में समस्या दर्ज करें।" },
  ],
  packing: [
    { en: "Open the correct packing task and match the order line and approved stock.", hi: "सही पैकिंग टास्क खोलें और ऑर्डर लाइन तथा मंज़ूर स्टॉक मिलाएँ।" },
    { en: "Weigh the bundle, record the pieces and weight, and check the printed label against the physical bundle.", hi: "बंडल तौलें, पीस और वजन दर्ज करें और छपा लेबल असली बंडल से मिलाएँ।" },
    { en: "Check the sync queue before handing the bundle to Dispatch.", hi: "बंडल डिस्पैच को देने से पहले सिंक की कतार देखें।" },
  ],
  gate: [
    { en: "Open the dispatch and match the vehicle, driver details and approved manifest.", hi: "डिस्पैच खोलें और गाड़ी, ड्राइवर का विवरण तथा मंज़ूर मैनिफ़ेस्ट मिलाएँ।" },
    { en: "Scan each loaded bundle against the manifest and check the recorded weighbridge evidence.", hi: "लोड किए गए हर बंडल को मैनिफ़ेस्ट से मिलाकर स्कैन करें और दर्ज काँटा पर्ची देखें।" },
    { en: "Use the online gate release only after the required checks show complete.", hi: "ज़रूरी जाँच पूरी दिखने पर ही ऑनलाइन गेट रिलीज़ करें।" },
  ],
  furnace: [
    { en: "Open the heat and check that its charge lots match the approved charge instructions.", hi: "हीट खोलें और चार्ज लॉट को मंज़ूर चार्ज निर्देशों से मिलाएँ।" },
    { en: "Record actual charge and cast weights, and match the sample to the heat number.", hi: "चार्ज और कास्ट का असली वजन दर्ज करें और नमूने को हीट नंबर से मिलाएँ।" },
    { en: "Follow the daily safety check and confirm the required chemistry approval before releasing material.", hi: "दैनिक सुरक्षा जाँच करें और सामग्री रिलीज़ से पहले ज़रूरी केमिस्ट्री मंज़ूरी की पुष्टि करें।" },
  ],
  stores: [
    { en: "Match the item, owner, lot and bin before recording a receipt, issue or transfer.", hi: "रसीद, इश्यू या ट्रांसफ़र दर्ज करने से पहले आइटम, मालिक, लॉट और बिन मिलाएँ।" },
    { en: "Use the measured quantity and record any difference against the same stock record.", hi: "मापी गई मात्रा का उपयोग करें और अंतर उसी स्टॉक रिकॉर्ड पर दर्ज करें।" },
    { en: "Report any unlabelled lot or count discrepancy before moving the stock.", hi: "बिना लेबल वाले लॉट या गिनती में अंतर की सूचना स्टॉक हटाने से पहले दें।" },
  ],
};

export const stationGuideCheck: StationStep = {
  en: "At handover, check pending uploads and tell the next operator about any open holds, calls or discrepancies.",
  hi: "शिफ्ट बदलते समय बाकी अपलोड देखें और अगले ऑपरेटर को खुले होल्ड, मदद की कॉल या अंतर के बारे में बताएँ।",
};
