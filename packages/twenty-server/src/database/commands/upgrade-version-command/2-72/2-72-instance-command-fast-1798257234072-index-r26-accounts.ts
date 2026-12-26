import { type QueryRunner } from 'typeorm';

import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';

@RegisteredInstanceCommand('2.72.0', 1798257234072)
export class IndexR26AccountsFastInstanceCommand implements FastInstanceCommand {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION core.r26_candidate_names(document jsonb) RETURNS text
      LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT SET search_path = pg_catalog AS $body$
        SELECT coalesce(string_agg(lower(c ->> 'name'), ' ' ORDER BY ord), '')
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(document->'candidates') = 'array'
          THEN document->'candidates' ELSE '[]'::jsonb END
        ) WITH ORDINALITY AS rows(c,ord)
      $body$;
      CREATE INDEX "IDX_R26_F68_NAME_LOOKUP" ON core.rj_twenty_salesforce_fuzzy_dedupe_merge_f68
      USING gist (tenant_id, core.r26_candidate_names(payload_json) gist_trgm_ops);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX core."IDX_R26_F68_NAME_LOOKUP";
      DROP FUNCTION core.r26_candidate_names(jsonb);
    `);
  }
}
