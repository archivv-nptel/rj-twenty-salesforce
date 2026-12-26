import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F36RegionalShardDirectoryStateEntity,
  R26F37EcosystemFederationLinkStateEntity,
  R26F38WebWorkspaceSessionStateEntity,
  R26F39DesktopSyncStateEntity,
  R26F40PlatformIntegrationBindingStateEntity,
  R26Batch8CheckpointEntity,
  R26Batch8UsageLedgerEntity,
  type R26Batch8FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch8/entities/r26-batch8.entities';

@Injectable()
export class TypeOrmR26Batch8StateRepository extends R26StateRepository<
  R26Batch8FeatureCode,
  R26Batch8CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F36': R26F36RegionalShardDirectoryStateEntity,
        'R26-F37': R26F37EcosystemFederationLinkStateEntity,
        'R26-F38': R26F38WebWorkspaceSessionStateEntity,
        'R26-F39': R26F39DesktopSyncStateEntity,
        'R26-F40': R26F40PlatformIntegrationBindingStateEntity,
      },
      ledger: R26Batch8UsageLedgerEntity,
      checkpoints: R26Batch8CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
