import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { type Repository } from 'typeorm';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  type CreateStateInput,
  type UpdateStateInput,
  type UpsertStateResult,
} from 'src/engine/core-modules/r26-prod/batch1/repositories/r26-batch1-state.repository';
import {
  computeSha256AuditChecksum,
  normalizeForIdempotencyChecksum,
} from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';
import {
  R26Batch11CheckpointEntity,
  R26Batch11UsageLedgerEntity,
  R26F51BuyerCommitteeGraphStateEntity,
  R26F52MutualActionPlanStateEntity,
  R26F53CompetitiveWinLossStateEntity,
  R26F54RelationshipDecayScorerStateEntity,
  R26F55CpqQuotePricerStateEntity,
  type R26Batch11FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch11/entities/r26-batch11.entities';

/**
 * Live TypeORM repository layer for Batch 11 (R26-F51..R26-F55).
 * Persists directly to PostgreSQL via injected TypeORM Repositories:
 * - Zero in-memory Map/array domain storage
 * - Composite (tenant_id, idempotency_key) deduplication
 * - Optimistic locking via expectedVersion -> 409 ConflictException
 * - Cascading checkpoint deletion on DELETE
 * - Immutable append-only usage ledger (DELETE never refunds consumed units)
 */
@Injectable()
export class TypeOrmR26Batch11StateRepository {
  constructor(
    @InjectRepository(R26F51BuyerCommitteeGraphStateEntity)
    private readonly f51Repo: Repository<R26F51BuyerCommitteeGraphStateEntity>,
    @InjectRepository(R26F52MutualActionPlanStateEntity)
    private readonly f52Repo: Repository<R26F52MutualActionPlanStateEntity>,
    @InjectRepository(R26F53CompetitiveWinLossStateEntity)
    private readonly f53Repo: Repository<R26F53CompetitiveWinLossStateEntity>,
    @InjectRepository(R26F54RelationshipDecayScorerStateEntity)
    private readonly f54Repo: Repository<R26F54RelationshipDecayScorerStateEntity>,
    @InjectRepository(R26F55CpqQuotePricerStateEntity)
    private readonly f55Repo: Repository<R26F55CpqQuotePricerStateEntity>,
    @InjectRepository(R26Batch11UsageLedgerEntity)
    private readonly ledgerRepo: Repository<R26Batch11UsageLedgerEntity>,
    @InjectRepository(R26Batch11CheckpointEntity)
    private readonly checkpointRepo: Repository<R26Batch11CheckpointEntity>,
  ) {}

  private getFeatureRepo(
    featureCode: R26Batch11FeatureCode,
  ): Repository<R26StateRow> {
    switch (featureCode) {
      case 'R26-F51':
        return this.f51Repo as unknown as Repository<R26StateRow>;
      case 'R26-F52':
        return this.f52Repo as unknown as Repository<R26StateRow>;
      case 'R26-F53':
        return this.f53Repo as unknown as Repository<R26StateRow>;
      case 'R26-F54':
        return this.f54Repo as unknown as Repository<R26StateRow>;
      case 'R26-F55':
        return this.f55Repo as unknown as Repository<R26StateRow>;
    }
  }

  public async createIdempotent(
    featureCode: R26Batch11FeatureCode,
    input: CreateStateInput,
  ): Promise<UpsertStateResult> {
    const repo = this.getFeatureRepo(featureCode);
    const auditChecksum = computeSha256AuditChecksum({
      featureCode,
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      status: input.status,
      payloadJson: normalizeForIdempotencyChecksum(input.payloadJson),
    });

    const existing = await repo.findOne({
      where: {
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
      },
    });
    if (existing) {
      if (existing.auditChecksum !== auditChecksum) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_PAYLOAD_CONFLICT',
          message: `Idempotency-Key '${input.idempotencyKey}' already used with a different payload`,
        });
      }
      return { record: existing, replayed: true, checkpointId: null };
    }

    const entity = repo.create({
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      status: input.status,
      payloadJson: input.payloadJson,
      auditChecksum,
      createdBy: input.actorId,
      version: 1,
    });
    const saved = await repo.save(entity);

    const checkpoint = await this.checkpointRepo.save(
      this.checkpointRepo.create({
        tenantId: input.tenantId,
        featureCode,
        parentStateId: saved.id,
        sequenceNo: 1,
        stage: input.stage ?? 'INITIALIZED',
        digestSha256: auditChecksum,
        metadataJson: { idempotencyKey: input.idempotencyKey },
      }),
    );

    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: saved.id,
        action: 'CREATE',
        unitsConsumed: input.unitsConsumed ?? 1,
        actorId: input.actorId,
        auditChecksum,
      }),
    );

    return { record: saved, replayed: false, checkpointId: checkpoint.id };
  }

  public async findById(
    featureCode: R26Batch11FeatureCode,
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    const repo = this.getFeatureRepo(featureCode);
    return repo.findOne({ where: { id, tenantId } });
  }

  public async listByTenant(
    featureCode: R26Batch11FeatureCode,
    tenantId: string,
    limit = 50,
  ): Promise<R26StateRow[]> {
    const repo = this.getFeatureRepo(featureCode);
    return repo.find({
      where: { tenantId },
      order: { updatedAt: 'DESC' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }

  public async updateOptimistic(
    featureCode: R26Batch11FeatureCode,
    input: UpdateStateInput,
  ): Promise<R26StateRow> {
    const repo = this.getFeatureRepo(featureCode);
    const existing = await repo.findOne({
      where: { id: input.id, tenantId: input.tenantId },
    });
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${featureCode} resource ${input.id} not found for tenant`,
      });
    }
    if (existing.version !== input.expectedVersion) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: `Expected version ${input.expectedVersion}, actual version ${existing.version}`,
        currentVersion: existing.version,
      });
    }

    const nextStatus = input.status ?? existing.status;
    const nextChecksum = computeSha256AuditChecksum(
      {
        featureCode,
        tenantId: input.tenantId,
        id: existing.id,
        status: nextStatus,
        payloadJson: input.payloadJson,
        version: existing.version + 1,
      },
      existing.auditChecksum,
    );

    const updateResult = await repo.update(
      {
        id: existing.id,
        tenantId: input.tenantId,
        version: input.expectedVersion,
      },
      {
        status: nextStatus,
        payloadJson: input.payloadJson as never,
        auditChecksum: nextChecksum,
        version: existing.version + 1,
      },
    );

    if (!updateResult.affected || updateResult.affected === 0) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: 'Concurrent modification detected during optimistic update',
      });
    }

    const updated = await repo.findOne({
      where: { id: existing.id, tenantId: input.tenantId },
    });
    if (!updated) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${featureCode} resource vanished after update`,
      });
    }

    await this.checkpointRepo.save(
      this.checkpointRepo.create({
        tenantId: input.tenantId,
        featureCode,
        parentStateId: updated.id,
        sequenceNo: updated.version,
        stage: input.stage ?? 'UPDATED',
        digestSha256: nextChecksum,
        metadataJson: { previousChecksum: existing.auditChecksum },
      }),
    );

    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: updated.id,
        action: 'UPDATE',
        unitsConsumed: input.unitsConsumed ?? 1,
        actorId: input.actorId,
        auditChecksum: nextChecksum,
      }),
    );

    return updated;
  }

  public async deleteCascading(
    featureCode: R26Batch11FeatureCode,
    tenantId: string,
    id: string,
    actorId: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    const repo = this.getFeatureRepo(featureCode);
    const existing = await repo.findOne({ where: { id, tenantId } });
    if (!existing) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${featureCode} resource ${id} not found for tenant`,
      });
    }

    const ckptDelete = await this.checkpointRepo.delete({
      tenantId,
      featureCode,
      parentStateId: id,
    });
    await repo.delete({ id, tenantId });

    const deleteChecksum = computeSha256AuditChecksum(
      { featureCode, tenantId, id, action: 'DELETE' },
      existing.auditChecksum,
    );
    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId,
        featureCode,
        resourceId: id,
        action: 'DELETE',
        unitsConsumed: 0,
        actorId,
        auditChecksum: deleteChecksum,
      }),
    );

    return {
      deleted: true,
      id,
      checkpointsRemoved: ckptDelete.affected ?? 0,
    };
  }

  public async listCheckpoints(
    featureCode: R26Batch11FeatureCode,
    tenantId: string,
    parentStateId: string,
  ): Promise<R26Batch11CheckpointEntity[]> {
    return this.checkpointRepo.find({
      where: { tenantId, featureCode, parentStateId },
      order: { sequenceNo: 'ASC' },
    });
  }

  public async getUsageSummary(
    featureCode: R26Batch11FeatureCode,
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    const rows = await this.ledgerRepo.find({
      where: { tenantId, featureCode },
    });
    const totalUnits = rows.reduce((sum, r) => sum + r.unitsConsumed, 0);
    return { totalUnits, totalEvents: rows.length };
  }
}
