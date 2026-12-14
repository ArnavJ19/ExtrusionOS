import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyseDeviations } from "../lib/production/recipe-deviation.ts";
import { assessJobRecord, jobRecordSchema } from "../lib/production/job-record.ts";
import { deviceHealth, mesCommandSchema } from "../lib/workflow/mes.ts";
import { instrumentPacket } from "../lib/foundry/workstream.ts";
import { flushSpool, openSpool } from "../scripts/edge/spool.mjs";
import { csvPackets } from "../scripts/edge/csv-source.mjs";
import { decodeRegisters, readRegisters, readRequest } from "../scripts/edge/modbus-tcp.mjs";

const rev = (limits = null) => ({ id: "r1", revision: 1, status: "approved", settings: { ram_speed_mm_s: 5, exit_temperature_c: 515 }, limits,
  limits_source: limits ? "Die trial report DT-1" : null, standard_recovery_percent: 82, standard_kg_per_hour: 300, applies_die_id: null,
  applies_alloy: null, applies_temper: null, applies_billet_diameter_mm: null, quench_requirement: null, heat_treatment_requirement: null });
const run = (speed, recovery, n) => ({ job_id: `j${n}`, job_number: null, revision_id: "r1", actuals: { ram_speed_mm_s: speed, exit_temperature_c: 512 },
  recorded_at: "2026-12-10T08:00:00Z", die_id: null, recovery_percent: recovery, kg_per_hour: 280 });

test("deviation analysis: no limits means no out-of-limit claims; too few runs means no recommendation", () => {
  const noLimits = analyseDeviations({ revisions: [rev()], runs: [run(7, 70, 1), run(7.2, 71, 2)] });
  assert.ok(noLimits.findings.some((x) => /no engineering limits recorded/.test(x)));
  assert.equal(noLimits.settings.find((s) => s.key === "ram_speed_mm_s").outside, 0);
  assert.equal(noLimits.settings.find((s) => s.key === "ram_speed_mm_s").mean_deviation, 2.1);
  assert.ok(!noLimits.findings.some((x) => /worth about|below the standard/.test(x)), "two runs give no recommendation");

  const few = analyseDeviations({ revisions: [rev({ ram_speed_mm_s: { min: 4, max: 6 } })], runs: [run(5, 85, 1), run(5.5, 84, 2), run(6.5, 70, 3)] });
  assert.ok(few.findings.some((x) => /Not enough runs to compare/.test(x)));
  assert.equal(few.settings.find((s) => s.key === "ram_speed_mm_s").outside, 1);

  assert.ok(analyseDeviations({ revisions: [], runs: [] }).findings[0].startsWith("No approved recipe"));
  const lowRecovery = analyseDeviations({ revisions: [rev()], runs: [run(5, 78, 1), run(5, 79, 2), run(5, 80, 3)] });
  assert.ok(lowRecovery.findings.some((x) => /below the standard 82%/.test(x)));
});

const baseRecord = (status, extra = {}) => jobRecordSchema.parse({
  job: { id: "j", job_number: "J-1", status, planned_date: null, shift: "A", operator_name: "R. Kumar", completed_at: null, drawing_revision: "B", approved_drawing_revision_id: null },
  order: { id: "o", order_number: "SO-1" }, lines: [{ order_item_id: "l", planned_kg: 500, actual_kg: 480, actual_pieces: 80 }],
  profile: { id: "p", code: "P-1", name: "Track", alloy: "6063", temper: "T5" }, machine: { id: "m", name: "Press" }, die: { id: "d", die_number: "D-1" },
  billets: { issued: 4, kg: "520", heats: ["H-1"], outsourced: 0 }, pushes: { count: 4, voided: 0, first_at: null, last_at: null, operators: 1, billet_diameters_mm: [177.8] },
  measurements: { count: 4, breakthrough_bar_avg: 210, ram_speed_mm_s_avg: 5.1, butt_kg: 12, runout_m: 180 },
  segments: { count: 1, started_at: null, ended_at: null, open: 0 },
  recipe: { revision: { id: "r", revision: 1, settings: {}, limits: null, quench_requirement: null }, actuals: { exit_temperature_c: 515, quench_type: "Forced air" }, scope_mismatches: [] },
  downtime: { minutes: 0, open: 0, by_reason: {} },
  output: { input_billet_kg: 520, actual_kg: 480, good_kg: 470, rejected_kg: 10, rework_kg: 0, pieces: 80, meters: 480 },
  scrap: { recoverable_kg: 28, irrecoverable_kg: 2, lines: 2 }, corrections: [], rework: { count: 0, approved_kg: null, rejected_kg: null },
  quality: { inspections: 1, statuses: { passed: 1 }, final_qc: { records: 1, accepted_kg: 470, rejected_kg: 10 }, device_tests: 0 },
  handoffs: { finishing: 0, packaging: 1, stock_batches: 0 }, status_history: [], ...extra,
});

test("job record gaps: a complete record has none; a planned job is not asked for execution evidence", () => {
  const complete = assessJobRecord(baseRecord("completed"));
  assert.deepEqual(complete.gaps, []);
  assert.equal(complete.unexplained_kg, 10);
  assert.deepEqual(assessJobRecord(baseRecord("planned", { billets: { issued: 0, kg: null, heats: [], outsourced: 0 } })).gaps, []);
  const mismatch = assessJobRecord(baseRecord("in_progress", { recipe: { revision: null, actuals: null, scope_mismatches: [] } }));
  assert.ok(mismatch.gaps.some((g) => g.element === "Approved recipe"));
  const scoped = assessJobRecord(baseRecord("completed", { recipe: { revision: { id: "r", revision: 1, settings: {}, limits: null, quench_requirement: null },
    actuals: { exit_temperature_c: 515 }, scope_mismatches: ["die"] } }));
  assert.ok(scoped.gaps.some((g) => g.element === "Recipe scope" && /die/.test(g.detail)));
  assert.ok(scoped.gaps.some((g) => g.element === "Quench method"));
});

test("MES commands: limits need a source; device mode needs a reference; packets accept die and packaging subjects", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  assert.equal(mesCommandSchema.safeParse({ command: "recipe.scope", revision_id: id, limits: { ram_speed_mm_s: { min: 4, max: 6 } } }).success, false);
  assert.equal(mesCommandSchema.safeParse({ command: "recipe.scope", revision_id: id, limits: { ram_speed_mm_s: { min: 7, max: 6 } }, limits_source: "Trial report TR-14" }).success, false);
  assert.equal(mesCommandSchema.safeParse({ command: "recipe.scope", revision_id: id, limits: { quench_type: { min: 1, max: 2 } }, limits_source: "Trial report TR-14" }).success, false);
  assert.ok(mesCommandSchema.safeParse({ command: "recipe.scope", revision_id: id, limits: { ram_speed_mm_s: { min: 4, max: 6 } }, limits_source: "Trial report TR-14" }).success);
  assert.equal(mesCommandSchema.safeParse({ command: "device.mode", device_id: id, mode: "not_confirmed", reference: "Reset by admin" }).success, false);
  for (const subject_kind of ["die", "packaging_job"]) {
    assert.ok(instrumentPacket.safeParse({ device_id: id, packet_id: "p-1", measured_at: "2026-12-14T08:00:00+05:30", subject_kind, subject_id: id, readings: {} }).success);
  }
  const d = { enabled: true, seconds_since_accepted: 1800 };
  assert.equal(deviceHealth(d), "receiving");
  assert.equal(deviceHealth({ ...d, seconds_since_accepted: 7200 }), "quiet");
  assert.equal(deviceHealth({ ...d, seconds_since_accepted: null }), "never_seen");
  assert.equal(deviceHealth({ ...d, enabled: false }), "disabled");
});

test("edge spool: packets survive until delivered, replay in order with the same IDs, and refusals are set aside", async () => {
  const dir = mkdtempSync(join(tmpdir(), "eos-spool-"));
  try {
    const spool = openSpool(dir);
    assert.equal(spool.add({ packet_id: "a-1", readings: { kg: 1 } }), true);
    assert.equal(spool.add({ packet_id: "a-1", readings: { kg: 999 } }), false, "a replayed ID keeps the first readings");
    spool.add({ packet_id: "a-2", readings: { kg: 2 } });
    spool.add({ packet_id: "a-3", readings: { kg: 3 } });
    assert.throws(() => spool.add({ packet_id: "../evil" }), /Packet ID/);

    const sent = [];
    const offline = await flushSpool(spool, async (p) => { sent.push(p.packet_id); return { status: "retry" }; });
    assert.deepEqual([offline.delivered, offline.waiting, sent], [0, 3, ["a-1"]]);
    const reopened = openSpool(dir);
    assert.equal(reopened.pending().length, 3, "a restart keeps every pending packet");
    assert.equal(reopened.pending()[0].readings.kg, 1);
    const online = await flushSpool(reopened, async (p) => (p.packet_id === "a-2" ? { status: "rejected", reason: "HTTP 422" } : { status: "delivered" }));
    assert.deepEqual([online.delivered, online.rejected, online.waiting], [2, 1, 0]);
    assert.equal(reopened.pending().length, 0);
    assert.equal(reopened.rejectedCount(), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CSV import: typed readings, deterministic packet IDs, line-numbered errors", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const text = `measured_at,subject_kind,subject_id,uts_mpa,yield_mpa,elongation_percent,note\n`
    + `2026-12-14T09:00:00+05:30,production_job,${id},205,170,9,"sample A, top"\n`
    + `2026-12-14 09:05,production_job,${id},206,171,9,ok\n`
    + `2026-12-14T09:10:00Z,production_job,not-an-id,1,1,1,x\n`
    + `2026-12-14T09:15:00Z,production_job,${id},1,1\n`;
  const first = csvPackets(text, "C:/exports/tensile-14dec.csv");
  assert.equal(first.packets.length, 1);
  assert.deepEqual(first.packets[0].readings, { uts_mpa: 205, yield_mpa: 170, elongation_percent: 9, note: "sample A, top" });
  assert.equal(first.packets[0].measured_at, "2026-12-14T03:30:00.000Z");
  assert.deepEqual(first.errors, ["Line 3: measured_at needs a date-time with a time zone", "Line 4: subject_id is not a record id", "Line 5: expected 7 cells, found 5"]);
  assert.equal(csvPackets(text, "/other/dir/tensile-14dec.csv").packets[0].packet_id, first.packets[0].packet_id, "same file, same IDs");
  assert.match(first.packets[0].packet_id, /^csv-[0-9a-f]{40}$/);
  assert.deepEqual(csvPackets("subject_kind,subject_id\n", "x.csv").errors, ["Header must include measured_at"]);
});

test("Modbus TCP: read-only requests, decoding, and device exceptions against a local fake device", async () => {
  assert.throws(() => readRequest(1, 1, 6, 0, 1), /Only read functions/);
  assert.throws(() => readRequest(1, 1, 3, 0, 126), /out of range/);
  const buf = Buffer.alloc(4); buf.writeFloatBE(512.5);
  assert.deepEqual(decodeRegisters([4650, 0xfff6, buf.readUInt16BE(0), buf.readUInt16BE(2)],
    [{ key: "temperature_c", offset: 0, type: "uint16", scale: 0.1 }, { key: "offset", offset: 1, type: "int16" }, { key: "exit_c", offset: 2, type: "float32" }]),
  { temperature_c: 465, offset: -10, exit_c: 512.5 });
  assert.throws(() => decodeRegisters([1], [{ key: "x", offset: 0, type: "uint32" }]), /outside the block/);

  const seen = [];
  const server = createServer((socket) => socket.on("data", (req) => {
    seen.push(req.readUInt8(7));
    const tx = req.readUInt16BE(0), fn = req.readUInt8(7), address = req.readUInt16BE(8), qty = req.readUInt16BE(10);
    if (address === 999) { const e = Buffer.alloc(9); e.writeUInt16BE(tx, 0); e.writeUInt16BE(3, 4); e.writeUInt8(1, 6); e.writeUInt8(fn | 0x80, 7); e.writeUInt8(2, 8); socket.write(e); return; }
    const out = Buffer.alloc(9 + qty * 2); out.writeUInt16BE(tx, 0); out.writeUInt16BE(3 + qty * 2, 4); out.writeUInt8(1, 6); out.writeUInt8(fn, 7); out.writeUInt8(qty * 2, 8);
    for (let k = 0; k < qty; k++) out.writeUInt16BE(4650 + k, 9 + k * 2);
    socket.write(out.subarray(0, 5)); setTimeout(() => socket.write(out.subarray(5)), 5);
  }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    assert.deepEqual(await readRegisters({ host: "127.0.0.1", port, address: 100, quantity: 2, transaction: 7 }), [4650, 4651]);
    await assert.rejects(readRegisters({ host: "127.0.0.1", port, address: 999, quantity: 1 }), /Modbus exception 2/);
    assert.deepEqual(seen, [3, 3], "only read requests reach the device");
  } finally { server.close(); }
});
