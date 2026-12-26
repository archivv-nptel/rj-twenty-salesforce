import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F26CommsDeliveryLogStateEntity,
  R26F27EnterpriseScimSyncStateEntity,
  R26F28GraphSyncEntitiesStateEntity,
  R26F29AudioMediaSessionStateEntity,
  R26F30OcrExtractionJobStateEntity,
  R26Batch6CheckpointEntity,
  R26Batch6UsageLedgerEntity,
  type R26Batch6FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch6/entities/r26-batch6.entities';

@Injectable()
export class TypeOrmR26Batch6StateRepository extends R26StateRepository<
  R26Batch6FeatureCode,
  R26Batch6CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F26': R26F26CommsDeliveryLogStateEntity,
        'R26-F27': R26F27EnterpriseScimSyncStateEntity,
        'R26-F28': R26F28GraphSyncEntitiesStateEntity,
        'R26-F29': R26F29AudioMediaSessionStateEntity,
        'R26-F30': R26F30OcrExtractionJobStateEntity,
      },
      ledger: R26Batch6UsageLedgerEntity,
      checkpoints: R26Batch6CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
