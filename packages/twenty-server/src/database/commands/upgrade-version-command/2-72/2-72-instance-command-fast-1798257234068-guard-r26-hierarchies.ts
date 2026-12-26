import { type QueryRunner } from 'typeorm';
import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';
@RegisteredInstanceCommand('2.72.0', 1798257234068)
export class GuardR26HierarchiesFastInstanceCommand implements FastInstanceCommand {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE OR REPLACE FUNCTION core.r26_check_account_graph() RETURNS trigger LANGUAGE plpgsql AS $body$
DECLARE graph jsonb := NEW.payload_json #> '{rawInput,accounts}';
BEGIN
 IF graph IS NULL THEN RETURN NEW; END IF;
 IF jsonb_typeof(graph)<>'array' OR jsonb_array_length(graph) NOT BETWEEN 1 AND 500 THEN
 RAISE EXCEPTION 'Invalid account graph' USING ERRCODE='23514';
 END IF;
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(graph) AS item WHERE item->>'arrVisibilityMasked'='true' AND (item->>'annualRecurringRevenueUsd')::numeric<>0) THEN RAISE EXCEPTION 'Masked amounts must be removed' USING ERRCODE='23514'; END IF; IF EXISTS (
 WITH RECURSIVE vertices AS (
 SELECT entry->>'accountId' AS key,entry->>'parentAccountId' AS parent
 FROM jsonb_array_elements(graph) AS entry
 ), walk AS (
 SELECT key,parent,1 AS depth FROM vertices WHERE parent IS NULL
 UNION ALL
 SELECT child.key,child.parent,walk.depth+1 FROM vertices child JOIN walk ON child.parent=walk.key WHERE walk.depth<5
 )
 SELECT 1 WHERE (SELECT count(DISTINCT key) FROM vertices)<>jsonb_array_length(graph)
 OR (SELECT count(DISTINCT key) FROM walk)<>jsonb_array_length(graph)
 ) THEN RAISE EXCEPTION 'Account graph contains duplicate, cycle, orphan or excessive depth' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $body$;
CREATE TRIGGER r26_account_graph BEFORE INSERT OR UPDATE OF payload_json ON core.rj_twenty_salesforce_account_hierarchy_whitespace_f64 FOR EACH ROW EXECUTE FUNCTION core.r26_check_account_graph()`);
  }
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER r26_account_graph ON core.rj_twenty_salesforce_account_hierarchy_whitespace_f64;DROP FUNCTION core.r26_check_account_graph();`,
    );
  }
}
