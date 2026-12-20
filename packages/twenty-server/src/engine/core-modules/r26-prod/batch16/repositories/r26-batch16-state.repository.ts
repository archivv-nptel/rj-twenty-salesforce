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
  R26Batch16CheckpointEntity,
  R26Batch16UsageLedgerEntity,
  R26F76MobileFieldSalesCompanionStateEntity,
  R26F77HighScalePartitionedPostgresStateEntity,
  R26F78AiRevopsPipelineHygieneBotStateEntity,
  R26F79OpenWeightAiModelResearchStateEntity,
  R26F80AutonomousNlAiExecutionStateEntity,
  type R26Batch16FeatureCode,
} from 'src/engine/core-modules/r26-prod/batch16/entities/r26-batch16.entities';

/**
 * Live TypeORM repository layer for Batch 16 (R26-F76..R26-F80).
 * Persists directly to PostgreSQL via injected TypeORM Repositories:
 * - Zero in-memory Map/array domain storage
 * - Composite (tenant_id, idempotency_key) deduplication with 409 payload conflict check
 * - Optimistic locking via expectedVersion -> 409 ConflictException
 * - Cascading checkpoint deletion on DELETE
 * - Immutable append-only usage ledger (DELETE never refunds consumed units)
 */
@Injectable()
export class TypeOrmR26Batch16StateRepository {
  constructor(
    @InjectRepository(R26F76MobileFieldSalesCompanionStateEntity)
    private readonly f76Repo: Repository<R26F76MobileFieldSalesCompanionStateEntity>,
    @InjectRepository(R26F77HighScalePartitionedPostgresStateEntity)
    private readonly f77Repo: Repository<R26F77HighScalePartitionedPostgresStateEntity>,
    @InjectRepository(R26F78AiRevopsPipelineHygieneBotStateEntity)
    private readonly f78Repo: Repository<R26F78AiRevopsPipelineHygieneBotStateEntity>,
    @InjectRepository(R26F79OpenWeightAiModelResearchStateEntity)
    private readonly f79Repo: Repository<R26F79OpenWeightAiModelResearchStateEntity>,
    @InjectRepository(R26F80AutonomousNlAiExecutionStateEntity)
    private readonly f80Repo: Repository<R26F80AutonomousNlAiExecutionStateEntity>,
    @InjectRepository(R26Batch16UsageLedgerEntity)
    private readonly ledgerRepo: Repository<R26Batch16UsageLedgerEntity>,
    @InjectRepository(R26Batch16CheckpointEntity)
    private readonly checkpointRepo: Repository<R26Batch16CheckpointEntity>,
  ) {}

  private getFeatureRepo(
    featureCode: R26Batch16FeatureCode,
  ): Repository<R26StateRow> {
    switch (featureCode) {
      case 'R26-F76':
        return this.f76Repo as unknown as Repository<R26StateRow>;
      case 'R26-F77':
        return this.f77Repo as unknown as Repository<R26StateRow>;
      case 'R26-F78':
        return this.f78Repo as unknown as Repository<R26StateRow>;
      case 'R26-F79':
        return this.f79Repo as unknown as Repository<R26StateRow>;
      case 'R26-F80':
        return this.f80Repo as unknown as Repository<R26StateRow>;
    }
  }

  public async createIdempotent(
    featureCode: R26Batch16FeatureCode,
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
      return {
        record: existing,
        replayed: true,
        checkpointId: null,
      };
    }

    const created = repo.create({
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      status: input.status,
      payloadJson: input.payloadJson,
      auditChecksum,
      createdBy: input.actorId,
    });
    const saved = await repo.save(created);

    const checkpoint = await this.checkpointRepo.save(
      this.checkpointRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: saved.id,
        sequenceNo: 1,
        stage: input.stage ?? 'CREATED',
        digestSha256: auditChecksum,
      }),
    );

    const units = Math.max(1, Math.trunc(input.unitsConsumed ?? 1));
    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: saved.id,
        operation: 'CREATE',
        unitsConsumed: units,
        actorId: input.actorId,
        entryChecksum: computeSha256AuditChecksum({
          op: 'CREATE',
          featureCode,
          resourceId: saved.id,
          units,
          auditChecksum,
        }),
      }),
    );

    return {
      record: saved,
      replayed: false,
      checkpointId: checkpoint.id,
    };
  }

  public async listByTenant(
    featureCode: R26Batch16FeatureCode,
    tenantId: string,
  ): Promise<R26StateRow[]> {
    const repo = this.getFeatureRepo(featureCode);
    return repo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  public async findById(
    featureCode: R26Batch16FeatureCode,
    tenantId: string,
    id: string,
  ): Promise<R26StateRow | null> {
    const repo = this.getFeatureRepo(featureCode);
    return repo.findOne({
      where: { id, tenantId },
    });
  }

  public async updateOptimistic(
    featureCode: R26Batch16FeatureCode,
    input: UpdateStateInput,
  ): Promise<R26StateRow> {
    const repo = this.getFeatureRepo(featureCode);
    const existing = await repo.findOne({
      where: { id: input.id, tenantId: input.tenantId },
    });

    if (!existing) {
      throw new NotFoundException(
        `${featureCode} record ${input.id} not found for tenant ${input.tenantId}`,
      );
    }

    if (existing.version !== input.expectedVersion) {
      throw new ConflictException({
        code: 'OPTIMISTIC_LOCK_CONFLICT',
        message: `Expected version ${input.expectedVersion}, found ${existing.version}`,
        currentVersion: existing.version,
      });
    }

    const nextVersion = existing.version + 1;
    const nextStatus = input.status ?? existing.status;
    const nextChecksum = computeSha256AuditChecksum({
      featureCode,
      tenantId: input.tenantId,
      id: existing.id,
      version: nextVersion,
      status: nextStatus,
      payloadJson: input.payloadJson,
    });

    const result = await repo.update(
      {
        id: existing.id,
        tenantId: input.tenantId,
        version: input.expectedVersion,
      },
      {
        status: nextStatus,
        payloadJson: input.payloadJson as never,
        auditChecksum: nextChecksum,
        version: nextVersion,
      },
    );

    if (!result.affected || result.affected < 1) {
      throw new ConflictException({
        code: 'OPTIMISTIC_LOCK_CONFLICT',
        message: `Concurrent modification detected for ${featureCode} record ${input.id}`,
      });
    }

    const refreshed = await repo.findOne({
      where: { id: existing.id, tenantId: input.tenantId },
    });
    const updatedRow: R26StateRow = refreshed ?? {
      ...existing,
      status: nextStatus,
      payloadJson: input.payloadJson,
      auditChecksum: nextChecksum,
      version: nextVersion,
      updatedAt: new Date(),
    };

    const existingCheckpoints = await this.checkpointRepo.find({
      where: {
        tenantId: input.tenantId,
        featureCode,
        resourceId: existing.id,
      },
    });

    await this.checkpointRepo.save(
      this.checkpointRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: existing.id,
        sequenceNo: existingCheckpoints.length + 1,
        stage: input.stage ?? 'UPDATED',
        digestSha256: nextChecksum,
      }),
    );

    const units = Math.max(1, Math.trunc(input.unitsConsumed ?? 1));
    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId: input.tenantId,
        featureCode,
        resourceId: existing.id,
        operation: 'UPDATE',
        unitsConsumed: units,
        actorId: input.actorId,
        entryChecksum: computeSha256AuditChecksum({
          op: 'UPDATE',
          featureCode,
          resourceId: existing.id,
          version: nextVersion,
          units,
        }),
      }),
    );

    return updatedRow;
  }

  public async deleteCascading(
    featureCode: R26Batch16FeatureCode,
    tenantId: string,
    id: string,
    actorId: string,
  ): Promise<{ deleted: true; id: string; checkpointsRemoved: number }> {
    const repo = this.getFeatureRepo(featureCode);
    const existing = await repo.findOne({
      where: { id, tenantId },
    });

    if (!existing) {
      throw new NotFoundException(
        `${featureCode} record ${id} not found for tenant ${tenantId}`,
      );
    }

    const cpResult = await this.checkpointRepo.delete({
      tenantId,
      featureCode,
      resourceId: id,
    });
    await repo.delete({ id, tenantId });

    // Immutable audit ledger: DELETE records a 0-unit audit entry and NEVER refunds prior units.
    await this.ledgerRepo.save(
      this.ledgerRepo.create({
        tenantId,
        featureCode,
        resourceId: id,
        operation: 'DELETE',
        unitsConsumed: 0,
        actorId,
        entryChecksum: computeSha256AuditChecksum({
          op: 'DELETE',
          featureCode,
          resourceId: id,
          tenantId,
        }),
      }),
    );

    return {
      deleted: true,
      id,
      checkpointsRemoved: cpResult.affected ?? 0,
    };
  }

  public async listCheckpoints(
    featureCode: R26Batch16FeatureCode,
    tenantId: string,
    resourceId: string,
  ): Promise<R26Batch16CheckpointEntity[]> {
    return this.checkpointRepo.find({
      where: { tenantId, featureCode, resourceId },
      order: { sequenceNo: 'ASC' },
    });
  }

  public async getUsageSummary(
    featureCode: R26Batch16FeatureCode,
    tenantId: string,
  ): Promise<{ totalUnits: number; totalEvents: number }> {
    const entries = await this.ledgerRepo.find({
      where: { tenantId, featureCode },
    });
    return {
      totalUnits: entries.reduce((sum, entry) => sum + entry.unitsConsumed, 0),
      totalEvents: entries.length,
    };
  }
}
