import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';

import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  UseGuards,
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
  CreateTerritoryRebacSchema,
  F01DegradedModeSchema,
  UpdateTerritoryRebacSchema,
} from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.schema';
import { R26F01TerritoryRebacService } from 'src/engine/core-modules/r26-prod/batch1/f01-territory-rebac/f01-territory-rebac.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@UseGuards(R26WorkspacePermissionGuard)
@Controller([
  'api/v2/rj_twenty_salesforce/r22-territory-field-level-rebac',
  'api/v2/r26/f01/territory-rebac',
])
export class R26F01TerritoryRebacController {
  constructor(
    @Inject(R26ProdAuthGuard) private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F01TerritoryRebacService)
    private readonly service: R26F01TerritoryRebacService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyHeader?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = CreateTerritoryRebacSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    const idempotencyKey =
      idempotencyHeader?.trim() || parsed.data.idempotencyKey?.trim();
    if (!idempotencyKey || idempotencyKey.length < 4) {
      throw new BadRequestException('Supply an idempotency key');
    }

    return this.service.createPolicy(
      principal.tenantId,
      principal.actorId,
      idempotencyKey,
      parsed.data,
    );
  }

  @Post(':id/check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async check(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const input = CreateTerritoryRebacSchema.shape.evaluateSubject
      .unwrap()
      .omit({ subjectId: true })
      .strict()
      .safeParse(body);
    if (!input.success) {
      throw new BadRequestException('Invalid territory or fields');
    }
    return this.service.checkFields(principal.tenantId, principal.actorId, id, {
      ...input.data,
      subjectId: principal.actorId,
    });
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
    const records = await this.service.listPolicies(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: 'R26-F01',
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
    return { feature: 'R26-F01', tenantId: principal.tenantId, ...summary };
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
    const parsed = F01DegradedModeSchema.safeParse(body);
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
    const record = await this.service.getPolicyById(principal.tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F01 policy ${id} not found`,
      });
    }
    return { feature: 'R26-F01', record };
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
        message: `R26-F01 policy ${id} not found for streaming`,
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
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = UpdateTerritoryRebacSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updatePolicy(
      principal.tenantId,
      principal.actorId,
      id,
      parsed.data,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.deletePolicy(principal.tenantId, principal.actorId, id);
  }
}
