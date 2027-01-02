import { CacheR26FxRatesFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1798800000121-cache-r26-fx-rates';
import { IndexR26AccountsFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1798257234072-index-r26-accounts';
import { ProjectR26AttributionTouchesSlowInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-slow-1798800000123-project-r26-attribution-touches';
import { MaterializeR26FormulasSlowInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-slow-1798800000120-materialize-r26-formulas';
import { strict as assert } from 'node:assert';
import { type DataSource } from 'typeorm';
import { ReserveR26ClaimsFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1798257234070-reserve-r26-claims';
import { GuardR26HierarchiesFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1798257234068-guard-r26-hierarchies';
import { InstallR26PricebooksFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1798800000122-install-r26-pricebooks';
import { InstallR26FoundationFastInstanceCommand } from 'src/database/commands/upgrade-version-command/2-72/2-72-instance-command-fast-1797949407596-install-r26-foundation';
import { getRegisteredInstanceCommandMetadata } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';

export async function verifyR26Upgrade(
  owner: DataSource,
  report: (...parts: unknown[]) => void,
) {
  const upgrade = new InstallR26FoundationFastInstanceCommand();
  assert.deepEqual(
    getRegisteredInstanceCommandMetadata(
      InstallR26FoundationFastInstanceCommand,
    ),
    {
      version: '2.72.0',
      type: 'fast',
      timestamp: 1797949407596,
    },
  );
  const command = async (action: 'up' | 'down') => {
    await owner.transaction(async (manager) => {
      assert.ok(manager.queryRunner);
      await upgrade[action](manager.queryRunner);
    });
  };
  const tableCount = async () => {
    const [row] = await owner.query(
      "SELECT count(*) FROM pg_tables WHERE schemaname='core' AND (tablename LIKE 'rj_twenty_salesforce_%' OR tablename LIKE 'r26_%')",
    );
    return Number(row.count);
  };
  // Exercise the host upgrade entry point and a failed upgrade in addition to the individual migrations.
  await owner.query('ALTER TABLE core."apiKey" RENAME TO "offlineKey"');
  await assert.rejects(command('up'), { code: '42P01' });
  assert.equal(await tableCount(), 0);
  await owner.query('ALTER TABLE core."offlineKey" RENAME TO "apiKey"');
  await command('up');
  assert.equal(await tableCount(), 115);
  await command('down');
  assert.equal(await tableCount(), 0);
  report(
    'PASS registered 2.72 instance upgrade, atomic failure rollback and reverse order',
  );
  assert.equal(owner.migrations.length, 18);
  assert.equal((await owner.runMigrations()).length, 18);
  for (let pending = owner.migrations.length; pending > 0; pending--) {
    await owner.undoLastMigration({ transaction: 'all' });
  }
  assert.equal((await owner.runMigrations()).length, 18);
  assert.equal((await owner.runMigrations()).length, 0);
  for (const Step of [
    GuardR26HierarchiesFastInstanceCommand,
    ReserveR26ClaimsFastInstanceCommand,
    IndexR26AccountsFastInstanceCommand,
    MaterializeR26FormulasSlowInstanceCommand,
    CacheR26FxRatesFastInstanceCommand,
    InstallR26PricebooksFastInstanceCommand,
    ProjectR26AttributionTouchesSlowInstanceCommand,
  ]) {
    const step = new Step();
    await owner.transaction(async (manager) => {
      assert.ok(manager.queryRunner);
      await step.up(manager.queryRunner);
      await step.down(manager.queryRunner);
      await step.up(manager.queryRunner);
    });
    report('PASS up/down/up', Step.name);
  }
}
