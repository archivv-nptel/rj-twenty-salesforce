import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F51BuyerCommitteeGraphStateEntity,
  R26F52MutualActionPlanStateEntity,
  R26F53CompetitiveWinLossStateEntity,
  R26F54RelationshipDecayScorerStateEntity,
  R26F55CpqQuotePricerStateEntity,
  R26Batch11CheckpointEntity,
  R26Batch11UsageLedgerEntity,
  type R26Batch11FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';

@Injectable()
export class TypeOrmR26Batch11StateRepository extends R26StateRepository<
  R26Batch11FeatureCode,
  R26Batch11CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F51': R26F51BuyerCommitteeGraphStateEntity,
        'R26-F52': R26F52MutualActionPlanStateEntity,
        'R26-F53': R26F53CompetitiveWinLossStateEntity,
        'R26-F54': R26F54RelationshipDecayScorerStateEntity,
        'R26-F55': R26F55CpqQuotePricerStateEntity,
      },
      ledger: R26Batch11UsageLedgerEntity,
      checkpoints: R26Batch11CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
