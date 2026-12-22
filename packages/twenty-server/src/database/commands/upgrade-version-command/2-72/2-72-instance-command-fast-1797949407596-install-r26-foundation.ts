import { type QueryRunner } from 'typeorm';

import { RegisteredInstanceCommand } from 'src/engine/core-modules/upgrade/decorators/registered-instance-command.decorator';
import { type FastInstanceCommand } from 'src/engine/core-modules/upgrade/interfaces/fast-instance-command.interface';
import { CreateR26Batch12Tables1765800056000 } from 'src/engine/core-modules/r26-prod/batch12/migrations/1765800056000-create-r26-batch12-tables.migration';
import { CreateR26Batch13Tables1765800061000 } from 'src/engine/core-modules/r26-prod/batch13/migrations/1765800061000-create-r26-batch13-tables.migration';
import { CreateR26Batch14Tables1765800066000 } from 'src/engine/core-modules/r26-prod/batch14/migrations/1765800066000-create-r26-batch14-tables.migration';
import { CreateR26Batch15Tables1765800071000 } from 'src/engine/core-modules/r26-prod/batch15/migrations/1765800071000-create-r26-batch15-tables.migration';
import { CreateR26Batch16Tables1765800076000 } from 'src/engine/core-modules/r26-prod/batch16/migrations/1765800076000-create-r26-batch16-tables.migration';
import { CreateR26Batch1Tables1766100001000 } from 'src/engine/core-modules/r26-prod/batch1/migrations/1766100001000-CreateR26Batch1Tables';
import { CreateR26Batch2Tables1766100002000 } from 'src/engine/core-modules/r26-prod/batch2/migrations/1766100002000-CreateR26Batch2Tables';
import { CreateR26Batch3Tables1766100003000 } from 'src/engine/core-modules/r26-prod/batch3/migrations/1766100003000-CreateR26Batch3Tables';
import { CreateR26Batch4Tables1766100004000 } from 'src/engine/core-modules/r26-prod/batch4/migrations/1766100004000-CreateR26Batch4Tables';
import { CreateR26Batch5Tables1766100005000 } from 'src/engine/core-modules/r26-prod/batch5/migrations/1766100005000-CreateR26Batch5Tables';
import { CreateR26Batch6Tables1766100006000 } from 'src/engine/core-modules/r26-prod/batch6/migrations/1766100006000-CreateR26Batch6Tables';
import { CreateR26Batch7Tables1766100007000 } from 'src/engine/core-modules/r26-prod/batch7/migrations/1766100007000-CreateR26Batch7Tables';
import { CreateR26Batch8Tables1766100008000 } from 'src/engine/core-modules/r26-prod/batch8/migrations/1766100008000-CreateR26Batch8Tables';
import { CreateR26Batch9Tables1766100009000 } from 'src/engine/core-modules/r26-prod/batch9/migrations/1766100009000-CreateR26Batch9Tables';
import { CreateR26Batch10Tables1766100010000 } from 'src/engine/core-modules/r26-prod/batch10/migrations/1766100010000-CreateR26Batch10Tables';
import { CreateR26Batch11Tables1766100011000 } from 'src/engine/core-modules/r26-prod/batch11/migrations/1766100011000-CreateR26Batch11Tables';
import { HardenR26Batches1To15RlsTrgmGin1766100017000 } from 'src/engine/core-modules/r26-prod/batch15/migrations/1766100017000-harden-r26-batches1-15-rls-trgm-gin.migration';
import { R26Runtime1766100018000 } from 'src/engine/core-modules/r26-prod/batch16/migrations/1766100018000-r26-runtime.migration';

// Freeze the list here. Later R26 schema changes need their own instance command.
const STEPS = [
  CreateR26Batch12Tables1765800056000,
  CreateR26Batch13Tables1765800061000,
  CreateR26Batch14Tables1765800066000,
  CreateR26Batch15Tables1765800071000,
  CreateR26Batch16Tables1765800076000,
  CreateR26Batch1Tables1766100001000,
  CreateR26Batch2Tables1766100002000,
  CreateR26Batch3Tables1766100003000,
  CreateR26Batch4Tables1766100004000,
  CreateR26Batch5Tables1766100005000,
  CreateR26Batch6Tables1766100006000,
  CreateR26Batch7Tables1766100007000,
  CreateR26Batch8Tables1766100008000,
  CreateR26Batch9Tables1766100009000,
  CreateR26Batch10Tables1766100010000,
  CreateR26Batch11Tables1766100011000,
  HardenR26Batches1To15RlsTrgmGin1766100017000,
  R26Runtime1766100018000,
] as const;

@RegisteredInstanceCommand('2.72.0', 1797949407596)
export class InstallR26FoundationFastInstanceCommand implements FastInstanceCommand {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const Step of STEPS) {
      await new Step().up(queryRunner);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const Step of [...STEPS].reverse()) {
      await new Step().down(queryRunner);
    }
  }
}
