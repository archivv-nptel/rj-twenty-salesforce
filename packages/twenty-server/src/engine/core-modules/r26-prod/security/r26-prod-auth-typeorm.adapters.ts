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
  permission: R26Role;
  expiresAt: string | Date;
  revokedAt: string | Date | null;
};

type UserWorkspaceRow = {
  userId: string;
  permission: R26Role;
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
      `SELECT k.id, k."workspaceId", k.name, k."expiresAt", k."revokedAt", g.permission
       FROM core.r26_api_key_grant g
       JOIN core."apiKey" k ON k.id=g.api_key_id AND k."workspaceId"=g.workspace_id
       WHERE g.key_hash=$1 AND k."revokedAt" IS NULL AND k."expiresAt">now()
       LIMIT 1`,
      [keyHashSha256],
    );
    const entity = rows[0];
    if (!entity) {
      return null;
    }

    return {
      id: entity.id,
      workspaceId: entity.workspaceId,
      name: entity.name,
      keyHashSha256,
      roles: [entity.permission],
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
      `SELECT u."userId", u."workspaceId",
         CASE WHEN r."canCreateAllObjectRecords" AND r."canUpdateAllObjectRecords" THEN
           CASE WHEN r."canDestroyAllObjectRecords" AND r."canUpdateAllSettings" THEN 'admin'
                WHEN r."canDestroyAllObjectRecords" THEN 'operator'
                ELSE 'member' END
           ELSE 'viewer' END AS permission
       FROM core."userWorkspace" u
       JOIN core."roleTarget" t ON t."userWorkspaceId"=u.id AND t."workspaceId"=u."workspaceId"
       JOIN core."role" r ON r.id=t."roleId" AND r."workspaceId"=u."workspaceId"
       WHERE u."userId"=$1 AND u."workspaceId"=$2 AND u."deletedAt" IS NULL
         AND NOT t."isSystemSideEffect" AND r."canReadAllObjectRecords"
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
      roles: [entity.permission],
      active: true,
    };
  }
}
