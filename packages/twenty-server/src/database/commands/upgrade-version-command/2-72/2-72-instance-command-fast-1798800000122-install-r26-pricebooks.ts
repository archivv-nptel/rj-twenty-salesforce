import { type QueryRunner } from 'typeorm';
import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';
@RegisteredInstanceCommand('2.72.0', 1798800000122)
export class InstallR26PricebooksFastInstanceCommand implements FastInstanceCommand {
 async up(runner:QueryRunner) {
 await runner.query(`
 CREATE TABLE core.r26_pricebooks (
   tenant_id varchar(128) NOT NULL,
   revision varchar(64) NOT NULL,
   currency text NOT NULL CHECK(currency IN ('USD','EUR','GBP','INR')),
   products jsonb NOT NULL CHECK(jsonb_typeof(products)='array' AND jsonb_array_length(products) BETWEEN 1 AND 500),
   published_by varchar(128) NOT NULL,
   published_at timestamptz NOT NULL DEFAULT now(),
   PRIMARY KEY(tenant_id,revision,currency)
 );
 ALTER TABLE core.r26_pricebooks ENABLE ROW LEVEL SECURITY;
 ALTER TABLE core.r26_pricebooks FORCE ROW LEVEL SECURITY;
 CREATE POLICY catalog_read ON core.r26_pricebooks FOR SELECT USING (tenant_id=current_setting('app.tenant_id',true));
 CREATE POLICY catalog_publish ON core.r26_pricebooks FOR INSERT WITH CHECK (tenant_id=current_setting('app.tenant_id',true));`);
 }
 async down(runner:QueryRunner) {await runner.query('DROP TABLE core.r26_pricebooks');}
}
