import assert from "node:assert/strict";
import { overlap } from "./verify-fs-batch3-postgres.mjs";

const company = "f5170000-0000-4000-8000-000000000001";
const owner = "f5200000-0000-4000-8000-000000000010";
const admin = "f5200000-0000-4000-8000-000000000011";
const id = n => `f5250000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const asUser = actor => `set local request.jwt.claim.sub = '${actor}'; set local request.jwt.claim.role = 'authenticated'; set local role authenticated;`;
const asOwner = asUser(owner);

export async function verifyFsBatch5Postgres(pg) {
  const { sql } = pg;
  assert.equal(sql(`select name from companies where id='${company}'`), "FS native synthetic factory");
  const machine = id(1), spare = id(2), request = id(3);
  sql(`insert into machines(id,company_id,machine_name,machine_code,machine_type,status)
    values('${machine}','${company}','FS5 native press','FS5-P','extrusion_press','active');
    insert into maintenance_spare_parts(id,company_id,part_code,part_name,unit,current_stock,average_rate)
    values('${spare}','${company}','FS5-NATIVE','Seal','pcs',5,2.67);`);
  const payload = JSON.stringify({ machine_id: machine, machine_type: "extrusion_press", issue: "Native retry fixture",
    cost: 1.01, bill_number: "FS5-NATIVE-BILL", spare_id: spare, spare_quantity: 1.5 });
  const statement = `begin; ${asOwner} select public.save_maintenance_record('${request}','breakdown','${payload}'::jsonb); commit;`;
  const result = await overlap(pg, `hashtext('${company}'),hashtext('${request}')`, request, statement);
  assert.equal(result.results[0], result.results[1]);
  const breakdown = result.results[0];
  assert.match(breakdown, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select count(*) from breakdown_logs where machine_ref_id='${machine}'`), "1");
  assert.equal(sql(`select count(*) from expense_ledger where source_table='breakdown_logs' and source_record_id='${breakdown}'`), "1");
  assert.equal(sql(`select count(*) from stock_movements where source_type='breakdown_log' and source_id='${breakdown}'`), "1");
  assert.equal(sql(`select current_stock from maintenance_spare_parts where id='${spare}'`), "3.500");
  const usage = sql(`select id from breakdown_spare_part_usage where breakdown_id='${breakdown}'`);
  sql(`begin; ${asOwner} select public.reverse_maintenance_spare_usage('${usage}','Synthetic wrong spare movement correction'); commit;`);
  assert.equal(sql(`select current_stock from maintenance_spare_parts where id='${spare}'`), "5.000");
  assert.equal(sql(`select count(*) from stock_movements where source_id='${breakdown}'`), "2");
  assert.equal(sql(`select maintenance_breakdown_id from expense_ledger where source_table='breakdown_logs' and source_record_id='${breakdown}'`), breakdown);
  const countRequest = id(4);
  sql(`begin; ${asOwner}
    select public.submit_maintenance_spare_count('${countRequest}','${spare}',4.125,'Synthetic physical count on native PostgreSQL');
    commit;`);
  const approve = actor => `begin; ${asUser(actor)}
    select public.decide_maintenance_spare_count('${countRequest}','approved','Synthetic second person checked the spare count');
    commit;`;
  assert.throws(() => sql(approve(owner)), /second person/i);
  assert.equal(sql(approve(admin)), countRequest);
  assert.equal(sql(approve(admin)), countRequest);
  assert.equal(sql(`select current_stock from maintenance_spare_parts where id='${spare}'`), "4.125");
  assert.equal(sql(`select quantity from stock_movements where source_type='maintenance_spare_count' and source_id='${countRequest}'`), "-0.875");
  const attachment = id(5), profile = "f5170000-0000-4000-8000-000000000051";
  assert.equal(sql(`select allowed_mime_types @> array['image/vnd.dxf','image/vnd.dwg','application/pdf']
    and not ('application/octet-stream'=any(allowed_mime_types)) from storage.buckets where id='documents'`), "t");
  const attach = operation => `public.technical_document_attachment('${operation}','${attachment}','profile','${profile}',
    'profile_drawing','FS5-native.pdf','Synthetic native evidence')`;
  const path = sql(`begin; ${asOwner} select ${attach("prepare")}->>'path'; commit;`);
  sql(`insert into storage.objects(bucket_id,name,owner,metadata)
    values('documents','${path}','${owner}','{"size":128,"mimetype":"application/pdf"}');`);
  const registration = await overlap(pg, `hashtextextended('technical-document:${attachment}',0)`, attachment,
    `begin; ${asOwner} select ${attach("register")}->>'id'; commit;`);
  assert.deepEqual(registration.results, [attachment, attachment]);
  assert.equal(sql(`select count(*) from technical_documents where storage_path='${path}'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${attachment}' and actor_user_id='${owner}'`), "1");
  assert.equal(sql(`begin; ${asOwner} delete from storage.objects where name='${path}' returning id; commit;`), "");
  const meter = id(6);
  const meterPayload = JSON.stringify({
    source: { kind: "new", name: "Native fixture meter", energy_type: "electricity", unit: "kWh" },
    machine: "Synthetic press", reading_date: "2026-11-19", opening: 0.2, closing: 0.7, rate: 2.01, production_kg: 4,
  });
  const meterSave = await overlap(pg, `hashtextextended('energy:${company}:${meter}',0)`, meter,
    `begin; ${asOwner} select public.apply_energy_command('${meter}','record_reading','${meterPayload}'::jsonb)->>'id'; commit;`);
  assert.equal(meterSave.results[0], meterSave.results[1]);
  const meterReading = meterSave.results[0];
  assert.match(meterReading, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select consumption::text||'|'||total_cost::text||'|'||cost_per_kg::text from energy_readings where id='${meterReading}'`), "0.50|1.01|0.2525");
  assert.equal(sql(`select count(*) from expense_ledger where source_table='energy_readings' and source_record_id='${meterReading}' and total_amount=1.01`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${meterReading}' and action_type='insert_energy_readings' and actor_user_id='${owner}'`), "1");

  const alert = id(7);
  sql(`insert into profitability_alerts(id,company_id,alert_type,entity_type,entity_name,description)
    values('${alert}','${company}','negative_margin','order','Synthetic local order','Native acknowledgement fixture')`);
  const acknowledge = actor => `begin; ${asUser(actor)} select public.acknowledge_profitability_alert('${alert}'); commit;`;
  assert.equal(sql(acknowledge(admin)), alert);
  assert.equal(sql(acknowledge(owner)), alert);
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${alert}' and action_type='update_profitability_alerts' and actor_user_id='${admin}'`), "1");

  const analysis = id(8);
  const analysisOutput = JSON.stringify({ confidenceScore: 60, redactedInputText: "Native fixture quotation",
    matchedCustomer: null, suggestedItems: [], externalAi: null });
  const analysisCommand = `public.record_quotation_assistant_analysis('${analysis}','manual','${"b".repeat(64)}','${analysisOutput}'::jsonb)`;
  const quoteSave = await overlap(pg, `hashtextextended('fs-commercial:${company}:${analysis}',0)`, analysis,
    `begin; ${asOwner} select ${analysisCommand}#>>'{suggestion,id}'; commit;`);
  assert.equal(quoteSave.results[0], quoteSave.results[1]);
  const suggestion = quoteSave.results[0];
  assert.match(suggestion, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select count(*) from quote_suggestions where company_id='${company}' and source_text='Native fixture quotation'`), "1");
  assert.equal(sql(`select count(*) from ai_interactions where company_id='${company}' and input_text='Native fixture quotation'`), "1");
  assert.equal(sql(`begin; ${asOwner} select public.mark_quotation_suggestion('${suggestion}','draft','accepted'); commit;`), "accepted");
  assert.throws(() => sql(`begin; ${asUser(admin)} select public.mark_quotation_suggestion('${suggestion}','draft','rejected'); commit;`), /status changed/i);
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${suggestion}' and action_type='update_quote_suggestions' and actor_user_id='${owner}'`), "1");

  const manualLog = id(9);
  const logPayload = JSON.stringify({ recipient_phone: "+91 99999 00000", message_body: "Synthetic manual WhatsApp log" });
  const logSave = await overlap(pg, `hashtextextended('fs-commercial:${company}:${manualLog}',0)`, manualLog,
    `begin; ${asOwner} select public.save_whatsapp_record('${manualLog}','log','${logPayload}'::jsonb); commit;`);
  assert.equal(logSave.results[0], logSave.results[1]);
  const message = logSave.results[0];
  assert.match(message, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select count(*) from outbound_messages where company_id='${company}' and message_body='Synthetic manual WhatsApp log'
    and status='manually_logged' and provider_message_id is null and created_by='${owner}'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${message}' and action_type='insert_outbound_messages' and actor_user_id='${owner}'`), "1");

  const report = id(10);
  const reportPayload = JSON.stringify({ report_name: "Synthetic native saved report", data_source: "quotes",
    selected_fields: ["quote_number"], filters: [], grouping: null, date_range: { from: null, to: null }, visibility: "private" });
  const reportSave = await overlap(pg, `hashtextextended('fs-commercial:${company}:${report}',0)`, report,
    `begin; ${asOwner} select public.save_report_configuration('${report}','${reportPayload}'::jsonb)->>'id'; commit;`);
  assert.equal(reportSave.results[0], reportSave.results[1]);
  const savedReport = reportSave.results[0];
  assert.match(savedReport, /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select count(*) from saved_reports where company_id='${company}' and report_name='Synthetic native saved report'
    and visibility='private' and created_by='${owner}'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${savedReport}' and action_type='insert_saved_reports' and actor_user_id='${owner}'`), "1");

  const profileImport = id(11);
  sql(`insert into data_exchange_jobs(id,company_id,job_type,module_name,status,started_by)
    values('${profileImport}','${company}','import','aluminium_profiles','running','${owner}')`);
  const profilePayload = JSON.stringify([{ profile_code: "FS5-NATIVE-PROFILE", profile_name: "Native section",
    application_category: "industrial", section_weight_kg_per_m: 0.825 }]);
  const profileSave = await overlap(pg, `hashtextextended('fs-commercial:${company}:${profileImport}',0)`, profileImport,
    `begin; ${asOwner} select public.create_catalog_records('${profileImport}','profile','${profilePayload}','${profileImport}')#>>'{0,id}'; commit;`);
  assert.equal(profileSave.results[0], profileSave.results[1]);
  assert.match(profileSave.results[0], /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select status||'|'||(result_json->>'rows') from data_exchange_jobs where id='${profileImport}'`), "completed|1");
  assert.equal(sql(`select count(*) from aluminium_profiles where company_id='${company}' and profile_code='FS5-NATIVE-PROFILE'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${profileSave.results[0]}' and actor_user_id='${owner}' and action_type='insert_aluminium_profiles'`), "1");

  const branch = id(12);
  const branchPayload = JSON.stringify([{ branch_name: "Synthetic native branch", branch_type: "warehouse" }]);
  const branchSave = await overlap(pg, `hashtextextended('fs-commercial:${company}:${branch}',0)`, branch,
    `begin; ${asUser(admin)} select public.create_catalog_records('${branch}','branch','${branchPayload}')#>>'{0,id}'; commit;`);
  assert.equal(branchSave.results[0], branchSave.results[1]);
  assert.match(branchSave.results[0], /^[a-f0-9-]{36}$/);
  assert.equal(sql(`select count(*) from branches where company_id='${company}' and branch_name='Synthetic native branch'`), "1");
  assert.equal(sql(`select count(*) from audit_logs_enterprise where entity_id='${branchSave.results[0]}' and actor_user_id='${admin}' and action_type='insert_branches'`), "1");

  const drawingLabel = "Synthetic native concurrent drawing";
  const calendarYear = sql("select extract(year from now() at time zone 'Asia/Kolkata')::text");
  const drawingStatement = (request, suffix, actor) => {
    const payload = JSON.stringify({ title: `${drawingLabel} ${suffix}`, entity_type: "general" });
    return `begin; ${asUser(actor)}
      select public.technical_drawing_registration('register','${request}','${payload}')->>'drawing_number'; commit;`;
  };
  const firstDrawing = drawingStatement(id(13), "A", owner);
  const drawings = await overlap(pg, `hashtextextended('${company}:technical_drawings:DWG-${calendarYear}-',0)`, drawingLabel,
    firstDrawing, drawingStatement(id(14), "B", admin));
  assert.equal(new Set(drawings.results).size, 2);
  assert.deepEqual([...drawings.results].sort(), [`DWG-${calendarYear}-0001`, `DWG-${calendarYear}-0002`]);
  assert.equal(sql(firstDrawing), drawings.results[0]);
  assert.equal(sql(`select count(*) from audit_logs_enterprise a join technical_drawings d on d.id=a.entity_id
    where d.company_id='${company}' and d.title like '${drawingLabel}%' and a.actor_user_id=d.uploaded_by
      and a.action_type='insert_technical_drawings'`), "2");

  console.log(JSON.stringify({ fs_batch: 5, simultaneous_maintenance_retries: 2, created_breakdowns: 1,
    created_expenses: 1, issue_movements: 1, return_movements: 1, expense_breakdown_key: true,
    self_approval_refused: true, spare_count_retry_posts_once: true, simultaneous_attachment_retries: 2,
    registered_attachments: 1, attachment_audits: 1, user_attachment_removal_refused: true,
    attachment_cad_media_types_verified: true, simultaneous_energy_retries: 2, energy_reading_expenses: 1,
    energy_reading_audits: 1, profitability_acknowledgement_audits: 1, simultaneous_quotation_saves: 2,
    quotation_suggestions: 1, quotation_interactions: 1, quotation_status_audits: 1, simultaneous_manual_logs: 2,
    whatsapp_messages: 1, whatsapp_message_audits: 1, simultaneous_report_saves: 2, saved_reports: 1, saved_report_audits: 1,
    simultaneous_profile_import_retries: 2, catalog_import_jobs_completed: 1, simultaneous_branch_retries: 2,
    distinct_concurrent_drawing_numbers: 2, drawing_audits: 2 }));
}
