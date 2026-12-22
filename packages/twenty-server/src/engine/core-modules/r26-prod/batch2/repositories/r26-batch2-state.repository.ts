import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F06HybridSearchStateEntity,
  R26F07WebRtcDialerStateEntity,
  R26F08CrmMigratorStateEntity,
  R26F09RebacIsolationStateEntity,
  R26F10AiRouterDlpStateEntity,
  R26Batch2CheckpointEntity,
  R26Batch2UsageLedgerEntity,
  type R26Batch2FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch2/entities/r26-batch2.entities';

@Injectable()
export class TypeOrmR26Batch2StateRepository extends R26StateRepository<
  R26Batch2FeatureCode,
  R26Batch2CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F06': R26F06HybridSearchStateEntity,
        'R26-F07': R26F07WebRtcDialerStateEntity,
        'R26-F08': R26F08CrmMigratorStateEntity,
        'R26-F09': R26F09RebacIsolationStateEntity,
        'R26-F10': R26F10AiRouterDlpStateEntity,
      },
      ledger: R26Batch2UsageLedgerEntity,
      checkpoints: R26Batch2CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
