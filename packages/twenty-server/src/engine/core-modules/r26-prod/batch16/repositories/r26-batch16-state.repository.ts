import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F76MobileFieldSalesCompanionStateEntity,
  R26F77HighScalePartitionedPostgresStateEntity,
  R26F78AiRevopsPipelineHygieneBotStateEntity,
  R26F79OpenWeightAiModelResearchStateEntity,
  R26F80AutonomousNlAiExecutionStateEntity,
  R26Batch16CheckpointEntity,
  R26Batch16UsageLedgerEntity,
  type R26Batch16FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';

@Injectable()
export class TypeOrmR26Batch16StateRepository extends R26StateRepository<
  R26Batch16FeatureCode,
  R26Batch16CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F76': R26F76MobileFieldSalesCompanionStateEntity,
        'R26-F77': R26F77HighScalePartitionedPostgresStateEntity,
        'R26-F78': R26F78AiRevopsPipelineHygieneBotStateEntity,
        'R26-F79': R26F79OpenWeightAiModelResearchStateEntity,
        'R26-F80': R26F80AutonomousNlAiExecutionStateEntity,
      },
      ledger: R26Batch16UsageLedgerEntity,
      checkpoints: R26Batch16CheckpointEntity,
      parentKey: 'resourceId',
    });
  }
}
