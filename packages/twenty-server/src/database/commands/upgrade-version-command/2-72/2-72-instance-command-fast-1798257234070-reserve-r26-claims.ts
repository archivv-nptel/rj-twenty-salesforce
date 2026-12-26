import { type QueryRunner } from 'typeorm';
import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';
@RegisteredInstanceCommand('2.72.0', 1798257234070)
export class ReserveR26ClaimsFastInstanceCommand implements FastInstanceCommand {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE core.rj_twenty_salesforce_partner_prm_deal_reg_f66
 ADD CONSTRAINT r26_domain_window EXCLUDE USING gist
 (tenant_id WITH =, (payload_json #>> '{registration,normalizedProspectDomain}') WITH =,
 int8range((payload_json->>'protectedFrom')::bigint,(payload_json->>'protectedUntil')::bigint,'[)') WITH &&)
 WHERE (status <> 'FAILED' AND payload_json ? 'registration');`);
  }
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE core.rj_twenty_salesforce_partner_prm_deal_reg_f66 DROP CONSTRAINT r26_domain_window;`,
    );
  }
}
