import assert from "node:assert/strict";
import test from "node:test";
import { createCashFixture, cIds as ids, nid } from "../scripts/lib/autopilot-batch3-fixture.mjs";

test("Technical attachments require their own private upload and record one audit event on repeat", { timeout: 180_000 }, async () => {
  const fixture = await createCashFixture();
  try {
    await fixture.start();
    await fixture.db.exec("grant usage on schema storage to authenticated; grant select,update,delete on storage.objects to authenticated;");
    const request = nid(99701);
    const pdf = { size: 128, mimetype: "application/pdf" };
    const command = (operation, actor = ids.owner, overrides = {}) => {
      const entry = { request, entity: "profile", id: ids.profile, type: "profile_drawing", name: "Section 16.pdf", notes: "Revision 2", ...overrides };
      return fixture.asUser("select public.technical_document_attachment($1,$2,$3,$4,$5,$6,$7) result",
        [operation, entry.request, entry.entity, entry.id, entry.type, entry.name, entry.notes], actor)
        .then(([row]) => row.result);
    };
    const seedUpload = (path, owner, metadata = pdf) => fixture.db.query(
      "insert into storage.objects(bucket_id,name,owner,metadata) values('documents',$1,$2,$3) returning id",
      [path, owner, metadata]).then(result => result.rows[0].id);

    const { path } = await command("prepare");
    const { allowed_mime_types: permittedMimeTypes } = await fixture.one("select allowed_mime_types from storage.buckets where id='documents'");
    for (const mimeType of ["image/vnd.dwg", "image/vnd.dxf", "application/pdf"]) assert.ok(permittedMimeTypes.includes(mimeType));
    assert.equal(permittedMimeTypes.includes("application/octet-stream"), false);
    assert.equal(path, `${ids.company}/profile/${ids.profile}/attachment-${request}-Section-16.pdf`);
    await assert.rejects(command("prepare", ids.viewer), { code: "42501" });
    await assert.rejects(command("prepare", ids.dealer), { code: "42501" });
    await assert.rejects(command("prepare", ids.foreign), { code: "23503" });
    await assert.rejects(command("prepare", ids.owner, { name: "section.html" }), { code: "22023" });
    await assert.rejects(command("register"), { code: "23514" });
    const wrongOwner = await seedUpload(path, ids.quality);
    await assert.rejects(command("register"), { code: "23514" });
    await fixture.db.query("delete from storage.objects where id=$1", [wrongOwner]);
    const wrongType = await seedUpload(path, ids.owner, { size: 128, mimetype: "text/html" });
    await assert.rejects(command("register"), { code: "23514" });
    await fixture.db.query("delete from storage.objects where id=$1", [wrongType]);

    await seedUpload(path, ids.owner);
    assert.deepEqual(await command("register"), { id: request, path });
    assert.deepEqual(await command("register"), { id: request, path });
    await assert.rejects(command("register", ids.owner, { notes: "Changed evidence" }), { code: "23505" });
    await assert.rejects(command("register", ids.quality), { code: "23505" });
    await fixture.immediate();
    assert.deepEqual(await fixture.one(`select uploaded_by,approval_status,storage_bucket,storage_path,version_number
      from technical_documents where id=$1`, [request]),
    { uploaded_by: ids.owner, approval_status: "pending", storage_bucket: "documents", storage_path: path, version_number: 1 });
    assert.deepEqual((await fixture.db.query(`select actor_user_id,action_type from audit_logs_enterprise
      where entity_id=$1 and entity_type='technical_documents'`, [request])).rows,
    [{ actor_user_id: ids.owner, action_type: "insert_technical_documents" }]);
    await assert.rejects(fixture.asUser("update technical_documents set approval_status='approved' where id=$1",
      [request], ids.owner), { code: "42501" });
    const drawing = { request: nid(99705), type: "dxf_file", name: "Profile drawing.dxf" };
    const preparedDrawing = await command("prepare", ids.quality, drawing);
    await seedUpload(preparedDrawing.path, ids.quality, { size: 128, mimetype: "image/vnd.dxf" });
    assert.deepEqual(await command("register", ids.quality, drawing), { id: drawing.request, path: preparedDrawing.path });

    const dispatchOperator = nid(22);
    const dispatch = nid(99703);
    await fixture.seed(`insert into dispatches(id,company_id,order_id,dispatch_number,dispatch_date,delivery_status,total_weight_kg,number_of_bundles)
      values($1,$2,$3,'FS5-FILE-001',current_date,'dispatched',40,1)`, [dispatch, ids.company, ids.order]);
    const pod = { request: nid(99702), entity: "dispatch", id: dispatch, type: "proof_of_delivery", name: "POD.pdf" };
    const prepared = await command("prepare", dispatchOperator, pod);
    assert.equal(prepared.path, `${ids.company}/dispatches/${dispatch}/proof-of-delivery/attachment-${pod.request}-POD.pdf`);
    const object = await seedUpload(prepared.path, dispatchOperator);
    assert.deepEqual(await command("register", dispatchOperator, pod), { id: pod.request, path: prepared.path });
    assert.deepEqual(await fixture.asUser("delete from storage.objects where id=$1 returning id", [object], ids.owner), []);
    assert.deepEqual(await fixture.asUser("update storage.objects set metadata='{}' where id=$1 returning id", [object], ids.owner), []);
    await assert.rejects(command("prepare", dispatchOperator), { code: "42501" });
    await assert.rejects(command("prepare", dispatchOperator, { ...pod, type: "other" }), { code: "42501" });
  } finally {
    await fixture.db.close();
  }
});
