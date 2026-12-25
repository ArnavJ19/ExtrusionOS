// Rupee amounts in Hindi words, in the Indian system (हज़ार, लाख, करोड़).
const BELOW_100 = "शून्य एक दो तीन चार पाँच छह सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे".split(" ");
function whole(n: number): string {
  if (n < 100) return BELOW_100[n];
  for (const [size, name] of [[1e7, "करोड़"], [1e5, "लाख"], [1000, "हज़ार"], [100, "सौ"]] as const) if (n >= size) { const rest = n % size; return `${whole(Math.floor(n / size))} ${name}${rest ? ` ${whole(rest)}` : ""}`; }
  return "";
}
export function numberToHindiWordsINR(amount: number): string {
  if (!Number.isFinite(amount)) return ""; const paise = Math.round(Math.abs(amount) * 100), rupees = Math.floor(paise / 100), rest = paise % 100;
  return `${amount < 0 && paise ? "ऋण " : ""}${whole(rupees)} रुपये${rest ? ` और ${whole(rest)} पैसे` : ""} मात्र`;
}
