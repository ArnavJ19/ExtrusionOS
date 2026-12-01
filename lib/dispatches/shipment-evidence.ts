import { z } from "zod";

export const shipmentKinds = {
  load_photo: "Loaded vehicle photo",
  lorry_receipt: "Lorry receipt copy",
  test_certificate: "Test certificate",
  eway_bill: "E-way bill PDF",
};
export const shipmentEvidenceKind = z.enum(["load_photo","lorry_receipt","test_certificate","eway_bill"]);
export const SHIPMENT_EVIDENCE_BUCKET = "shipment-evidence";
export const SHIPMENT_EVIDENCE_MAX_BYTES = 4 * 1024 * 1024;

export function shipmentEvidenceMime(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if ([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a].every((byte,index) => bytes[index] === byte)) return "image/png";
  if ([0x25,0x50,0x44,0x46,0x2d].every((byte,index) => bytes[index] === byte)) return "application/pdf";
  return null;
}
