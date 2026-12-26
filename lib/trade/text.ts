// Hindi for the dealer warehouse and counter screens. English is the source; a phrase without Hindi shows in English.
import { HINDI } from "./hindi.ts";
import { HINDI_SOP } from "./hindi-sop.ts";
import { HINDI_BI } from "./bi/hindi.ts";
export type TradeLang = "en" | "hi";
const HI: Record<string, string> = {
  "Scan": "स्कैन करें", "Scan or type the bundle code": "बंडल कोड स्कैन करें या लिखें", "Open": "खोलें", "Scan with camera": "कैमरे से स्कैन", "Close camera": "कैमरा बंद करें", "Section": "सेक्शन", "Length": "लंबाई", "Pieces": "नग", "Quantity": "मात्रा", "Weight": "वज़न", "Weight (kg)": "वज़न (kg)", "Site": "स्थान", "Location": "रैक", "Reason": "कारण", "Note": "टिप्पणी", "Condition": "हालत",
  "Good": "ठीक", "Damaged": "क्षतिग्रस्त", "Available": "उपलब्ध", "Reserved": "आरक्षित", "Free": "खाली", "Original quantity": "मूल मात्रा", "Remaining": "बाकी", "Move": "रैक बदलें", "Move to rack": "रैक में रखें", "Split": "बंडल बाँटें", "Damage": "क्षति दर्ज करें", "Print label": "लेबल छापें", "Cut": "काटें", "Save": "सहेजें", "Submit": "जमा करें", "Cancel": "रद्द करें", "Bundles": "बंडल", "Add bundle": "बंडल जोड़ें",
  "Counted quantity": "गिनी हुई मात्रा", "Record count": "गिनती दर्ज करें", "Submit count": "गिनती जमा करें", "Picked": "निकाला", "Pick": "निकालें", "Stage": "स्टेजिंग में रखें", "Verify line": "लाइन जाँचें", "Accept": "स्वीकार", "Quarantine": "अलग रखें", "Reject": "अस्वीकार", "Decision": "निर्णय", "Customer": "ग्राहक", "Product": "माल", "Total": "कुल", "Payment": "भुगतान", "Cash": "नकद", "Balance": "बाकी रकम", "Post the bill": "बिल बनाएँ", "Hand over": "माल सौंपें", "Checklist": "जाँच सूची", "Received by": "किसने लिया", "Suggested racks": "सुझाए गए रैक", "Add line": "लाइन जोड़ें", "Rate": "दर", "Discount %": "छूट %",
};
/** Checklist lines, by operation and key, as seeded in the database. */
const CHECKS: Record<string, string> = {
  "material_receiving.papers": "कागज़ माल से मिलते हैं", "material_receiving.counted": "हर बंडल गिना", "material_receiving.measured": "लंबाई और फिनिश जाँची", "material_receiving.condition": "माल की हालत देखी", "goods_receipt_approval.reviewed": "अंतर देखे", "goods_receipt_approval.decision": "हर लाइन पर निर्णय लिया",
  "bundle_split.scanned": "मूल बंडल स्कैन किया", "bundle_split.counted": "निकाले नग दो बार गिने", "bundle_merge.same": "सेक्शन, लंबाई और फिनिश एक जैसे", "bundle_merge.old_labels": "पुराने लेबल हटाए", "stock_transfer.loaded": "लादते समय हर बंडल स्कैन किया", "stock_transfer.papers": "चालान ड्राइवर को दिया", "counter_sale.verified": "ग्राहक के साथ सेक्शन, लंबाई और नग जाँचे", "counter_sale.weighed": "किलो की दर पर वज़न किया",
  "material_picking.right_bundle": "बंडल कोड सूची से मिलता है", "material_picking.counted": "नग गिने", "cutting.length": "पहला कट नापा", "cutting.safety": "गार्ड और चश्मा लगाया", "cutting.remnant": "बचा टुकड़ा नापकर लेबल लगाया", "invoice_posting.matches": "निकाला माल बिल से मिलता है", "invoice_posting.tax": "GST विवरण जाँचा", "dispatch.counted": "माल बिल से गिना", "dispatch.receiver": "लेने वाले की पहचान की",
  "customer_return.invoice": "मूल बिल से मिलाया", "customer_return.condition": "आते समय हालत देखी", "supplier_return.reason": "सप्लायर से कारण तय", "supplier_return.counted": "नग और वज़न दर्ज किए", "stock_reconciliation.scanned": "हर बंडल स्कैन किया", "stock_reconciliation.floor": "फर्श और कोनों में खुला माल देखा", "inventory_adjustment.recounted": "बंडल दोबारा गिना", "inventory_adjustment.cause": "कारण जाँचा",
  "damaged_stock.separated": "क्षतिग्रस्त नग अलग किए", "scrap_handling.weighed": "स्क्रैप तौला", "scrap_handling.confirmed": "उपयोगी लंबाई नहीं बची", "end_of_day.cash": "नकद गिना", "end_of_day.upi": "UPI और बैंक मिलाया", "end_of_day.pending": "बाकी काम देखे", "end_of_day.keys": "दुकान बंद की",
};
/** The Hindi of a phrase, or the English when there is none. {name} parts are filled in after the translation, so the word order can differ. */
export const tr = (lang: TradeLang, english: string, vars?: Record<string, unknown>) => {
  const text = lang === "hi" ? HI[english] ?? HINDI[english] ?? HINDI_BI[english] ?? english : english;
  return vars ? text.replace(/\{(\w+)\}/g, (all, k: string) => Object.hasOwn(vars, k) ? (vars[k] === null || vars[k] === undefined || typeof vars[k] === "boolean" ? "" : String(vars[k])) : all) : text;
};
export const checkText = (lang: TradeLang, op: string, key: string, label: string) => { const hindi = lang === "hi" ? CHECKS[`${op}.${key}`] ?? HINDI_SOP[label] : undefined; return hindi ? `${hindi} (${label})` : label; };
