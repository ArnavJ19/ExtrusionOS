import assert from "node:assert/strict";
import { mkdtempSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildMigrationTestTemplate, replayMigrationChain } from "../scripts/lib/migration-chain-replay.mjs";

test("FS-108 restores independent fixture databases and rejects stale migration templates", { timeout: 300_000 }, async () => {
  const scratch = mkdtempSync(join(tmpdir(), "extrusionos-fixture-"));
  const archive = join(scratch, "schema.tar.gz");
  let first, second;
  try {
    await buildMigrationTestTemplate(archive);
    first = await replayMigrationChain({ testTemplate: archive });
    assert.equal(first.applied, first.files.length);
    assert.deepEqual(first.failures, []);
    assert.equal((await first.db.query("select current_setting('search_path') path")).rows[0].path, '"$user", public, extensions');
    await first.db.exec("insert into public.companies(name) values('Synthetic first database')");
    await first.db.close();
    first = null;
    second = await replayMigrationChain({ testTemplate: archive });
    assert.equal((await second.db.query("select count(*) n from public.companies")).rows[0].n, 0);
    assert.equal((await second.db.query("select to_regclass('public.maintenance_spare_stock_events') is not null present")).rows[0].present, true);
    assert.equal((await second.db.query("select e.extname from pg_extension e where e.extname='pgcrypto'")).rows[0].extname, "pgcrypto");
    writeFileSync(`${archive}.sha256`, "stale-template");
    await assert.rejects(replayMigrationChain({ testTemplate: archive }), /migration source changed/i);
  } finally {
    await first?.db.close();
    await second?.db.close();
    rmSync(archive, { force: true });
    rmSync(`${archive}.sha256`, { force: true });
    rmdirSync(scratch);
  }
});
