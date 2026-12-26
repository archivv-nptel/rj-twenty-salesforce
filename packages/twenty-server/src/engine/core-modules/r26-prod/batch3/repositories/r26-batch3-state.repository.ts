import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F11TelemetrySloWindowStateEntity,
  R26F12McpToolInvocationStateEntity,
  R26F13CloudEventsOutboxStateEntity,
  R26F14SearchSyncCheckpointStateEntity,
  R26F15CiQualitySnapshotStateEntity,
  R26Batch3CheckpointEntity,
  R26Batch3UsageLedgerEntity,
  type R26Batch3FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch3/entities/r26-batch3.entities';

@Injectable()
export class TypeOrmR26Batch3StateRepository extends R26StateRepository<
  R26Batch3FeatureCode,
  R26Batch3CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F11': R26F11TelemetrySloWindowStateEntity,
        'R26-F12': R26F12McpToolInvocationStateEntity,
        'R26-F13': R26F13CloudEventsOutboxStateEntity,
        'R26-F14': R26F14SearchSyncCheckpointStateEntity,
        'R26-F15': R26F15CiQualitySnapshotStateEntity,
      },
      ledger: R26Batch3UsageLedgerEntity,
      checkpoints: R26Batch3CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
