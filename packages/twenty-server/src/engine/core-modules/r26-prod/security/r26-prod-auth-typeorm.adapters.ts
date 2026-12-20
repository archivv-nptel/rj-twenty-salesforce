import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { type DataSource } from 'typeorm';

import {
  type R26ApiKeyLookupPort,
  type R26ApiKeyRecord,
  type R26MembershipLookupPort,
  type R26MembershipRecord,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

type ApiKeyRow = {
  id: string;
  workspaceId: string;
  name: string;
  expiresAt: string | Date;
  revokedAt: string | Date | null;
};

type UserWorkspaceRow = {
  userId: string;
  workspaceId: string;
};

@Injectable()
export class TypeOrmR26ApiKeyLookupAdapter implements R26ApiKeyLookupPort {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  public async findActiveByHash(
    keyHashSha256: string,
  ): Promise<R26ApiKeyRecord | null> {
    const rows = await this.dataSource.query<ApiKeyRow[]>(
      `SELECT id, "workspaceId", name, "expiresAt", "revokedAt"
       FROM core."apiKey"
       WHERE name = $1 AND "revokedAt" IS NULL
       LIMIT 1`,
      [keyHashSha256],
    );
    const entity = rows[0];
    if (!entity) {
      return null;
    }

    const roles: readonly R26Role[] = ['operator'];
    return {
      id: entity.id,
      workspaceId: entity.workspaceId,
      name: entity.name,
      keyHashSha256,
      roles,
      expiresAt: new Date(entity.expiresAt),
      revokedAt: entity.revokedAt ? new Date(entity.revokedAt) : null,
    };
  }
}

@Injectable()
export class TypeOrmR26MembershipLookupAdapter implements R26MembershipLookupPort {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  public async findActiveMembership(
    userId: string,
    workspaceId: string,
  ): Promise<R26MembershipRecord | null> {
    const rows = await this.dataSource.query<UserWorkspaceRow[]>(
      `SELECT "userId", "workspaceId"
       FROM core."userWorkspace"
       WHERE "userId" = $1 AND "workspaceId" = $2 AND "deletedAt" IS NULL
       LIMIT 1`,
      [userId, workspaceId],
    );
    const entity = rows[0];
    if (!entity) {
      return null;
    }

    return {
      userId: entity.userId,
      workspaceId: entity.workspaceId,
      roles: ['member', 'operator'],
      active: true,
    };
  }
}
