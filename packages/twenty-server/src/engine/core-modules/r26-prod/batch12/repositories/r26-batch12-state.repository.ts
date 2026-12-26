import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F56DealDeskApprovalStateEntity,
  R26F57QuoteEsignInvoiceStateEntity,
  R26F58UsageTierEstimatorStateEntity,
  R26F59NativeSalesSequencesStateEntity,
  R26F60SpeedToLeadRouterStateEntity,
  R26Batch12CheckpointEntity,
  R26Batch12UsageLedgerEntity,
  type R26Batch12FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch12/entities/r26-batch12.entities';

@Injectable()
export class TypeOrmR26Batch12StateRepository extends R26StateRepository<
  R26Batch12FeatureCode,
  R26Batch12CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F56': R26F56DealDeskApprovalStateEntity,
        'R26-F57': R26F57QuoteEsignInvoiceStateEntity,
        'R26-F58': R26F58UsageTierEstimatorStateEntity,
        'R26-F59': R26F59NativeSalesSequencesStateEntity,
        'R26-F60': R26F60SpeedToLeadRouterStateEntity,
      },
      ledger: R26Batch12UsageLedgerEntity,
      checkpoints: R26Batch12CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
