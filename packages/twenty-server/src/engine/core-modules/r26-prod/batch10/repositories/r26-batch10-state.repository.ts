import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F46TerritoryQuotaLedgerStateEntity,
  R26F47FxSplitCreditStateEntity,
  R26F48PipelineSlippageWaterfallStateEntity,
  R26F49RenewalCohortEngineStateEntity,
  R26F50CallMeddpiccPopulatorStateEntity,
  R26Batch10CheckpointEntity,
  R26Batch10UsageLedgerEntity,
  type R26Batch10FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';

@Injectable()
export class TypeOrmR26Batch10StateRepository extends R26StateRepository<
  R26Batch10FeatureCode,
  R26Batch10CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F46': R26F46TerritoryQuotaLedgerStateEntity,
        'R26-F47': R26F47FxSplitCreditStateEntity,
        'R26-F48': R26F48PipelineSlippageWaterfallStateEntity,
        'R26-F49': R26F49RenewalCohortEngineStateEntity,
        'R26-F50': R26F50CallMeddpiccPopulatorStateEntity,
      },
      ledger: R26Batch10UsageLedgerEntity,
      checkpoints: R26Batch10CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
