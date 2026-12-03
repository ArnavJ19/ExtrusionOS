import assert from "node:assert/strict";
import test from "node:test";
import { apIds as ids, createAutopilotFixture, nid } from "../scripts/lib/autopilot-batch1-fixture.mjs";

test("Catalog forms and imports share audited, atomic profile and branch creation", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    await fixture.start();
    const command = (kind, rows, request, actor = ids.owner, importJob = null) =>
      fixture.asUser("select public.create_catalog_records($1,$2,$3,$4) result", [request, kind, JSON.stringify(rows), importJob], actor)
        .then(([row]) => row.result);
    const profile = {
      profile_code: "FS5-CATALOG-01", profile_name: "Synthetic 25 mm section", application_category: "industrial",
      section_weight_kg_per_m: 0.68, standard_length_m: 6, finish_options: ["Mill", "Anodized"],
      profile_classification: "hollow", min_wall_thickness_mm: 1.25, max_wall_thickness_mm: 1.6,
      primary_die_id: ids.die, hsn_code: "7604",
    };
    const bad = { ...profile, profile_code: "FS5-CATALOG-02", section_weight_kg_per_m: 0 };
    await assert.rejects(command("profile", [profile], nid(99877), ids.sales), { code: "42501" });
    await assert.rejects(command("profile", [profile], nid(99877), ids.foreign), { code: "23503" });
    await assert.rejects(command("profile", [{ ...profile, company_id: ids.foreignCompany }], nid(99877)), { code: "22023" });
    await assert.rejects(command("profile", [{ ...profile, section_weight_kg_per_m: "NaN" }], nid(99877)), { code: "22023" });
    await assert.rejects(command("profile", [{ ...profile, min_wall_thickness_mm: 2 }], nid(99877)), { code: "22023" });
    await assert.rejects(command("profile", [profile, bad], nid(99877)), { code: "22023" });
    assert.equal((await fixture.one("select count(*) n from aluminium_profiles where profile_code like 'FS5-CATALOG-%'")).n, 0);
    const [created] = await command("profile", [profile], nid(99877));
    assert.deepEqual(await command("profile", [profile], nid(99877)), [created]);
    await assert.rejects(command("profile", [{ ...profile, profile_name: "Different payload" }], nid(99877)), /request.*already used/i);
    await assert.rejects(command("profile", [profile], nid(99878)), { code: "23505" });
    const record = await fixture.one("select company_id,created_by,section_weight_kg_per_m,primary_die_id,finish_options from aluminium_profiles where id=$1", [created.id]);
    assert.equal(record.company_id, ids.company);
    assert.equal(record.created_by, ids.owner);
    assert.equal(Number(record.section_weight_kg_per_m), 0.68);
    assert.equal(record.primary_die_id, ids.die);
    assert.deepEqual(record.finish_options, profile.finish_options);
    assert.equal((await fixture.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='insert_aluminium_profiles'", [created.id, ids.owner])).n, 1);
    await fixture.asUser("select public.update_versioned_entity_atomic('profile',$1,$2)", [created.id, { notes: "Versioned edit" }], ids.owner);
    assert.equal((await fixture.one("select notes from aluminium_profiles where id=$1", [created.id])).notes, "Versioned edit");
    await assert.rejects(fixture.asUser("update aluminium_profiles set created_by=$2 where id=$1", [created.id, ids.sales], ids.owner), { code: "42501" });

    const branch = { branch_name: "Synthetic North Factory", branch_type: "factory", city: "Delhi", is_active: true };
    await assert.rejects(command("branch", [branch], nid(99879), ids.productionManager), { code: "42501" });
    await assert.rejects(command("branch", [{ ...branch, branch_type: "fake" }], nid(99879)), { code: "22023" });
    const [office] = await command("branch", [branch], nid(99879), ids.admin);
    assert.deepEqual(await command("branch", [branch], nid(99879), ids.admin), [office]);
    assert.equal(office.branch_name, branch.branch_name);
    assert.equal((await fixture.one("select company_id from branches where id=$1", [office.id])).company_id, ids.company);
    assert.equal((await fixture.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='insert_branches'", [office.id, ids.admin])).n, 1);
    await assert.rejects(fixture.asUser("delete from branches where id=$1", [office.id], ids.owner), { code: "42501" });

    const job = nid(99883);
    await fixture.asUser("insert into data_exchange_jobs(id,company_id,job_type,module_name,status,started_by) values($1,$2,'import','aluminium_profiles','running',$3)",
      [job, ids.company, ids.owner], ids.owner);
    const csvRows = [{ ...profile, profile_code: "FS5-CATALOG-CSV" }];
    await assert.rejects(command("profile", csvRows, job, ids.admin, job), { code: "23503" });
    await assert.rejects(command("profile", [...csvRows, bad], job, ids.owner, job), { code: "22023" });
    assert.equal((await fixture.one("select status from data_exchange_jobs where id=$1", [job])).status, "running");
    assert.equal((await fixture.one("select count(*) n from aluminium_profiles where profile_code='FS5-CATALOG-CSV'")).n, 0);
    const imported = await command("profile", csvRows, job, ids.owner, job);
    assert.deepEqual(await command("profile", csvRows, job, ids.owner, job), imported);
    assert.deepEqual(await fixture.one("select status,result_json from data_exchange_jobs where id=$1", [job]),
      { status: "completed", result_json: { rows: 1 } });
  } finally {
    await fixture.db.close();
  }
});

test("Technical drawing registration checks the actual private object and uses the existing number allocator", { timeout: 180_000 }, async () => {
  const fixture = await createAutopilotFixture();
  try {
    const { db } = fixture;
    await fixture.start();
    const command = (stage, request, payload, actor = ids.productionManager) =>
      fixture.asUser("select public.technical_drawing_registration($1,$2,$3) result", [stage, request, payload], actor)
        .then(([row]) => row.result);
    const key = nid(99880);
    const drawing = {
      title: "Synthetic section drawing", entity_type: "profile", entity_id: ids.profile,
      notes: "Example drawing", file_name: "section test.dxf", file_size: 140,
    };
    await assert.rejects(command("prepare", key, drawing, ids.sales), { code: "42501" });
    await assert.rejects(command("prepare", key, { ...drawing, entity_id: nid(99881) }), { code: "23503" });
    await assert.rejects(command("prepare", key, { ...drawing, file_name: "section.svg" }), { code: "22023" });
    await assert.rejects(command("prepare", key, { ...drawing, file_size: 25 * 1024 * 1024 + 1 }), { code: "22023" });
    const prep = await command("prepare", key, drawing);
    assert.equal(prep.path, `${ids.company}/registered-drawings/${ids.productionManager}/${key}/section-test.dxf`);
    assert.equal(prep.mime_type, "image/vnd.dxf");
    const bucket = await fixture.one("select public,file_size_limit,allowed_mime_types from storage.buckets where id='technical-drawings'");
    assert.equal(bucket.public, false);
    assert.ok(Number(bucket.file_size_limit) >= 25 * 1024 * 1024);
    assert.ok(bucket.allowed_mime_types.includes(prep.mime_type));
    await assert.rejects(command("register", key, drawing), { code: "23514" });
    await db.exec("grant usage on schema storage to authenticated; grant select,insert,update,delete on storage.objects to authenticated");
    const put = "insert into storage.objects(bucket_id,name,owner,metadata) values('technical-drawings',$1,$2,$3)";
    await assert.rejects(fixture.asUser(put, [prep.path, ids.owner, { size: drawing.file_size, mimetype: prep.mime_type }], ids.owner), { code: "42501" });
    await fixture.asUser(put, [prep.path, ids.productionManager, { size: 139, mimetype: prep.mime_type }], ids.productionManager);
    await assert.rejects(command("register", key, drawing), { code: "23514" });
    await db.query("update storage.objects set metadata=$1 where name=$2", [{ size: drawing.file_size, mimetype: prep.mime_type }, prep.path]);

    const { calendar_year } = await fixture.one("select extract(year from now() at time zone 'Asia/Kolkata')::text as calendar_year");
    await db.query("insert into technical_drawings(company_id,drawing_number,title,related_entity_type) values($1,$2,'Existing drawing','general')",
      [ids.company, `DWG-${calendar_year}-102`]);
    const saved = await command("register", key, drawing);
    assert.equal(saved.drawing_number, `DWG-${calendar_year}-0103`);
    assert.equal(saved.storage_path, prep.path);
    assert.equal(saved.uploaded_by, ids.productionManager);
    assert.equal(saved.approval_status, "draft");
    assert.deepEqual(await command("register", key, drawing), saved);
    await assert.rejects(command("register", key, { ...drawing, title: "Different evidence" }), /request.*already used/i);
    const optional = await command("register", nid(99882), { title: "Record with no file", entity_type: "general" });
    assert.equal(optional.drawing_number, `DWG-${calendar_year}-0104`);
    assert.equal(optional.storage_path, null);
    assert.equal((await fixture.one("select count(*) n from audit_logs_enterprise where entity_id=$1 and actor_user_id=$2 and action_type='insert_technical_drawings'", [saved.id, ids.productionManager])).n, 1);
    assert.deepEqual(await fixture.one("select entity_type,entity_id from private.fs_record_source_links where source_table='technical_drawings' and id=$1", [saved.id]),
      { entity_type: "profile", entity_id: ids.profile });
    assert.equal((await fixture.asUser("delete from storage.objects where name=$1 returning id", [prep.path], ids.owner)).length, 0);
    await assert.rejects(fixture.asUser("update technical_drawings set approval_status='customer_approved' where id=$1", [saved.id], ids.owner), { code: "42501" });
  } finally {
    await fixture.db.close();
  }
});
