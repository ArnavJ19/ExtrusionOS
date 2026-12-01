import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { chromium } from "@playwright/test";
import { localDatabase, sql } from "./lib/database-contracts-postgres.mjs";

localDatabase();
const url = new URL(process.env.EOS_QUALITY_SUPABASE_URL ?? "http://127.0.0.1:56457");
assert.match(url.hostname, /^(127\.0\.0\.1|localhost)$/, "Use the disposable localhost project.");
const key = process.env.EOS_QUALITY_SERVICE_KEY;
assert(key, "Set the disposable local Supabase service key.");
const db = createClient(url.origin, key, { auth: { autoRefreshToken: false, persistSession: false } });
const id = n => `92000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const company = id(1);
const bucket = "technical-drawings";

async function storeDrawing(revision, filename) {
  const document = await PDFDocument.create();
  const page = document.addPage();
  const font = await document.embedFont(StandardFonts.Helvetica);
  page.drawText(`SYNTHETIC DRAWING DRW-2045 / ${revision}`, { x: 55, y: 760, font, size: 18 });
  page.drawText("Sliding window track. For the local QA fixture only.", { x: 55, y: 728, font, size: 11 });
  const bytes = await document.save();
  const path = `${company}/drawings/${filename}`;
  const result = await db.storage.from(bucket).upload(path, bytes, { contentType: "application/pdf", upsert: true });
  if (result.error) throw result.error;
  return { path, hash: createHash("sha256").update(bytes).digest("hex") };
}

const current = await storeDrawing("R04", "track-r04.pdf");
const superseded = await storeDrawing("R03", "track-r03.pdf");
const shadePath = `${company}/quality/demo-shade-panel.png`;
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  await page.setContent('<main style="background:#f3f2ed;color:#272727;font:18px system-ui;padding:32px;height:280px"><strong>Synthetic shade panel</strong><p>Traffic white / RAL 9016</p><p>Local evidence fixture</p></main>');
  const bytes = await page.screenshot();
  const image = await db.storage.from("documents").upload(shadePath, bytes, { contentType: "image/png", upsert: true });
  if (image.error) throw image.error;
} finally {
  await browser.close();
}
sql(`begin;
set local session_replication_role=replica;
update public.drawing_revisions set file_sha256='${current.hash}' where (company_id,id)=('${company}','${id(25)}');
insert into public.technical_drawings(id,company_id,drawing_number,title,related_entity_type,related_entity_id,storage_bucket,storage_path,revision_number)
values('${id(60)}','${company}','DRW-2045-OLD','Track profile prior revision','profile','${id(11)}','${bucket}','${superseded.path}',3)
on conflict (id) do nothing;
insert into public.drawing_revisions(id,company_id,drawing_id,profile_id,revision_label,file_sha256,customer_approval_required,registered_by)
values('${id(61)}','${company}','${id(60)}','${id(11)}','R03','${superseded.hash}',false,'${id(3)}')
on conflict (id) do update set file_sha256=excluded.file_sha256;
insert into public.drawing_revision_events(company_id,revision_id,event,evidence,recorded_by,recorded_at)
select '${company}','${id(61)}',v.event,v.evidence,'${id(2)}',v.at from (values
  ('released','Synthetic prior approval',now()-interval '7 days'),
  ('superseded','Synthetic replacement revision R04',now()-interval '3 days')
) v(event,evidence,at) where not exists(select 1 from public.drawing_revision_events e where e.revision_id='${id(61)}' and e.event=v.event);
insert into public.shade_references(id,company_id,ref_code,revision,shade_name,finish_type,specification,sample_location,assessment_conditions,
  status,created_by,approved_by,approved_at)
values('${id(62)}','${company}','RAL-9016',1,'Traffic white','powder_coating','Coating thickness 60 to 85 microns','Sample cabinet A2',
  'Inspect in the light booth','approved','${id(3)}','${id(2)}',now()) on conflict (id) do nothing;
insert into public.technical_documents(id,company_id,document_type,linked_entity_type,linked_entity_id,version_number,file_name,
  file_url,mime_type,approval_status,storage_bucket,storage_path,uploaded_by,approved_by,approved_at)
values('${id(63)}','${company}','technical_data_sheet','profile','${id(11)}',1,'demo-shade-panel.png','${shadePath}','image/png','approved','documents',
  '${shadePath}','${id(3)}','${id(2)}',now()) on conflict (id) do nothing;
insert into public.shade_bindings(id,company_id,reference_id,order_item_id,status,bound_by)
values('${id(64)}','${company}','${id(62)}','${id(21)}','active','${id(2)}') on conflict (id) do nothing;
set local session_replication_role=origin;
commit;`);
console.log("Stored two synthetic drawing revisions and one shade image in local private storage.");
