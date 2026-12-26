import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F31DeploymentReleaseMetaStateEntity,
  R26F32InstalledExtensionStateEntity,
  R26F33I18nOverrideBundleStateEntity,
  R26F34MobileSyncCursorStateEntity,
  R26F35AutonomousAgentRunStateEntity,
  R26Batch7CheckpointEntity,
  R26Batch7UsageLedgerEntity,
  type R26Batch7FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch7/entities/r26-batch7.entities';

@Injectable()
export class TypeOrmR26Batch7StateRepository extends R26StateRepository<
  R26Batch7FeatureCode,
  R26Batch7CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F31': R26F31DeploymentReleaseMetaStateEntity,
        'R26-F32': R26F32InstalledExtensionStateEntity,
        'R26-F33': R26F33I18nOverrideBundleStateEntity,
        'R26-F34': R26F34MobileSyncCursorStateEntity,
        'R26-F35': R26F35AutonomousAgentRunStateEntity,
      },
      ledger: R26Batch7UsageLedgerEntity,
      checkpoints: R26Batch7CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
