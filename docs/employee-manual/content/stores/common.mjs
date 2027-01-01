// Words shared by the chapters of book 6. Every text is [English, Hindi]; **stars** = exactly what the screen shows.
export { confirm, confirmed, none, reason, review } from "../production/common.mjs";
export const S = ["Stores (Inventory manager), Factory manager, Owner, Admin", "स्टोर (Inventory manager), फ़ैक्टरी मैनेजर, मालिक, एडमिन"];
export const SO = ["Stores (Inventory manager), Owner, Admin", "स्टोर (Inventory manager), मालिक, एडमिन"];
export const A = ["Accounts, Owner, Admin", "अकाउंट्स, मालिक, एडमिन"];
export const O = ["Owner and Admin only", "सिर्फ़ मालिक और एडमिन"];
export const date = n => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
