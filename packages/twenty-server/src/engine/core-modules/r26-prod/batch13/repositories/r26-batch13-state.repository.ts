import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F61MultiTouchAttributionStateEntity,
  R26F62BuyingIntentFeedStateEntity,
  R26F63OutboundAbTestingStateEntity,
  R26F64AccountHierarchyWhitespaceStateEntity,
  R26F65SupportHealthSidebarStateEntity,
  R26Batch13CheckpointEntity,
  R26Batch13UsageLedgerEntity,
  type R26Batch13FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch13/entities/r26-batch13.entities';

@Injectable()
export class TypeOrmR26Batch13StateRepository extends R26StateRepository<
  R26Batch13FeatureCode,
  R26Batch13CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F61': R26F61MultiTouchAttributionStateEntity,
        'R26-F62': R26F62BuyingIntentFeedStateEntity,
        'R26-F63': R26F63OutboundAbTestingStateEntity,
        'R26-F64': R26F64AccountHierarchyWhitespaceStateEntity,
        'R26-F65': R26F65SupportHealthSidebarStateEntity,
      },
      ledger: R26Batch13UsageLedgerEntity,
      checkpoints: R26Batch13CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
