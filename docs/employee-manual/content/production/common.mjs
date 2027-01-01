// Words shared by all chapters of book 3. Every text is [English, Hindi]; **stars** = exactly what the screen shows.
export const PM = ["Production manager, Factory manager, Owner, Admin", "प्रोडक्शन मैनेजर, फ़ैक्टरी मैनेजर, मालिक, एडमिन"];
export const P = ["Production manager, Owner, Admin", "प्रोडक्शन मैनेजर, मालिक, एडमिन"];
export const ALL = ["Operator, Production manager, Factory manager, Owner, Admin", "ऑपरेटर, प्रोडक्शन मैनेजर, फ़ैक्टरी मैनेजर, मालिक, एडमिन"];
export const OP = ["Press operator (Production login)", "प्रेस ऑपरेटर (Production लॉगिन)"];
export const O = ["Owner and Admin only", "सिर्फ़ मालिक और एडमिन"];
export const none = ["Nothing.", "कुछ नहीं।"];
/** Second half of every form that is reviewed first (book 1, chapter 8): it is really confirmed on the demo factory. */
export const confirm = { shot: false, do: ["click b:Review this action", "wait 2200", "click b:Confirm reviewed action", "wait 2500", "expect Action confirmed"], steps: [["Read the box **Review before confirming**. If it is right, press **Confirm reviewed action**.", "**Review before confirming** (पक्का करने से पहले जाँचें) बॉक्स पढ़ें। सही हो तो **Confirm reviewed action** (पक्का करें) दबाएँ।"]] };
export const review = ["Press **Review this action**. Nothing is saved yet.", "**Review this action** (जाँचें) दबाएँ। अभी कुछ सेव नहीं हुआ।", "b:Review this action"];
export const confirmed = ["The box says **Action confirmed**.", "बॉक्स में **Action confirmed** (काम पक्का हुआ) लिखा आता है।"];
export const reason = ["Reason or supporting evidence", "Why, and what proves it.", "क्यों, और उसका सबूत क्या है।"];
