import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, expect } from "@playwright/test";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { documentVerificationLink } from "../lib/pdf/verification.ts";

const local = value => {
  const url = new URL(value);
  assert.match(url.hostname, /^(127\.0\.0\.1|localhost)$/, "Use the disposable local stack.");
  return url.origin;
};
const base = local(process.env.EOS_DISPATCH_BASE ?? "http://127.0.0.1:36891");
const api = local(process.env.EOS_DISPATCH_SUPABASE_URL ?? "http://127.0.0.1:55890");
const key = process.env.EOS_DISPATCH_PUBLISHABLE_KEY;
assert(key, "Set the disposable local Supabase publishable key.");
const anonymous = createClient(api,key,{ auth:{ persistSession:false, autoRefreshToken:false } });
const ids = n => `92000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const dispatch = ids(45);
const output = "docs/evidence/FS_DISPATCH_DELIVERY";
const evidencePath = `/api/dispatch-evidence/${dispatch}`;
mkdirSync(output, { recursive:true });
const browser = await chromium.launch({ headless:true });

async function signIn(role) {
  const cookies = new Map();
  const client = createServerClient(api,key,{ cookies:{
    getAll:() => [...cookies.values()],
    setAll:changes => changes.forEach(cookie => cookies.set(cookie.name,cookie)),
  } });
  const { error } = await client.auth.signInWithPassword({ email:`trace-${role}@example.test`, password:"QualitySynthetic2026!" });
  assert.equal(error,null);
  const context = await browser.newContext({ viewport:{ width:1440,height:980 }, timezoneId:"Asia/Kolkata" });
  await context.addCookies([...cookies.values()].filter(cookie => cookie.value).map(({name,value}) => ({name,value,url:base})));
  return { client,context };
}

try {
  const owner = await signIn("owner");
  const other = await signIn("other");
  const viewer = await signIn("viewer");
  const current = await owner.client.rpc("fs_gate_register",{p_command:"list",p_payload:{search:"DSP-042"}});
  assert.equal(current.error,null);
  if (current.data.total_count === 0) {
    const arrival = await owner.client.rpc("fs_gate_register",{p_command:"arrive",p_payload:{
      kind:"vehicle",name:"Demo driver",purpose:"Outbound aluminium bundles",vehicle:"MH12AB4242",dispatch_id:dispatch,
    }});
    assert.equal(arrival.error,null);
  }
  for (const [client, allowed] of [[other.client,true],[viewer.client,false],[anonymous,false]]) {
    const list = await client.rpc("fs_gate_register",{p_command:"list",p_payload:{search:"DSP-042"}});
    if (allowed) {
      assert.equal(list.error,null);
      assert.equal(list.data.total_count,0);
    } else {
      assert(list.error,"The gate register requires a permitted signed-in role.");
    }
  }
  console.log("Verified signed-in gate register, role checks, and company isolation.");

  const prior = await owner.client.from("shipment_evidence").select("id,storage_path").eq("dispatch_id",dispatch).eq("kind","load_photo");
  assert.equal(prior.error,null);
  let id = prior.data[0]?.id;
  if (!id) {
    const image = await owner.context.newPage();
    await image.setContent('<main style="padding:32px;font:18px system-ui"><h1>Loaded vehicle evidence</h1><p>MH12AB4242</p><p>Synthetic local verification image</p></main>');
    const png = await image.screenshot();
    await image.close();
    const upload = await owner.context.request.post(base+evidencePath,{multipart:{
      kind:"load_photo",file:{name:"loaded-vehicle.png",mimeType:"image/png",buffer:png},
    }});
    assert.equal(upload.status(),201,await upload.text());
    id = (await upload.json()).id;
  }
  const file = await owner.client.from("shipment_evidence").select("storage_path").eq("id",id).single();
  assert.equal(file.error,null);
  const path = `${evidencePath}?file=${id}`;
  const download = await owner.context.request.get(base+path);
  assert.equal(download.status(),200);
  assert.equal(download.headers()["content-type"],"image/png");
  assert.equal((await other.context.request.get(base+path)).status(),404);
  assert.equal((await viewer.context.request.get(base+path)).status(),404);
  assert((await anonymous.storage.from("shipment-evidence").download(file.data.storage_path)).error);
  assert((await other.client.storage.from("shipment-evidence").download(file.data.storage_path)).error);
  console.log("Verified private upload and download, plus signed-in cross-company and anonymous denial.");

  const corrupt = await owner.context.request.post(base+evidencePath,{multipart:{
    kind:"lorry_receipt",file:{name:"bad.pdf",mimeType:"application/pdf",buffer:Buffer.from("%PDF-1.7 unreadable")},
  }});
  assert.equal(corrupt.status(),400,await corrupt.text());
  const lr = await PDFDocument.create();
  lr.addPage().drawText("Synthetic LR receipt - local dispatch verification");
  const lrBytes = Buffer.from(await lr.save());
  const priorLr = await owner.client.from("shipment_evidence").select("id").eq("dispatch_id",dispatch).eq("kind","lorry_receipt");
  assert.equal(priorLr.error,null);
  if (!priorLr.data.length) {
    const upload = await owner.context.request.post(base+evidencePath,{multipart:{
      kind:"lorry_receipt",file:{name:"lr-042.pdf",mimeType:"application/pdf",buffer:lrBytes},
    }});
    assert.equal(upload.status(),201,await upload.text());
  }
  const packetUrl = `/api/pdf/shipment/${dispatch}`;
  const packing = await owner.context.request.get(base+packetUrl+"?document=packing-list",{timeout:180000});
  assert.equal(packing.status(),200,await packing.text());
  assert.equal((await PDFDocument.load(await packing.body())).getPageCount(),1);
  const packet = await owner.context.request.get(base+packetUrl,{timeout:180000});
  assert.equal(packet.status(),200,await packet.text());
  const packetBytes = await packet.body();
  const pageCount = (await PDFDocument.load(packetBytes)).getPageCount();
  assert(pageCount >= 5,"Expected challan, packing list, invoice, approved test certificate and LR.");
  if (process.env.EOS_DISPATCH_PACKET) writeFileSync(process.env.EOS_DISPATCH_PACKET,packetBytes);
  if (process.env.EOS_DISPATCH_PACKING) writeFileSync(process.env.EOS_DISPATCH_PACKING,await packing.body());
  console.log(`Verified the shipment pack (${pageCount} pages).`);

  const page = await owner.context.newPage();
  await page.goto(base+`/dispatches/${dispatch}`,{waitUntil:"domcontentloaded",timeout:180000});
  await expect(page.getByRole("link",{name:"Print shipment documents"})).toBeVisible({timeout:60000});
  const card = page.locator("#shipment-evidence");
  await expect(card.getByRole("link",{name:"Lorry receipt"})).toBeVisible();
  await card.screenshot({path:`${output}/06-signed-in-shipment-evidence.png`,animations:"disabled"});

  const link = documentVerificationLink(["challan",ids(1),dispatch,1]);
  assert(link,"Set the same local CUSTOMER_DOCUMENT_ORIGIN and CUSTOMER_DOCUMENT_SECRET as the app.");
  const publicPage = await browser.newPage({viewport:{width:750,height:550}});
  await publicPage.goto(base+new URL(link).pathname,{waitUntil:"domcontentloaded",timeout:180000});
  await expect(publicPage.getByText("Issued record verified")).toBeVisible({timeout:60000});
  await expect(publicPage.getByText("DSP-042",{exact:true})).toBeVisible();
  assert(!(await publicPage.locator("body").innerText()).includes("Sahyadri"),"Public verification exposed the customer.");
  await publicPage.screenshot({path:`${output}/07-public-document-verification.png`,animations:"disabled"});
  console.log("Verified the real shipment page and public document verification in Chromium.");

  const gate = await owner.context.newPage();
  await gate.goto(base+"/dispatches/gate",{waitUntil:"domcontentloaded",timeout:180000});
  await expect(gate.getByRole("button",{name:/^Waiting to leave \(/})).toBeVisible({timeout:60000});
  if (!current.data.rows[0]?.exited_at) {
    const card = gate.locator("article").filter({hasText:"DSP-042"});
    const document = card.getByLabel("Invoice or delivery challan number");
    const plate = card.getByLabel("Number plate for DSP-042");
    await expect(plate).toBeVisible({timeout:60000});
    await plate.fill("MH12AB4242");
    const foreign = documentVerificationLink(["invoice",ids(9),ids(48),1]);
    assert(foreign);
    await document.fill(foreign);
    await card.getByRole("button",{name:"Vehicle out"}).click();
    await expect(card.getByRole("alert").filter({hasText:"Scan the issued invoice or delivery challan for this dispatch."})).toBeVisible();
    const issued = documentVerificationLink(["invoice",ids(1),ids(48),1]);
    assert(issued);
    await document.fill(issued);
    await card.getByRole("button",{name:"Vehicle out"}).click();
    await expect(gate.getByRole("status").filter({hasText:"Vehicle MH12AB4242 left with dispatch DSP-042."})).toBeVisible();
  }
  await gate.getByRole("button",{name:"Gate register",exact:true}).click();
  await expect(gate.getByRole("link",{name:"DSP-042"})).toBeVisible({timeout:30000});
  const visit = await owner.client.rpc("fs_gate_register",{p_command:"list",p_payload:{search:"DSP-042"}});
  assert.equal(visit.error,null);
  assert(visit.data.rows[0]?.exited_at,"The gate release must close the linked arrival.");
  if (!current.data.rows[0]?.exited_at) {
    await gate.screenshot({path:`${output}/09-signed-in-gate-qr.png`,animations:"disabled"});
  }
  console.log("Verified the recorded invoice QR release and the linked vehicle visit.");
} finally {
  await browser.close();
}
