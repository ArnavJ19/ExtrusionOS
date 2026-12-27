import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const fsStorageMatrix = JSON.parse(readFileSync(new URL('../../tests/fixtures/fs-storage-matrix.json', import.meta.url), 'utf8'));
const quote = value => `'${value.replaceAll("'", "''")}'`;

export async function verifyFsStorageMatrix({ company, foreignCompany, identities, sql, nextId }) {
  let checks = 0;
  // One entry per bucket, or per folder where a bucket's folders have different roles.
  for (const [entry, rules] of Object.entries(fsStorageMatrix.buckets)) {
    const bucket = rules.bucket ?? entry, folder = rules.folder ?? 'fs-acceptance', update = rules.update ?? rules.write;
    const actors = identities.map(actor => {
      const activeMember = actor.company === company && actor.active !== false;
      return {
        id: actor.id, role: actor.role, insert_id: nextId(), foreign_insert_id: nextId(),
        company_path: `${company}/${folder}/${actor.id}.pdf`,
        foreign_path: `${actor.company === company ? foreignCompany : company}/${folder}/forged.pdf`,
        can_read: activeMember && rules.read.includes(actor.role),
        can_write: activeMember && rules.write.includes(actor.role),
        can_update: activeMember && update.includes(actor.role),
        can_delete: activeMember && rules.delete.includes(actor.role),
      };
    });
    const bucketChecks = Number(await sql(`do $storage_matrix$
      declare
        bucket constant text := ${quote(bucket)};
        object_id constant uuid := '${nextId()}';
        object_path constant text := '${company}/${folder}/internal.pdf';
        moved_path constant text := '${foreignCompany}/${folder}/moved.pdf';
        actor record;
        actor_scope text;
        written_id uuid;
        affected integer;
        checked integer := 0;
      begin
        set local session_replication_role=replica;
        insert into storage.buckets(id,name,public) values(bucket,bucket,false) on conflict(id) do nothing;
        insert into storage.objects(id,bucket_id,name) values(object_id,bucket,object_path);
        set local session_replication_role=origin;

        for actor in select * from jsonb_to_recordset(${quote(JSON.stringify(actors))}::jsonb) as fixture(
          id uuid, role text, insert_id uuid, foreign_insert_id uuid, company_path text, foreign_path text,
          can_read boolean, can_write boolean, can_update boolean, can_delete boolean
        ) loop
          actor_scope := actor.role || ' ' || bucket || ' (' || actor.id::text || ')';
          perform set_config('request.jwt.claim.sub',actor.id::text,true);
          perform set_config('request.jwt.claim.role','authenticated',true);
          set local role authenticated;

          select count(*) into affected from storage.objects where id=object_id;
          if (affected=1) is distinct from actor.can_read then raise exception '% read',actor_scope; end if;

          begin
            insert into storage.objects(id,bucket_id,name) values(actor.insert_id,bucket,actor.company_path) returning id into written_id;
            if not actor.can_write then raise exception '% insert was allowed',actor_scope; end if;
            if written_id is distinct from actor.insert_id then raise exception '% insert returned the wrong object',actor_scope; end if;
          exception when insufficient_privilege then
            if actor.can_write then raise; end if;
          end;

          update storage.objects set metadata='{}' where id=object_id returning id into written_id;
          get diagnostics affected = row_count;
          if (affected=1) is distinct from actor.can_update then raise exception '% update',actor_scope; end if;

          begin
            insert into storage.objects(id,bucket_id,name) values(actor.foreign_insert_id,bucket,actor.foreign_path) returning 1 into affected;
            raise exception '% foreign insert was allowed',actor_scope;
          exception when insufficient_privilege then null;
          end;

          begin
            update storage.objects set name=moved_path where id=object_id returning id into written_id;
            get diagnostics affected = row_count;
            if actor.can_update or affected<>0 then raise exception '% foreign rename was not refused',actor_scope; end if;
          exception when insufficient_privilege then
            if not actor.can_update then raise; end if;
          end;

          delete from storage.objects where id=object_id returning id into written_id;
          get diagnostics affected = row_count;
          if (affected=1) is distinct from actor.can_delete then raise exception '% delete',actor_scope; end if;
          checked := checked + 6;

          reset role;
          set local session_replication_role=replica;
          insert into storage.objects(id,bucket_id,name,metadata) values(object_id,bucket,object_path,'{}')
            on conflict(id) do update set name=excluded.name,metadata=excluded.metadata;
          set local session_replication_role=origin;
        end loop;
        perform set_config('fs.storage_matrix_checks',checked::text,true);
      end
      $storage_matrix$;
      select current_setting('fs.storage_matrix_checks') as checks;`));
    assert.equal(bucketChecks, identities.length * 6, entry);
    checks += bucketChecks;
  }
  return { identities: identities.length, buckets: Object.keys(fsStorageMatrix.buckets).length, checks, scope: fsStorageMatrix.scope };
}
