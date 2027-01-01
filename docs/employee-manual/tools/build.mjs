// Makes the PDF and the Word copy of a book, in English and Hindi, from the same content file.
// node build.mjs <book> [en|hi] [pdf|docx]     DOCX_PATH must point at a folder where the "docx" package is installed.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
const [bookId, onlyLang, onlyKind] = process.argv.slice(2), book = (await import(`../content/${bookId}.mjs`)).default, shots = `.tmp-manual/shots/${bookId}`;
const OUT = resolve(process.env.MANUAL_OUT ?? "../../employee-manual"); mkdirSync(OUT, { recursive: true }); mkdirSync(".tmp-manual/build", { recursive: true });
const T = { contents: ["Contents", "विषय सूची"], who: ["Who", "कौन करेगा"], when: ["When", "कब"], need: ["You need", "पहले चाहिए"], steps: ["Steps", "स्टेप"], fields: ["What to enter in each box", "हर खाने में क्या भरें"], field: ["Box", "खाना"], enter: ["What to enter", "क्या भरें"], example: ["Example", "उदाहरण"], check: ["Check it worked", "काम हुआ या नहीं, ऐसे जाँचें"], wrong: ["If something goes wrong", "अगर दिक़्क़त आए"], problem: ["What you see", "क्या दिखता है"], todo: ["What to do", "क्या करें"], star: ["A star * means you must fill this box.", "* का मतलब: यह खाना भरना ज़रूरी है।"], ask: ["Ask the owner first if this is switched on at Omalco.", "पहले मालिक से पूछें कि यह सुविधा ओमाल्को में चालू है या नहीं।"], blanks: ["Omalco's own rules: write them here", "ओमाल्को के अपने नियम: यहाँ लिखें"], ref: ["Pages to keep at hand", "हमेशा पास रखने वाले पेज"], messages: ["Error messages and what to do", "गड़बड़ी के संदेश और उनका हल"], message: ["Message on the screen", "स्क्रीन पर संदेश"], meaning: ["Meaning", "मतलब"], daily: ["Daily checklist", "रोज़ की जाँच-सूची"], dailyNote: ["Print this page and keep it at your desk.", "यह पेज प्रिंट करके अपनी मेज़ पर रखें।"], screens: ["Every screen in this book", "इस किताब की सभी स्क्रीन"], screen: ["Screen", "स्क्रीन"], use: ["What it is for", "किस काम की है"], exercise: ["Practice exercise", "अभ्यास"], answers: ["Answers", "जवाब"], glossary: ["Word list", "शब्दों का मतलब"], word: ["Word", "शब्द"], sign: ["Trainer sign-off", "ट्रेनर की पुष्टि"], signNote: ["The trainer watches the employee do each task and signs.", "ट्रेनर कर्मचारी को हर काम करते हुए देखे, फिर साइन करे।"], task: ["Task", "काम"], ok: ["Done without help", "बिना मदद किया"], date: ["Date", "तारीख़"], trainer: ["Trainer", "ट्रेनर"], name: ["Employee's name", "कर्मचारी का नाम"], book: ["Book", "किताब"], edition: ["First draft for checking, December 2026", "जाँच के लिए पहला ड्राफ़्ट, दिसंबर 2026"], madeUp: ["All names, numbers and prices in the pictures are made up.", "तस्वीरों के सभी नाम, नंबर और रेट बनाए हुए हैं, असली नहीं।"] };
const size = file => { const b = readFileSync(file); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

/** The book as a list of plain blocks; both renderers read this. */
function blocks(L) {
  const t = k => T[k][L], x = v => Array.isArray(v) ? v[L] : v, out = [], add = (type, o = {}) => out.push({ type, ...o });
  const table = (head, rows, widths, o = {}) => add("table", { head, rows, widths, ...o });
  book.chapters.forEach((c, ci) => {
    add("h1", { text: `${ci + 1}. ${x(c.title)}` });
    for (const p of c.text ?? []) add("p", { text: x(p) });
    const tables = () => { for (const b of c.tables ?? []) { add("h3", { text: x(b.title) }); table(b.head.map(x), b.rows.map(r => r.map(x)), b.widths); } };
    if (!c.tasks.length || c.tablesFirst) tables();
    c.tasks.forEach((k, ti) => {
      add("h2", { text: `${ci + 1}.${ti + 1} ${x(k.title)}`, id: k.id });
      add("info", { rows: [[t("who"), x(k.who)], [t("when"), x(k.when)], [t("need"), x(k.need)]] });
      if (k.ask) add("note", { text: t("ask") });
      let n = 0;
      (k.parts ?? []).forEach((part, pi) => {
        const hi = `${shots}/${k.id}-${pi + 1}-hi.png`, en = `${shots}/${k.id}-${pi + 1}.png`, src = L && part.hi && existsSync(hi) ? hi : en;
        const steps = part.steps.map(s => [++n, s[L]]);
        if (part.shot !== false) { if (!existsSync(src)) throw Error(`no picture for ${k.id}-${pi + 1}`); const { w, h } = size(src), scale = Math.min(0.0195, 17.4 / w, (part.printH ?? 13.5) / h); add("img", { src, w: w * scale, h: h * scale, alt: x(k.title) }); }
        if (steps.length) add("steps", { steps });
      });
      if (k.fields) { add("h3", { text: k.fieldsTitle ? x(k.fieldsTitle) : t("fields") }); table(k.noReq ? [L ? "प्रकार" : "Kind", t("meaning"), t("example")] : [t("field"), t("enter"), t("example")], k.fields.map(f => [`**${f[0]}${f[4] === 1 ? " *" : ""}**`, f[1 + L], Array.isArray(f[3]) ? f[3][L] : f[3]]), [26, 46, 28]); if (k.fields.some(f => f[4] === 1)) add("small", { text: t("star") }); }
      if (k.check) add("check", { title: t("check"), text: x(k.check) });
      if (k.wrong?.length) { add("h3", { text: t("wrong") }); table([t("problem"), t("todo")], k.wrong.map(w => L ? [w[2], w[3]] : [w[0], w[1]]), [42, 58]); }
    });
    if (c.tasks.length && !c.tablesFirst) tables();
    if (c.blanks) { add("h3", { text: t("blanks") }); add("lines", { rows: c.blanks.map(x) }); }
  });
  add("h1", { text: `${book.chapters.length + 1}. ${t("ref")}` });
  const m = book.chapters.length + 1; let s = 0; const sec = k => `${m}.${++s} ${t(k)}`;
  if (book.messages) { add("h2", { text: sec("messages") }); table([t("message"), t("meaning"), t("todo")], book.messages.map(r => [`**${r[0]}**`, r[L ? 3 : 1], r[L ? 4 : 2]]), [36, 28, 36]); }
  if (book.screens) { add("h2", { text: sec("screens") }); table([t("screen"), t("use")], book.screens.map(r => [`**${r[0]}**`, r[1 + L]]), [36, 64]); }
  if (book.glossary) { add("h2", { text: sec("glossary") }); table([t("word"), t("meaning")], book.glossary.map(r => [`**${r[0]}**`, r[1 + L]]), [30, 70]); }
  if (book.exercise) { add("h2", { text: sec("exercise") }); add("steps", { steps: book.exercise.map((e, i) => [i + 1, e[L]]) }); add("h3", { text: t("answers") }); add("steps", { steps: book.exercise.map((e, i) => [i + 1, e[2 + L]]) }); }
  if (book.daily) { add("h2", { text: sec("daily"), page: true }); add("p", { text: t("dailyNote") }); add("ticks", { rows: book.daily.map(r => r[L]) }); }
  add("h2", { text: sec("sign"), page: true }); add("p", { text: t("signNote") }); add("lines", { rows: [t("name")] });
  table([t("task"), t("ok"), t("date"), t("trainer")], book.chapters.flatMap((c, ci) => c.tasks.map((k, ti) => k.noSign ? null : [`${ci + 1}.${ti + 1} ${x(k.title)}`, "", "", ""]).filter(Boolean)), [52, 16, 14, 18], { blank: true });
  return out;
}
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;"), rich = s => esc(s).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>");
const css = `@page{size:A4;margin:17mm 16mm 17mm}*{box-sizing:border-box}body{font:10.6pt/1.5 "Noto Sans","Noto Sans Devanagari",sans-serif;color:#1c1f24;margin:0}
b{font-weight:700}h1{font-size:19pt;line-height:1.25;margin:0 0 4mm;padding-bottom:2.5mm;border-bottom:1.1mm solid #e8590c;break-before:page;break-after:avoid}h2{font-size:14pt;line-height:1.3;margin:8mm 0 2.5mm;break-after:avoid}h3{font-size:11pt;margin:4.5mm 0 1.6mm;break-after:avoid}h2.page{break-before:page;margin-top:0}
p{margin:0 0 2.6mm}.small{font-size:9pt;color:#555;margin-top:1mm}table{width:100%;border-collapse:collapse;margin:0 0 2mm;font-size:9.6pt;line-height:1.42}th{background:#22262c;color:#fff;text-align:left;font-weight:700}th,td{border:.25mm solid #c9ced6;padding:1.5mm 2.2mm;vertical-align:top;overflow-wrap:anywhere}tr{break-inside:avoid}thead{display:table-header-group}
table.info{margin-bottom:3.5mm}table.info th{background:#fff3ea;color:#8a3405;width:24mm;border-color:#f3c9ab}table.info td{border-color:#f3c9ab}figure{margin:0 0 3mm;text-align:center;break-inside:avoid;break-after:avoid}figure img{border:.3mm solid #b8bec8;border-radius:1.2mm;display:inline-block;vertical-align:top}
.lead{break-inside:avoid;break-after:avoid}ol{list-style:none;margin:0 0 3.5mm;padding:0}ol.keep{break-inside:avoid}li{display:flex;gap:2.6mm;margin:0 0 1.7mm;break-inside:avoid}li i{flex:none;width:6mm;height:6mm;border-radius:50%;background:#e8590c;color:#fff;font:700 9.5pt/6mm "Noto Sans",sans-serif;text-align:center}.check{border-left:1.4mm solid #2b8a3e;background:#eefaf0;padding:2mm 3.2mm;margin:0 0 3mm;break-inside:avoid}.note{border-left:1.4mm solid #1971c2;background:#eaf4fd;padding:2mm 3.2mm;margin:0 0 3mm}
.line{display:flex;gap:4mm;align-items:end;margin:0 0 5mm}.line u{flex:1;border-bottom:.3mm solid #555;text-decoration:none;height:7mm}.tick{display:flex;gap:4mm;font-size:12pt;padding:2.6mm 0;border-bottom:.2mm solid #d5d9e0}.tick i{flex:none;width:6mm;height:6mm;border:.5mm solid #22262c;border-radius:1mm}table.blank td{height:9mm}table.short{break-inside:avoid}
.cover{height:262mm;display:flex;flex-direction:column}.cover img{width:62mm}.cover .no{font-size:15pt;font-weight:700;color:#e8590c;margin-top:62mm}.cover .ti{font-size:37pt;font-weight:700;line-height:1.2;margin:2mm 0 5mm}.cover .su{font-size:14pt;max-width:140mm}.cover .fo{margin-top:auto;font-size:10pt;color:#555;border-top:1.1mm solid #e8590c;padding-top:4mm}
.toc{break-before:page}.toc .ct{font-size:19pt;font-weight:700;margin-bottom:4mm}.toc a{display:flex;gap:2mm;color:inherit;text-decoration:none;line-height:1.35;padding:.75mm 0}.toc a.a{font-weight:700;margin-top:2.2mm}.toc a.b{padding-left:6mm;font-size:9.8pt}.toc s{flex:1;border-bottom:.25mm dotted #888;text-decoration:none;margin-bottom:1mm}`;
const face = (family, dir, sub, w) => `@font-face{font-family:"${family}";font-weight:${w};src:url(data:font/woff2;base64,${readFileSync(`node_modules/@fontsource/${dir}/files/${dir}-${sub}-${w}-normal.woff2`).toString("base64")}) format("woff2");${sub === "latin-ext" ? "unicode-range:U+0100-02AF,U+20A0-20BF" : sub === "devanagari" ? "unicode-range:U+0900-097F,U+200C-200D,U+20B9,U+25CC,U+A8E0-A8FF" : "unicode-range:U+0000-00FF,U+2000-206F,U+2190-2193,U+2212,U+00D7"}}`;
const fonts = () => [400, 700].flatMap(w => [face("Noto Sans", "noto-sans", "latin", w), face("Noto Sans", "noto-sans", "latin-ext", w), face("Noto Sans Devanagari", "noto-sans-devanagari", "devanagari", w)]).join("");
const data = f => `data:image/png;base64,${readFileSync(f).toString("base64")}`;
function html(L, list, pages) {
  const tr = (cells, tag) => `<tr>${cells.map(c => `<${tag}>${rich(c)}</${tag}>`).join("")}</tr>`; let h = 0;
  const lead = list.map((b, i) => { if (b.type !== "h2" || !["info"].includes(list[i + 1]?.type)) return null; let j = i + 1; while (["info", "note"].includes(list[j]?.type)) j++; return list[j]?.type === "img" ? j : j - 1; }), ends = new Set(lead.filter(Boolean));
  const body = list.map((b, i) => (lead[i] ? '<div class="lead">' : "") + ({
    h1: () => `<h1 id="h${h++}">${esc(b.text)}</h1>`, h2: () => `<h2 id="h${h++}" class="${b.page ? "page" : ""}">${esc(b.text)}</h2>`, h3: () => `<h3 role="presentation">${esc(b.text)}</h3>`, p: () => `<p>${rich(b.text)}</p>`, small: () => `<p class="small">${rich(b.text)}</p>`, note: () => `<div class="note">${rich(b.text)}</div>`,
    info: () => `<table class="info">${b.rows.map(r => `<tr><th>${esc(r[0])}</th><td>${rich(r[1])}</td></tr>`).join("")}</table>`, img: () => `<figure><img src="${data(b.src)}" style="width:${b.w.toFixed(2)}cm;height:${b.h.toFixed(2)}cm" alt="${esc(b.alt).replace(/"/g, "")}"></figure>`,
    steps: () => `<ol${b.steps.length <= 7 ? ' class="keep"' : ""}>${b.steps.map(([n, s]) => `<li><i>${n}</i><span>${rich(s)}</span></li>`).join("")}</ol>`, check: () => `<div class="check"><b>${esc(b.title)}:</b> ${rich(b.text)}</div>`,
    table: () => `<table class="${b.blank ? "blank" : b.rows.length <= 9 ? "short" : ""}">${b.widths ? `<colgroup>${b.widths.map(w => `<col style="width:${w}%">`).join("")}</colgroup>` : ""}<thead>${tr(b.head, "th")}</thead><tbody>${b.rows.map(r => tr(r, "td")).join("")}</tbody></table>`,
    lines: () => b.rows.map(r => `<div class="line"><span>${rich(r)}</span><u></u></div>`).join(""), ticks: () => b.rows.map(r => `<div class="tick"><i></i><span>${rich(r)}</span></div>`).join("")
  })[b.type]() + (ends.has(i) ? "</div>" : "")).join("\n");
  const heads = list.filter(b => b.type === "h1" || b.type === "h2");
  return `<!doctype html><html lang="${L ? "hi" : "en"}"><meta charset="utf-8"><title>${esc(book.title[L])}</title><style>${fonts()}${css}</style><div class="cover"><img src="${data("public/brand/omalco-logo.png")}"><div class="no">${T.book[L]} ${book.number}</div><div class="ti">${esc(book.title[L])}</div><div class="su">${esc(book.subtitle[L])}</div><div class="fo">ExtrusionOS, Omalco Extrusion<br>${T.edition[L]}<br>${T.madeUp[L]}</div></div>
<div class="toc"><div class="ct">${T.contents[L]}</div>${heads.map((b, i) => `<a class="${b.type === "h1" ? "a" : "b"}" href="#h${i}"><span>${esc(b.text)}</span><s></s><span>${pages?.[i] ?? "00"}</span></a>`).join("")}</div>${body}`;
}
async function pdf(L, list, file) {
  const browser = await chromium.launch(), page = await browser.newPage(), draft = `.tmp-manual/build/${bookId}-${L}.pdf`;
  const foot = `<div style="font:9px Arial,'Nirmala UI';width:100%;padding:0 16mm;display:flex;justify-content:space-between;color:#555"><span>Omalco Extrusion · ${T.book[L]} ${book.number}: ${esc(book.title[L])}</span><span class="pageNumber"></span></div>`;
  const print = async (pages, path) => { await page.setContent(html(L, list, pages), { waitUntil: "load" }); await page.evaluate(() => document.fonts.ready); await page.pdf({ path, preferCSSPageSize: true, printBackground: true, outline: true, tagged: true, displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: foot }); };
  const toc = path => JSON.parse(execFileSync("python", ["-c", "import sys,json,pymupdf;print(json.dumps([[t[0],t[2]] for t in pymupdf.open(sys.argv[1]).get_toc()]))", path], { encoding: "utf8" })).filter(r => r[0] <= 2).map(r => r[1]);
  await print(null, draft); const pages = toc(draft), want = list.filter(b => /^h[12]$/.test(b.type)).length; if (pages.length !== want) throw Error(`contents: ${pages.length} headings found, ${want} expected`);
  await print(pages, file); if (JSON.stringify(toc(file)) !== JSON.stringify(pages)) throw Error("page numbers moved after the contents were filled"); await browser.close();
}
async function word(L, list, file) {
  const d = createRequire(resolve(process.env.DOCX_PATH, "x.js"))("docx"), font = L ? { ascii: "Nirmala UI", hAnsi: "Nirmala UI", cs: "Nirmala UI", eastAsia: "Nirmala UI" } : { ascii: "Calibri", hAnsi: "Calibri", eastAsia: "Calibri", cs: "Nirmala UI" }, cm = v => Math.round(v * 567), W = cm(17.6);
  const runs = (s, o = {}) => String(s ?? "").split(/(\*\*.+?\*\*)/).filter(Boolean).map(p => { const b = p.startsWith("**"); return new d.TextRun({ text: b ? p.slice(2, -2) : p, bold: b || o.bold, boldComplexScript: b || o.bold, color: o.color, size: o.size, sizeComplexScript: o.size, font }); });
  const P = (s, o = {}) => new d.Paragraph({ children: runs(s, o), spacing: { after: 100, ...o.spacing }, keepNext: o.keepNext, alignment: o.alignment, border: o.border, shading: o.shading, indent: o.indent });
  const line = { style: d.BorderStyle.SINGLE, size: 4, color: "C9CED6" }, borders = { top: line, bottom: line, left: line, right: line };
  const cell = (s, w, o = {}) => new d.TableCell({ width: { size: w, type: d.WidthType.DXA }, borders, margins: { top: 60, bottom: 60, left: 100, right: 100 }, shading: o.fill ? { type: d.ShadingType.CLEAR, fill: o.fill } : undefined, children: [new d.Paragraph({ keepNext: o.keepNext, children: runs(s, { size: 19, ...o }) })] });
  const tbl = (rows, widths) => new d.Table({ width: { size: W, type: d.WidthType.DXA }, columnWidths: widths, layout: d.TableLayoutType.FIXED, rows });
  const spacer = keepNext => new d.Paragraph({ children: [new d.TextRun({ text: "", size: 2 })], keepNext, spacing: { after: 0, line: 90, lineRule: d.LineRuleType.EXACT } });
  const kids = [new d.Paragraph({ children: [new d.ImageRun({ type: "png", data: readFileSync("public/brand/omalco-logo.png"), transformation: (({ w, h }) => ({ width: 230, height: Math.round(230 * h / w) }))(size("public/brand/omalco-logo.png")) })], spacing: { after: 2600 } }),
    P(`${T.book[L]} ${book.number}`, { bold: true, color: "E8590C", size: 30 }), P(book.title[L], { bold: true, size: 72 }), P(book.subtitle[L], { size: 28, spacing: { after: 3600 } }), P("ExtrusionOS, Omalco Extrusion", { color: "555555" }), P(T.edition[L], { color: "555555" }), P(T.madeUp[L], { color: "555555" }),
    new d.Paragraph({ children: runs(T.contents[L], { bold: true, size: 38 }), pageBreakBefore: true, spacing: { after: 160 } }), new d.TableOfContents(T.contents[L], { hyperlink: true, headingStyleRange: "1-2" })];
  for (const b of list) kids.push(...({
    h1: () => [new d.Paragraph({ heading: d.HeadingLevel.HEADING_1, children: runs(b.text), pageBreakBefore: true })], h2: () => [new d.Paragraph({ heading: d.HeadingLevel.HEADING_2, children: runs(b.text), pageBreakBefore: !!b.page })], h3: () => [P(b.text, { bold: true, size: 23, keepNext: true, spacing: { before: 160, after: 60 } })],
    p: () => [P(b.text)], small: () => [P(b.text, { size: 18, color: "555555" })], note: () => [P(b.text, { shading: { type: d.ShadingType.CLEAR, fill: "EAF4FD" }, border: { left: { style: d.BorderStyle.SINGLE, size: 24, color: "1971C2", space: 6 } } })],
    info: () => [tbl(b.rows.map(r => new d.TableRow({ cantSplit: true, children: [cell(r[0], cm(2.8), { bold: true, color: "8A3405", fill: "FFF3EA", keepNext: true }), cell(r[1], W - cm(2.8), { keepNext: true })] })), [cm(2.8), W - cm(2.8)]), spacer(true)],
    img: () => [new d.Paragraph({ alignment: d.AlignmentType.CENTER, keepNext: true, spacing: { after: 120 }, children: [new d.ImageRun({ type: "png", data: readFileSync(b.src), transformation: { width: Math.round(b.w * 37.8), height: Math.round(b.h * 37.8) }, altText: { title: b.alt, description: b.alt, name: b.alt }, outline: { type: "solidFill", solidFillType: "rgb", value: "B8BEC8", width: 6350 } })] })],
    steps: () => b.steps.map(([n, s]) => new d.Paragraph({ indent: { left: 500, hanging: 500 }, tabStops: [{ type: d.TabStopType.LEFT, position: 500 }], spacing: { after: 80 }, children: [new d.TextRun({ text: ` ${n} `, bold: true, color: "FFFFFF", shading: { type: d.ShadingType.CLEAR, fill: "E8590C" }, font }), new d.TextRun({ text: "\t", font }), ...runs(s)] })),
    check: () => [P(`**${b.title}:** ${b.text}`, { spacing: { before: 120, after: 140 }, shading: { type: d.ShadingType.CLEAR, fill: "EEFAF0" }, border: { left: { style: d.BorderStyle.SINGLE, size: 24, color: "2B8A3E", space: 6 } } })],
    table: () => { const w = (b.widths ?? b.head.map(() => 100 / b.head.length)).map(v => Math.round(W * v / 100)); return [tbl([new d.TableRow({ tableHeader: true, cantSplit: true, children: b.head.map((c, i) => cell(c, w[i], { bold: true, color: "FFFFFF", fill: "22262C" })) }), ...b.rows.map(r => new d.TableRow({ cantSplit: true, height: b.blank ? { value: 480, rule: d.HeightRule.ATLEAST } : undefined, children: r.map((c, i) => cell(c, w[i])) }))], w), spacer()]; },
    lines: () => b.rows.map(r => P(`${r}: ${"_".repeat(Math.max(20, 70 - r.length))}`, { spacing: { after: 220 } })), ticks: () => b.rows.map(r => P(`☐  ${r}`, { size: 25, spacing: { after: 220 } }))
  })[b.type]());
  const style = (sz, extra) => ({ run: { font, size: sz, sizeComplexScript: sz, bold: true, boldComplexScript: true, color: "1C1F24" }, paragraph: { keepNext: true, ...extra } });
  const doc = new d.Document({ title: book.title[L], creator: "Omalco Extrusion", features: { updateFields: false }, styles: { default: { document: { run: { font, size: 21, sizeComplexScript: 21 } }, heading1: style(38, { spacing: { after: 160 }, border: { bottom: { style: d.BorderStyle.SINGLE, size: 18, color: "E8590C", space: 4 } } }), heading2: style(28, { spacing: { before: 300, after: 100 } }) } },
    sections: [{ properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: cm(1.7), bottom: cm(1.7), left: cm(1.7), right: cm(1.7) } } }, footers: { default: new d.Footer({ children: [new d.Paragraph({ tabStops: [{ type: d.TabStopType.RIGHT, position: W }], children: [...runs(`Omalco Extrusion · ${T.book[L]} ${book.number}: ${book.title[L]}`, { size: 16, color: "555555" }), new d.TextRun({ children: ["\t", d.PageNumber.CURRENT], size: 16, color: "555555" })] })] }) }, children: kids }] });
  writeFileSync(file, await d.Packer.toBuffer(doc));
}
for (const [L, code, label] of [[0, "en", "English"], [1, "hi", "Hindi"]]) {
  if (onlyLang && onlyLang !== code) continue;
  const list = blocks(L), name = `${OUT}/Book ${String(book.number).padStart(2, "0")} - ${book.title[0]} - ${label}`;
  if (onlyKind !== "docx") await pdf(L, list, `${name}.pdf`);
  if (onlyKind !== "pdf") await word(L, list, `${name}.docx`);
  console.log(`made ${label}: ${list.filter(b => b.type === "img").length} pictures`);
}
