import { type RateKey } from '../f47-fx-split-credit/dated-rate';
import { ConflictException, Inject, Injectable } from '@nestjs/common';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';
import { R26StateRepository } from 'src/engine/core-modules/r26-prod/storage/r26-state.repository';
import {
  R26F46TerritoryQuotaLedgerStateEntity,
  R26F47FxSplitCreditStateEntity,
  R26F48PipelineSlippageWaterfallStateEntity,
  R26F49RenewalCohortEngineStateEntity,
  R26F50CallMeddpiccPopulatorStateEntity,
  R26Batch10CheckpointEntity,
  R26Batch10UsageLedgerEntity,
  type R26Batch10FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch10/entities/r26-batch10.entities';

@Injectable()
export class TypeOrmR26Batch10StateRepository extends R26StateRepository<
  R26Batch10FeatureCode,
  R26Batch10CheckpointEntity
> {
  async lockDailyRates(
    tenantId: string,
    quotes: readonly (RateKey & { lockedFxRate: number })[],
  ) {
    return this.rateSessions.runInTenantContext(tenantId, async (manager) => {
      const locked = [];
      for (const quote of quotes) {
        const args = [
          tenantId,
          quote.fxRateSource,
          quote.sourceCurrency,
          quote.baseCurrency,
          quote.fxRateDate,
        ];
        await manager.query(
          'INSERT INTO core.r26_fx_rates(tenant_id,provider,source_ccy,base_ccy,rate_date,rate) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
          [...args, quote.lockedFxRate],
        );
        const [row] = await manager.query<{ rate: string }[]>(
          'SELECT rate FROM core.r26_fx_rates WHERE tenant_id=$1 AND provider=$2 AND source_ccy=$3 AND base_ccy=$4 AND rate_date=$5',
          args,
        );
        if (!row || Number(row.rate) !== quote.lockedFxRate) {
          throw new ConflictException(
            'A different rate is already locked for this date',
          );
        }
        locked.push({ ...quote, lockedFxRate: Number(row.rate) });
      }
      return locked;
    });
  }

  async datedRate(tenantId: string, key: RateKey, fresh?: number) {
    const args = [
      tenantId,
      key.fxRateSource,
      key.sourceCurrency,
      key.baseCurrency,
      key.fxRateDate,
    ];
    return this.rateSessions.runInTenantContext(tenantId, async (manager) => {
      if (fresh !== undefined) {
        await manager.query(
          'INSERT INTO core.r26_fx_rates(tenant_id,provider,source_ccy,base_ccy,rate_date,rate) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING',
          [...args, fresh],
        );
      }
      const [row] = await manager.query<{ rate: string }[]>(
        'SELECT rate FROM core.r26_fx_rates WHERE tenant_id=$1 AND provider=$2 AND source_ccy=$3 AND base_ccy=$4 AND rate_date=$5',
        args,
      );
      return row ? Number(row.rate) : undefined;
    });
  }
  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly rateSessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService) events: R26CloudEventBusService,
  ) {
    super(rateSessions, events, {
      states: {
        'R26-F46': R26F46TerritoryQuotaLedgerStateEntity,
        'R26-F47': R26F47FxSplitCreditStateEntity,
        'R26-F48': R26F48PipelineSlippageWaterfallStateEntity,
        'R26-F49': R26F49RenewalCohortEngineStateEntity,
        'R26-F50': R26F50CallMeddpiccPopulatorStateEntity,
      },
      ledger: R26Batch10UsageLedgerEntity,
      checkpoints: R26Batch10CheckpointEntity,
      parentKey: 'parentStateId',
    });
  }
}
