import { buildCloudEvent } from '../../batch1/shared/r26-prod-crypto-resilience';
import { type R26StateRow } from '../../batch1/entities/r26-batch1.entities';
import { type CpqQuoteManifest } from '../f55-cpq-quote-pricer/f55-cpq-quote-pricer.service';
import {
  type Pricebook,
  type QuoteLineItem,
} from '../f55-cpq-quote-pricer/f55-cpq-quote-pricer.schema';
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
  requestSignature(record: R26StateRow, request: Record<string, unknown>) {
    this.approvalEvents.publish(
      'R26-F57',
      buildCloudEvent({
        eventType: 'com.meridian.r26.quote.signature_requested.v1',
        source: '/api/v2/r26/f55/cpq-quote-pricer',
        subject: record.id,
        data: request,
      }),
    );
  }
  requestApproval(
    record: R26StateRow,
    manifest: CpqQuoteManifest,
    items: QuoteLineItem[],
  ) {
    this.approvalEvents.publish(
      'R26-F56',
      buildCloudEvent({
        eventType: 'com.meridian.r26.deal_desk.approval_requested.v1',
        source: '/api/v2/r26/f55/cpq-quote-pricer',
        subject: record.id,
        data: {
          tenantId: record.tenantId,
          quoteId: record.id,
          version: record.version,
          opportunityId: manifest.opportunityId,
          quoteDigestSha256: manifest.quoteDigestSha256,
          listPriceCents: manifest.subtotalTcvCents,
          currency: manifest.currency,
          requestedDiscountPct: Math.max(
            ...items.map((item) => item.discountPct),
          ),
        },
      }),
    );
  }

  async publishPricebook(tenantId: string, actorId: string, book: Pricebook) {
    return this.catalogSessions.runInTenantContext(
      tenantId,
      async (manager) => {
        const rows = await manager.query<{ revision: string }[]>(
          'INSERT INTO core.r26_pricebooks(tenant_id,revision,currency,products,published_by) VALUES($1,$2,$3,$4::jsonb,$5) ON CONFLICT DO NOTHING RETURNING revision',
          [
            tenantId,
            book.pricebookVersion,
            book.currency,
            JSON.stringify(book.products),
            actorId,
          ],
        );
        return rows.length === 1;
      },
    );
  }
  async catalog(tenantId: string, version: string, currency: string) {
    return this.catalogSessions.runInTenantContext(
      tenantId,
      async (manager) => {
        const [row] = await manager.query<{ products: unknown }[]>(
          'SELECT products FROM core.r26_pricebooks WHERE tenant_id=$1 AND revision=$2 AND currency=$3',
          [tenantId, version, currency],
        );
        return row?.products;
      },
    );
  }
  constructor(
    @Inject(R26TenantRlsSessionService)
    private readonly catalogSessions: R26TenantRlsSessionService,
    @Inject(R26CloudEventBusService)
    private readonly approvalEvents: R26CloudEventBusService,
  ) {
    super(catalogSessions, approvalEvents, {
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
