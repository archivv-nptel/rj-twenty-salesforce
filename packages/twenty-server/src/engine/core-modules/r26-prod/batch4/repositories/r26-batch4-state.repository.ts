import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F16ApiKeyGrantStateEntity,
  R26F17StoragePartitionCatalogStateEntity,
  R26F18SecurityAuditLedgerStateEntity,
  R26F19OnboardingProgressStateEntity,
  R26F20BillingEntitlementStateEntity,
  R26Batch4CheckpointEntity,
  R26Batch4UsageLedgerEntity,
  type R26Batch4FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch4/entities/r26-batch4.entities';

@Injectable()
export class TypeOrmR26Batch4StateRepository extends R26StateRepository<
  R26Batch4FeatureCode,
  R26Batch4CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F16': R26F16ApiKeyGrantStateEntity,
        'R26-F17': R26F17StoragePartitionCatalogStateEntity,
        'R26-F18': R26F18SecurityAuditLedgerStateEntity,
        'R26-F19': R26F19OnboardingProgressStateEntity,
        'R26-F20': R26F20BillingEntitlementStateEntity,
      },
      ledger: R26Batch4UsageLedgerEntity,
      checkpoints: R26Batch4CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
