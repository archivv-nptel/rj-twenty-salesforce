import {
  Inject,
  Injectable,
  Logger,
  type OnModuleInit,
  type OnModuleDestroy,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { z } from 'zod';
import {
  R26_MEMBERSHIP_LOOKUP_TOKEN,
  type R26MembershipLookupPort,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import { R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { R26F46TerritoryQuotaLedgerService } from './f46-territory-quota-ledger.service';
import { UpdateTerritoryQuotaSchema } from './f46-territory-quota-ledger.schema';

const key = z.string().min(1).max(100);
const row = z.object({
  stage: z.string().optional(),
  territoryGeo: z.string().optional(),
  territorySegment: z.string().optional(),
  city: z.string().nullish(),
  address: z.object({ addressCountry: z.string().nullish() }).nullish(),
  createdAt: z.union([z.date(), z.string()]).optional(),
});
const change = z.object({
  eventId: key,
  recordId: key,
  userId: key,
  properties: z.object({ before: row.optional(), after: row }),
});
const batch = z.object({
  workspaceId: key,
  name: key,
  events: z.array(z.unknown()),
});
const names = [
  'person.created',
  'company.created',
  'lead.created',
  'account.created',
  'opportunity.created',
  'opportunity.updated',
];
const won = (stage?: string) => stage === 'CUSTOMER' || stage === 'CLOSED_WON';

@Injectable()
export class TerritoryRecordListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TerritoryRecordListener.name);
  constructor(
    @Inject(EventEmitter2) private readonly bus: EventEmitter2,
    @Inject(R26TenantRlsSessionService)
    private readonly sessions: R26TenantRlsSessionService,
    @Inject(R26_MEMBERSHIP_LOOKUP_TOKEN)
    private readonly members: R26MembershipLookupPort,
    @Inject(R26F46TerritoryQuotaLedgerService)
    private readonly service: R26F46TerritoryQuotaLedgerService,
  ) {}
  onModuleInit() {
    for (const name of names) {
      this.bus.on(name, this.receive);
    }
  }
  onModuleDestroy() {
    for (const name of names) {
      this.bus.off(name, this.receive);
    }
  }
  private readonly receive = (raw: unknown): unknown => this.routeBatch(raw);
  private async routeBatch(raw: unknown) {
    const parsed = batch.safeParse(raw);
    if (!parsed.success || !names.includes(parsed.data.name)) {
      return;
    }
    const { workspaceId, name, events } = parsed.data;
    for (const event of events) {
      const parsedEvent = change.safeParse(event);
      if (!parsedEvent.success) {
        continue;
      }
      try {
        await this.route(workspaceId, name, parsedEvent.data);
      } catch {
        this.logger.warn(
          'Territory change rejected. Check the active quarter, rule and allocation before replay.',
        );
      }
    }
  }
  private async route(
    tenantId: string,
    name: string,
    event: z.infer<typeof change>,
  ) {
    const { after, before } = event.properties;
    const opportunity = name.startsWith('opportunity.');
    if (
      opportunity &&
      (!won(after.stage) ||
        won(before?.stage) ||
        (name === 'opportunity.updated' && !before))
    ) {
      return;
    }
    const geo =
      after.territoryGeo ?? after.address?.addressCountry ?? after.city;
    if (!geo || !after.territorySegment) {
      return;
    }
    const member = await this.members.findActiveMembership(
      event.userId,
      tenantId,
    );
    if (
      !member?.active ||
      member.userId !== event.userId ||
      member.workspaceId !== tenantId ||
      !member.roles.some((role) => role === 'admin' || role === 'operator')
    ) {
      return;
    }
    const route = { leadGeo: geo, leadSegment: after.territorySegment };
    const target = await this.sessions.runInTenantContext(
      tenantId,
      async (manager) => {
        const sources = opportunity
          ? await manager.query<
              { id: string; version: number; date: string }[]
            >(
              "SELECT id,version,payload_json->>'fxRateDate' AS date FROM core.rj_twenty_salesforce_fx_split_credit_f47 WHERE tenant_id=$1 AND status='COMPLETED' AND payload_json->>'dealId'=$2 LIMIT 2",
              [tenantId, event.recordId],
            )
          : [];
        if (opportunity && sources.length !== 1) {
          return;
        }
        const date = new Date(
          opportunity ? sources[0].date : (after.createdAt ?? Date.now()),
        );
        if (!Number.isFinite(date.valueOf())) {
          return;
        }
        const quarter =
          'FY' +
          date.toISOString().slice(2, 4) +
          '-Q' +
          (1 + Math.floor(date.getUTCMonth() / 3));
        const ledgers = await manager.query<{ id: string; version: number }[]>(
          "SELECT id,version FROM core.rj_twenty_salesforce_territory_quota_ledger_f46 WHERE tenant_id=$1 AND status='ACTIVE' AND payload_json->>'fiscalQuarter'=$2 LIMIT 2",
          [tenantId, quarter],
        );
        if (ledgers.length !== 1) {
          return;
        }
        return { ledger: ledgers[0], source: sources[0] };
      },
    );
    if (!target) {
      return;
    }
    const { ledger, source } = target;
    const input = UpdateTerritoryQuotaSchema.parse({
      expectedVersion: ledger.version,
      ...(source
        ? {
            closedDeal: {
              ...route,
              entryId: event.eventId,
              allocationId: source.id,
              allocationVersion: source.version,
            },
          }
        : { lead: { ...route, leadId: event.recordId } }),
    });
    const { record } = await this.service.updateLedger(
      tenantId,
      event.userId,
      ledger.id,
      input,
    );
    const rows = source
      ? record.payloadJson.history
      : record.payloadJson.assignments;
    if (Array.isArray(rows)) {
      this.bus.emit(
        source ? 'r26.territory.credited' : 'r26.territory.assigned',
        {
          workspaceId: tenantId,
          eventId: event.eventId,
          recordId: event.recordId,
          ledgerId: ledger.id,
          version: record.version,
          ownerRepId: rows[rows.length - 1].ownerRepId,
        },
      );
    }
  }
}
