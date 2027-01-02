import {type DataSource,type QueryRunner} from 'typeorm';
import {RegisteredInstanceCommand} from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import {type SlowInstanceCommand} from 'src/engine/core-modules/upgrade/interfaces/slow-instance-command.interface';

@RegisteredInstanceCommand('2.72.0',1798800000123,{type:"slow"})
export class ProjectR26AttributionTouchesSlowInstanceCommand implements SlowInstanceCommand {
 async runDataMigration(dataSource:DataSource){
  await dataSource.transaction(async manager=>{
    if(!manager.queryRunner){throw new Error('Missing upgrade transaction');}
    await this.up(manager.queryRunner);
  });
  for(;;){
    const records=await dataSource.query<{id:string}[]>(`
      WITH remaining AS (
        SELECT l.id FROM core.rj_twenty_salesforce_multi_touch_attribution_f61 l
        WHERE l.payload_json->>'consentReceiptId' LIKE 'v1.%'
          AND l.payload_json->>'revoked' IS DISTINCT FROM 'true'
          AND NOT EXISTS (SELECT 1 FROM core.r26_attribution_touches t
                          WHERE t.tenant_id=l.tenant_id AND t.ledger_id=l.id AND t.revision=l.version)
        ORDER BY l.id LIMIT 250 FOR UPDATE
      ), applied AS (
        UPDATE core.rj_twenty_salesforce_multi_touch_attribution_f61 l
        SET payload_json=l.payload_json FROM remaining WHERE remaining.id=l.id RETURNING l.id
      ) SELECT id FROM applied
    `);
    if(records.length<250){return;}
  }
 }
 async up(runner:QueryRunner){
   const [state]=await runner.query("SELECT to_regclass('core.r26_attribution_touches') IS NOT NULL AS installed");
   if(state.installed){return;}
   await runner.query(`
   CREATE TABLE core.r26_attribution_touches(
     tenant_id varchar(128) NOT NULL,
     ledger_id uuid NOT NULL REFERENCES core.rj_twenty_salesforce_multi_touch_attribution_f61(id) ON DELETE CASCADE,
     revision integer NOT NULL,
     deal_id text NOT NULL, account_id text NOT NULL, touch_id text NOT NULL,
     source text NOT NULL, channel text NOT NULL, occurred_at timestamptz NOT NULL,
     currency text NOT NULL, revenue_cents bigint NOT NULL CHECK (revenue_cents>=0),
     PRIMARY KEY(tenant_id,ledger_id,touch_id),
     CONSTRAINT r26_deal_attribution_single_ledger EXCLUDE USING gist
       (tenant_id WITH =, deal_id WITH =,ledger_id WITH <>)
   );
   CREATE INDEX r26_attribution_source_time ON core.r26_attribution_touches(tenant_id,source,occurred_at);
   ALTER TABLE core.r26_attribution_touches ENABLE ROW LEVEL SECURITY;
   ALTER TABLE core.r26_attribution_touches FORCE ROW LEVEL SECURITY;
   CREATE POLICY r26_touch_workspace ON core.r26_attribution_touches
     USING (tenant_id=current_setting('app.tenant_id',true))
     WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
   CREATE FUNCTION core.r26_sync_touches() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $body$
   DECLARE projected integer; total bigint; workspace varchar:=NEW.tenant_id;
           ledger uuid:=NEW.id; revision_no integer:=NEW.version; payload jsonb:=NEW.payload_json;
   BEGIN
     DELETE FROM core.r26_attribution_touches WHERE tenant_id=workspace AND ledger_id=ledger;
     IF payload->>'consentReceiptId' IS NULL OR payload->>'consentReceiptId' NOT LIKE 'v1.%'
         OR payload->>'revoked'='true' THEN RETURN NEW; END IF;
     WITH touches AS (
       INSERT INTO core.r26_attribution_touches(tenant_id,ledger_id,revision,deal_id,account_id,touch_id,source,channel,occurred_at,currency,revenue_cents)
       SELECT workspace,ledger,revision_no,payload->>'dealId',payload->>'accountId',t->>'touchId',
              t->>'source',t->>'channel',(t->>'occurredAtIso')::timestamptz,
              payload->>'currency',(a->>'attributedRevenueCents')::bigint
       FROM jsonb_array_elements(payload->'touchpoints') t
       JOIN jsonb_array_elements(payload#>'{attribution,allocations}') a
         ON t->>'touchId'=a->>'touchId' AND t->>'source'=a->>'source' AND t->>'channel'=a->>'channel'
       RETURNING revenue_cents
     )
     SELECT count(*),sum(revenue_cents) INTO projected,total FROM touches;
     IF projected=0 OR projected<>jsonb_array_length(payload->'touchpoints')
         OR projected<>jsonb_array_length(payload#>'{attribution,allocations}')
         OR total IS DISTINCT FROM (payload->>'revenueCents')::bigint THEN
       RAISE EXCEPTION 'Invalid allocation total or missing source' USING ERRCODE='23514';
     END IF;
     RETURN NEW;
   END $body$;
   CREATE TRIGGER r26_sync_touches AFTER INSERT OR UPDATE OF payload_json,version ON core.rj_twenty_salesforce_multi_touch_attribution_f61
     FOR EACH ROW EXECUTE FUNCTION core.r26_sync_touches();
   `);
 }
 async down(runner:QueryRunner){
   await runner.query(`
     DROP TRIGGER r26_sync_touches ON core.rj_twenty_salesforce_multi_touch_attribution_f61;
     DROP FUNCTION core.r26_sync_touches();
     DROP TABLE core.r26_attribution_touches;
   `);
 }
}
