import { type QueryRunner } from 'typeorm';
import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';

@RegisteredInstanceCommand('2.72.0', 1798767445348)
export class CacheR26FxRatesFastInstanceCommand implements FastInstanceCommand {
  async up(runner:QueryRunner) {
    await runner.query(`
      CREATE TABLE core.r26_fx_rates (
        tenant_id varchar(128) NOT NULL,
        provider text NOT NULL CHECK (provider IN ('ECB','FED')),
        source_ccy text NOT NULL CHECK(source_ccy ~ '^[A-Z]{3}$'),
        base_ccy text NOT NULL CHECK(base_ccy ~ '^[A-Z]{3}$'),
        rate_date date NOT NULL,
        rate numeric(20,8) NOT NULL CHECK(rate > 0 AND rate < 1000000000000),
        fetched_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(tenant_id,provider,source_ccy,base_ccy,rate_date)
      );
      ALTER TABLE core.r26_fx_rates ENABLE ROW LEVEL SECURITY;
      ALTER TABLE core.r26_fx_rates FORCE ROW LEVEL SECURITY;
      CREATE POLICY fx_read ON core.r26_fx_rates FOR SELECT USING (tenant_id=current_setting('app.tenant_id',true));
      CREATE POLICY fx_insert ON core.r26_fx_rates FOR INSERT WITH CHECK (tenant_id=current_setting('app.tenant_id',true));
    `);
  }
  async down(runner:QueryRunner) {
    await runner.query('DROP TABLE core.r26_fx_rates');
  }
}
