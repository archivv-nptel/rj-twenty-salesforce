import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';

import {
  CreateVaultSecretSchema,
  DecryptVaultSecretSchema,
  F18DegradedModeSchema,
  UpdateVaultSecretSchema,
} from 'src/engine/core-modules/r26-prod/batch4/f18-e2ee-vault/f18-e2ee-vault.schema';
import { R26F18E2eeVaultService } from 'src/engine/core-modules/r26-prod/batch4/f18-e2ee-vault/f18-e2ee-vault.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([
  'api/v2/rj_twenty_salesforce/r08-zero-knowledge-e2ee-sensitive-vault-mode',
  'api/v2/r26/f18/e2ee-vault',
])
export class R26F18E2eeVaultController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F18E2eeVaultService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyHeader?: string,
    @Headers('x-vault-scopes') vaultScopesHeader?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = CreateVaultSecretSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    const idempotencyKey =
      idempotencyHeader?.trim() ||
      parsed.data.idempotencyKey?.trim() ||
      randomUUID();
    const headerScopes = this.parseScopeHeader(vaultScopesHeader);

    return this.service.createVaultEntry(
      principal,
      idempotencyKey,
      parsed.data,
      headerScopes,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(
    @Req() req: R26AuthRequestLike,
    @Query('limit') limitRaw?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    const records = await this.service.listVaultEntries(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: 'R26-F18',
      tenantId: principal.tenantId,
      count: records.length,
      records,
    };
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async usage(@Req() req: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const summary = await this.service.getUsageSummary(principal.tenantId);
    return { feature: 'R26-F18', tenantId: principal.tenantId, ...summary };
  }

  @Post('degraded-mode')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = F18DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.setTenantDegraded(
      principal.tenantId,
      parsed.data.degraded,
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const record = await this.service.getVaultEntryById(principal.tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F18 vault entry ${id} not found`,
      });
    }
    return { feature: 'R26-F18', record };
  }

  @Post(':id/decrypt')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async decrypt(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body?: unknown,
    @Headers('x-vault-scopes') vaultScopesHeader?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = DecryptVaultSecretSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    const declaredScopes =
      this.parseScopeHeader(vaultScopesHeader) ?? parsed.data.principalScopes;
    return this.service.decryptVaultEntry(principal, id, declaredScopes);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async stream(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const sse = await this.service.streamProgressSse(principal.tenantId, id);
    if (!sse) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F18 vault entry ${id} not found for streaming`,
      });
    }
    return sse;
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async update(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('x-vault-scopes') vaultScopesHeader?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = UpdateVaultSecretSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    const headerScopes = this.parseScopeHeader(vaultScopesHeader);
    return this.service.updateVaultEntry(
      principal,
      id,
      parsed.data,
      headerScopes,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.deleteVaultEntry(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }

  private parseScopeHeader(header?: string): string[] | undefined {
    if (header === undefined) {
      return undefined;
    }
    return header
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
}
