import {
  R26F46TerritoryQuotaLedgerStateEntity,
  R26F47FxSplitCreditStateEntity,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';
import { R26F55CpqQuotePricerStateEntity } from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';
import {
  BadRequestException,
  NotFoundException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F41PolymorphicObjectRollupStateEntity,
  R26F42FormulaDagFieldStateEntity,
  R26F43BitemporalRecordHistoryStateEntity,
  R26F44SandboxSchemaPromotionStateEntity,
  R26F45HierarchicalForecastStateEntity,
  R26Batch9CheckpointEntity,
  R26Batch9UsageLedgerEntity,
  type R26Batch9FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch9/entities/r26-batch9.entities';

@Injectable()
export class TypeOrmR26Batch9StateRepository extends R26StateRepository<
  R26Batch9FeatureCode,
  R26Batch9CheckpointEntity
> {
  async formulaSource(tenantId: string, objectApiName: string, id: string) {
    return this.sourceSessions.runInTenantContext(tenantId, async (manager) => {
      const where = { tenantId, id };
      const record =
        objectApiName === 'Quote'
          ? await manager.findOneBy(R26F55CpqQuotePricerStateEntity, where)
          : objectApiName === 'QuotaLedger'
            ? await manager.findOneBy(
                R26F46TerritoryQuotaLedgerStateEntity,
                where,
              )
            : objectApiName === 'FxCredit'
              ? await manager.findOneBy(R26F47FxSplitCreditStateEntity, where)
              : undefined;
      if (record === undefined) {
        throw new BadRequestException('Unsupported formula source');
      }
      if (!record || !['ACTIVE', 'COMPLETED'].includes(record.status)) {
        throw new NotFoundException('Formula source unavailable');
      }
      const data = (
        objectApiName === 'FxCredit'
          ? record.payloadJson
          : record.payloadJson.manifest
      ) as Record<string, unknown> | undefined;
      const names =
        objectApiName === 'Quote'
          ? [
              'netTcvCents',
              'netAcvCents',
              'totalDiscountCents',
              'subtotalTcvCents',
            ]
          : objectApiName === 'QuotaLedger'
            ? ['totalQuotaUsd', 'totalAttainedUsd', 'attainmentPct']
            : [
                'amountSource',
                'lockedFxRate',
                'normalizedBaseCents',
                'normalizedBaseAmount',
              ];
      const bindings: Record<string, number> = {};
      for (const key of names) {
        const value = data?.[key];
        if (typeof value === 'number' && Number.isFinite(value)) {
          bindings[key] = value;
        }
      }
      return { bindings, version: record.version };
    });
  }

  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly sourceSessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(sourceSessions, events, {
      states: {
        'R26-F41': R26F41PolymorphicObjectRollupStateEntity,
        'R26-F42': R26F42FormulaDagFieldStateEntity,
        'R26-F43': R26F43BitemporalRecordHistoryStateEntity,
        'R26-F44': R26F44SandboxSchemaPromotionStateEntity,
        'R26-F45': R26F45HierarchicalForecastStateEntity,
      },
      ledger: R26Batch9UsageLedgerEntity,
      checkpoints: R26Batch9CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
