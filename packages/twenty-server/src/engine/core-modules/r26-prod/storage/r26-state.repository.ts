import { companies, reparent, restore } from './native-crm';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import {
  type EntityManager,
  type EntityTarget,
  type ObjectLiteral,
} from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type CreateStateInput,
  type UpdateStateInput,
  type UpsertStateResult,
} from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  buildCloudEvent,
  computeSha256AuditChecksum,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import { type R26TenantRlsSessionService } from 'src/engine/core-modules/r26-prod/security/r26-prod-rls-session.service';
import { type R26CloudEventBusService } from 'src/engine/core-modules/r26-prod/security/r26-prod-cloudevent-bus.service';

type Mutation = 'CREATE' | 'UPDATE' | 'DELETE';
type EntitySet<TFeature extends string, TCheckpoint extends ObjectLiteral> = {
  states: Record<TFeature, EntityTarget<R26StateRow>>;
  ledger: EntityTarget<ObjectLiteral>;
  checkpoints: EntityTarget<TCheckpoint>;
  parentKey: 'resourceId' | 'parentStateId';
};

export class R26StateRepository<
  TFeature extends string,
  TCheckpoint extends ObjectLiteral,
> {
  constructor(
    private readonly sessions: R26TenantRlsSessionService,
    private readonly events: R26CloudEventBusService,
    private readonly entities: EntitySet<TFeature, TCheckpoint>,
  ) {}

  // Hash the same JSON representation PostgreSQL will return on a later read.
  public companyRecords(tenant: string, ids: string[]) {
    return this.sessions.runInTenantContext(tenant, (manager) =>
      companies(manager, tenant, ids),
    );
  }
  private persistedPayload(
    input: Record<string, unknown>,
  ): Record<string, unknown> {
    let value: unknown;
    try {
      value = JSON.parse(JSON.stringify(input));
    } catch {
      throw new BadRequestException('State must be JSON serializable');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new BadRequestException('Expected a JSON object');
    }
    return value as Record<string, unknown>;
  }

  private states(manager: EntityManager, featureCode: TFeature) {
    if (
      !Object.prototype.hasOwnProperty.call(this.entities.states, featureCode)
    ) {
      throw new BadRequestException('Unknown feature');
    }
    return manager.getRepository<R26StateRow>(
      this.entities.states[featureCode],
    );
  }

  private parent(tenantId: string, featureCode: TFeature, id: string) {
    return { tenantId, featureCode, [this.entities.parentKey]: id };
  }

  private async ledger(
    manager: EntityManager,
    featureCode: TFeature,
    record: R26StateRow,
    actorId: string,
    action: Mutation,
    unitsConsumed: number,
  ) {
    if (
      !Number.isSafeInteger(unitsConsumed) ||
      unitsConsumed < 0 ||
      unitsConsumed > 2147483647
    ) {
      throw new BadRequestException('Invalid usage units');
    }
    const entry = {
      tenantId: record.tenantId,
      featureCode,
      resourceId: record.id,
      actorId,
      unitsConsumed,
    };
    const checksum = computeSha256AuditChecksum(
      { ...entry, action },
      record.auditChecksum,
    );
    await manager.getRepository(this.entities.ledger).insert({
      ...entry,
      ...(this.entities.parentKey === 'resourceId'
        ? { operation: action, entryChecksum: checksum }
        : { action, auditChecksum: checksum }),
    });
  }

  private async checkpoint(
    manager: EntityManager,
    featureCode: TFeature,
    record: R26StateRow,
    stage: string,
    metadataJson: Record<string, unknown>,
  ) {
    const id = randomUUID();
    await manager
      .getRepository<ObjectLiteral>(this.entities.checkpoints)
      .insert({
        id,
        ...this.parent(record.tenantId, featureCode, record.id),
        sequenceNo: record.version,
        stage,
        digestSha256: record.auditChecksum,
        ...(this.entities.parentKey === 'parentStateId'
          ? { metadataJson }
          : {}),
      });
    return id;
  }

  private publish(
    featureCode: TFeature,
    record: R26StateRow,
    action: Mutation,
  ) {
    const { tenantId, id, version, auditChecksum } = record;
    this.events.publish(
      featureCode,
      buildCloudEvent({
        eventType: `com.meridian.r26.state.${action.toLowerCase()}.v1`,
        source: `/r26/${featureCode}`,
        subject: `${tenantId}/${id}`,
        data: { tenantId, featureCode, id, version, auditChecksum, action },
      }),
    );
  }

  private async claimAttributionReceipt(
    manager: EntityManager,
    featureCode: TFeature,
    tenantId: string,
    id: string,
    payload: Record<string, unknown>,
  ) {
    if (
      String(featureCode) !== 'R26-F61' ||
      typeof payload.consentReceiptId !== 'string'
    ) {
      return;
    }
    const hash = createHash('sha256')
      .update(payload.consentReceiptId)
      .digest('hex');
    const args = [tenantId, featureCode, 'receipt-' + hash];
    await manager.query(
      'INSERT INTO core.r26_idempotency(tenant_id,feature_code,idempotency_key,request_hash,resource_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',
      [...args, hash, id],
    );
    const [receipt] = await manager.query<{ resource_id: string }[]>(
      'SELECT resource_id FROM core.r26_idempotency WHERE tenant_id=$1 AND feature_code=$2 AND idempotency_key=$3',
      args,
    );
    if (receipt?.resource_id !== id) {
      throw new ConflictException('Receipt already allocated or revoked');
    }
  }

  async createIdempotent(
    featureCode: TFeature,
    input: CreateStateInput,
  ): Promise<UpsertStateResult> {
    const { tenantId, idempotencyKey, status, actorId } = input;
    const payloadJson = this.persistedPayload(input.payloadJson);
    if (!idempotencyKey?.trim() || idempotencyKey.length > 256) {
      throw new BadRequestException('Invalid idempotency key');
    }
    const requestHash = computeSha256AuditChecksum({
      tenantId,
      featureCode,
      actorId,
      status,
      units: input.unitsConsumed ?? 1,
      payload:
        input.requestPayload === undefined
          ? payloadJson
          : this.persistedPayload(input.requestPayload),
    });
    const result = await this.sessions.runInTenantContext(
      tenantId,
      async (manager) => {
        const states = this.states(manager, featureCode);
        const id = randomUUID();
        // The unique claim serializes competing pods and survives resource deletion.
        const claim: { resource_id: string }[] = await manager.query(
          `INSERT INTO core.r26_idempotency (tenant_id,feature_code,idempotency_key,request_hash,resource_id)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (tenant_id,feature_code,idempotency_key) DO NOTHING RETURNING resource_id`,
          [tenantId, featureCode, idempotencyKey, requestHash, id],
        );
        if (!claim.length) {
          const [receipt] = await manager.query<
            { resource_id: string; request_hash: string }[]
          >(
            'SELECT resource_id,request_hash FROM core.r26_idempotency WHERE tenant_id=$1 AND feature_code=$2 AND idempotency_key=$3',
            [tenantId, featureCode, idempotencyKey],
          );
          if (receipt?.request_hash !== requestHash) {
            throw new ConflictException({
              code: 'IDEMPOTENCY_PAYLOAD_CONFLICT',
              message: 'Request does not match the original use of this key',
            });
          }
          const record = await states.findOneBy({
            id: receipt.resource_id,
            tenantId,
          });
          if (!record) {
            throw new ConflictException({
              code: 'RESOURCE_DELETED',
              message: 'This key belongs to a deleted record',
            });
          }
          return { record, replayed: true, checkpointId: null };
        }
        await this.claimAttributionReceipt(
          manager,
          featureCode,
          tenantId,
          id,
          payloadJson,
        );
        if (featureCode === 'R26-F68' && payloadJson.nativeCrm === true) {
          payloadJson.nativeChanges = await reparent(
            manager,
            tenantId,
            payloadJson,
          );
        }
        const auditChecksum = computeSha256AuditChecksum({
          featureCode,
          id,
          tenantId,
          idempotencyKey,
          status,
          payloadJson,
          actorId,
        });
        const record = await states.save(
          states.create({
            id,
            tenantId,
            idempotencyKey,
            status,
            payloadJson,
            auditChecksum,
            createdBy: actorId,
            version: 1,
          }),
        );
        const checkpointId = await this.checkpoint(
          manager,
          featureCode,
          record,
          input.stage ?? 'INITIALIZED',
          { idempotencyKey, actorId },
        );
        await this.ledger(
          manager,
          featureCode,
          record,
          actorId,
          'CREATE',
          input.unitsConsumed ?? 1,
        );
        return { record, replayed: false, checkpointId };
      },
    );
    if (!result.replayed) {
      this.publish(featureCode, result.record, 'CREATE');
    }
    return result;
  }

  findById(featureCode: TFeature, tenantId: string, id: string) {
    return this.sessions.runInTenantContext(tenantId, (manager) =>
      this.states(manager, featureCode).findOneBy({ tenantId, id }),
    );
  }

  listByTenant(
    featureCode: TFeature,
    tenantId: string,
    limit = 50,
    createdBy?: string,
  ) {
    if (!Number.isSafeInteger(limit)) {
      throw new BadRequestException('Invalid result limit');
    }
    return this.sessions.runInTenantContext(tenantId, (manager) =>
      this.states(manager, featureCode).find({
        where: createdBy === undefined ? { tenantId } : { tenantId, createdBy },
        order: { updatedAt: 'DESC', id: 'DESC' },
        take: Math.min(200, Math.max(1, limit)),
      }),
    );
  }

  async updateOptimistic(featureCode: TFeature, input: UpdateStateInput) {
    const { tenantId, actorId, id, expectedVersion } = input;
    const payloadJson = this.persistedPayload(input.payloadJson);
    const record = await this.sessions.runInTenantContext(
      tenantId,
      async (manager) => {
        const states = this.states(manager, featureCode);
        const existing = await states.findOne({
          where: { id, tenantId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!existing) {
          throw new NotFoundException({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Record not found',
          });
        }
        if (existing.version !== expectedVersion) {
          throw new ConflictException({
            code: 'VERSION_CONFLICT',
            currentVersion: existing.version,
            message: 'Record has changed',
          });
        }
        if (featureCode === 'R26-F68' && existing.payloadJson.nativeChanges) {
          if (payloadJson.unmerged !== true || existing.payloadJson.unmerged) {
            throw new ConflictException(
              'Undo the native merge before making changes',
            );
          }
          await restore(manager, tenantId, existing.payloadJson.nativeChanges);
          delete payloadJson.nativeChanges;
        }
        const previousChecksum = existing.auditChecksum;
        const status = input.status ?? existing.status;
        const version = expectedVersion + 1;
        await this.claimAttributionReceipt(
          manager,
          featureCode,
          tenantId,
          id,
          payloadJson,
        );
        const auditChecksum = computeSha256AuditChecksum(
          { featureCode, tenantId, id, actorId, status, payloadJson, version },
          previousChecksum,
        );
        const updated = await states.save({
          ...existing,
          status,
          payloadJson,
          version,
          auditChecksum,
        });
        await this.checkpoint(
          manager,
          featureCode,
          updated,
          input.stage ?? 'UPDATED',
          { previousChecksum, actorId },
        );
        await this.ledger(
          manager,
          featureCode,
          updated,
          actorId,
          'UPDATE',
          input.unitsConsumed ?? 1,
        );
        return updated;
      },
    );
    this.publish(featureCode, record, 'UPDATE');
    return record;
  }

  async deleteCascading(
    featureCode: TFeature,
    tenantId: string,
    id: string,
    actorId: string,
  ) {
    const { record, checkpointsRemoved } =
      await this.sessions.runInTenantContext(tenantId, async (manager) => {
        const states = this.states(manager, featureCode);
        const existing = await states.findOne({
          where: { id, tenantId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!existing) {
          throw new NotFoundException({
            code: 'RESOURCE_NOT_FOUND',
            message: 'Record not found',
          });
        }
        if (featureCode === 'R26-F68' && existing.payloadJson.nativeChanges) {
          throw new ConflictException('Undo before deletion');
        }
        const removed = await manager
          .getRepository<ObjectLiteral>(this.entities.checkpoints)
          .delete(this.parent(tenantId, featureCode, id));
        await states.delete({ id, tenantId });
        await this.ledger(manager, featureCode, existing, actorId, 'DELETE', 0);
        return { record: existing, checkpointsRemoved: removed.affected ?? 0 };
      });
    this.publish(featureCode, record, 'DELETE');
    return { deleted: true as const, id, checkpointsRemoved };
  }

  listCheckpoints(featureCode: TFeature, tenantId: string, id: string) {
    return this.sessions.runInTenantContext(tenantId, (manager) =>
      manager
        .getRepository(this.entities.checkpoints)
        .createQueryBuilder('checkpoint')
        .where(this.parent(tenantId, featureCode, id))
        .orderBy('checkpoint.sequenceNo', 'ASC')
        .getMany(),
    );
  }

  getUsageSummary(featureCode: TFeature, tenantId: string) {
    return this.sessions.runInTenantContext(tenantId, async (manager) => {
      const totals = await manager
        .getRepository(this.entities.ledger)
        .createQueryBuilder('ledger')
        .select('COALESCE(SUM(ledger.unitsConsumed),0)', 'units')
        .addSelect('COUNT(*)', 'events')
        .where({ tenantId, featureCode })
        .getRawOne<{ units: string; events: string }>();
      if (!totals || !Number.isSafeInteger(Number(totals.units))) {
        throw new RangeError('Invalid usage aggregate');
      }
      return {
        totalUnits: Number(totals.units),
        totalEvents: Number(totals.events),
      };
    });
  }
}
