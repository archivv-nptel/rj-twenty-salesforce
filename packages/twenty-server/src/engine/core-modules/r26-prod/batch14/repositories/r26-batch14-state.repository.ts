import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F66PartnerPrmDealRegStateEntity,
  R26F67CsRenewalPlaybooksStateEntity,
  R26F68FuzzyDedupeMergeStateEntity,
  R26F69WarehouseReverseEtlStateEntity,
  R26F70AccountEnrichmentWorkerStateEntity,
  R26Batch14CheckpointEntity,
  R26Batch14UsageLedgerEntity,
  type R26Batch14FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch14/entities/r26-batch14.entities';

@Injectable()
export class TypeOrmR26Batch14StateRepository extends R26StateRepository<
  R26Batch14FeatureCode,
  R26Batch14CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F66': R26F66PartnerPrmDealRegStateEntity,
        'R26-F67': R26F67CsRenewalPlaybooksStateEntity,
        'R26-F68': R26F68FuzzyDedupeMergeStateEntity,
        'R26-F69': R26F69WarehouseReverseEtlStateEntity,
        'R26-F70': R26F70AccountEnrichmentWorkerStateEntity,
      },
      ledger: R26Batch14UsageLedgerEntity,
      checkpoints: R26Batch14CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
