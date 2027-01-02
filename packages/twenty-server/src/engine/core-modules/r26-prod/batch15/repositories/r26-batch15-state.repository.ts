import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F71SfdcHubspotMigratorStateEntity,
  R26F72R22RebacRowFieldSecurityStateEntity,
  R26F73RevenueMcpServerStateEntity,
  R26F74GraphqlSqlReadReplicaStateEntity,
  R26F75SovereignResidencyShardsStateEntity,
  R26Batch15CheckpointEntity,
  R26Batch15UsageLedgerEntity,
  type R26Batch15FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch15/entities/r26-batch15.entities';

@Injectable()
export class TypeOrmR26Batch15StateRepository extends R26StateRepository<
  R26Batch15FeatureCode,
  R26Batch15CheckpointEntity
> {
  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly policySessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(policySessions, events, {
      states: {
        'R26-F71': R26F71SfdcHubspotMigratorStateEntity,
        'R26-F72': R26F72R22RebacRowFieldSecurityStateEntity,
        'R26-F73': R26F73RevenueMcpServerStateEntity,
        'R26-F74': R26F74GraphqlSqlReadReplicaStateEntity,
        'R26-F75': R26F75SovereignResidencyShardsStateEntity,
      },
      ledger: R26Batch15UsageLedgerEntity,
      checkpoints: R26Batch15CheckpointEntity,
      parentKey: 'resourceId',
    });
  }

  public visiblePolicies(tenantId: string, owner: string | null, id?: string) {
    return this.policySessions.runInTenantContext(tenantId, (manager) =>
      manager.getRepository(R26F72R22RebacRowFieldSecurityStateEntity).find({
        where: {
          tenantId,
          ...(owner === null ? {} : { createdBy: owner }),
          ...(id === undefined ? {} : { id }),
        },
        order: { createdAt: 'DESC', id: 'DESC' },
        take: id === undefined ? 100 : 1,
      }),
    );
  }
}
