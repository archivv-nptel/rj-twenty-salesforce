import { Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F01TerritoryRebacStateEntity,
  R26F02DealToCashStateEntity,
  R26F03AccountResearchStateEntity,
  R26F04EmailEdgeSyncStateEntity,
  R26F05RevenueForecastStateEntity,
  R26Batch1CheckpointEntity,
  R26Batch1UsageLedgerEntity,
  type R26FeatureCode,
  type R26StateRow,
  type R26StateStatus,
} from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
export interface CreateStateInput {
  tenantId: string;
  idempotencyKey: string;
  requestPayload?: Record<string, unknown>;
  actorId: string;
  status: R26StateStatus;
  payloadJson: Record<string, unknown>;
  stage?: string;
  unitsConsumed?: number;
}

export interface UpdateStateInput {
  tenantId: string;
  id: string;
  actorId: string;
  expectedVersion: number;
  status?: R26StateStatus;
  payloadJson: Record<string, unknown>;
  stage?: string;
  unitsConsumed?: number;
}

export interface UpsertStateResult {
  record: R26StateRow;
  replayed: boolean;
  checkpointId: string | null;
}

export interface R26FeatureStateStorePort {
  createIdempotent(
    featureCode: R26FeatureCode,
    input: CreateStateInput,
  ): Promise<UpsertStateResult>;
  findById(
    featureCode: R26FeatureCode,
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null>;
  listByTenant(
    featureCode: R26FeatureCode,
    tenantId: string,
    limit?: number,
  ): Promise<R26StateRow[]>;
  updateOptimistic(
    featureCode: R26FeatureCode,
    input: UpdateStateInput,
  ): Promise<R26StateRow>;
  deleteCascading(
    featureCode: R26FeatureCode,
    tenantId: string,
    id: string,
    actorId: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }>;
  listCheckpoints(
    featureCode: R26FeatureCode,
    tenantId: string,
    parentStateId: string,
  ): Promise<R26Batch1CheckpointEntity[]>;
  getUsageSummary(
    featureCode: R26FeatureCode,
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }>;
}

@Injectable()
export class TypeOrmR26Batch1StateRepository
  extends R26StateRepository<R26FeatureCode, R26Batch1CheckpointEntity>
  implements R26FeatureStateStorePort
{
  constructor(
    @Inject(R26TenantRlsSessionService) sessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sessions, events, {
      states: {
        'R26-F01': R26F01TerritoryRebacStateEntity,
        'R26-F02': R26F02DealToCashStateEntity,
        'R26-F03': R26F03AccountResearchStateEntity,
        'R26-F04': R26F04EmailEdgeSyncStateEntity,
        'R26-F05': R26F05RevenueForecastStateEntity,
      },
      ledger: R26Batch1UsageLedgerEntity,
      checkpoints: R26Batch1CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
