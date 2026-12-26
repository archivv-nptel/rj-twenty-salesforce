import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F41PolymorphicObjectRollupStateEntity,
  R26F42FormulaDagFieldStateEntity,
  R26F43BitemporalRecordHistoryStateEntity,
  R26F44SandboxSchemaPromotionStateEntity,
  R26F45HierarchicalForecastStateEntity,
  R26Batch9CheckpointEntity,
  R26Batch9UsageLedgerEntity,
  type R26Batch9FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';

@Injectable()
export class TypeOrmR26Batch9StateRepository extends R26StateRepository<
  R26Batch9FeatureCode,
  R26Batch9CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F41': R26F41PolymorphicObjectRollupStateEntity,
        'R26-F42': R26F42FormulaDagFieldStateEntity,
        'R26-F43': R26F43BitemporalRecordHistoryStateEntity,
        'R26-F44': R26F44SandboxSchemaPromotionStateEntity,
        'R26-F45': R26F45HierarchicalForecastStateEntity,
      },
      ledger: R26Batch9UsageLedgerEntity,
      checkpoints: R26Batch9CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
