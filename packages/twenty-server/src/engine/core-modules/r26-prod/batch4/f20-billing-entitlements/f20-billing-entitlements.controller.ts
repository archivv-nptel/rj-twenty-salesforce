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
  CreateBillingEntitlementSchema,
  F20_ALIAS_ROUTE,
  F20_PRIMARY_ROUTE,
  F20DegradedModeSchema,
  UpdateBillingEntitlementSchema,
} from 'src/engine/core-modules/r26-prod/batch4/f20-billing-entitlements/f20-billing-entitlements.schema';
import { R26F20BillingEntitlementsService } from 'src/engine/core-modules/r26-prod/batch4/f20-billing-entitlements/f20-billing-entitlements.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F20_PRIMARY_ROUTE, F20_ALIAS_ROUTE])
export class R26F20BillingEntitlementsController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F20BillingEntitlementsService,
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
    const parsed = CreateBillingEntitlementSchema.safeParse(body);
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

    return this.service.recordEntitlementSnapshot(
      principal.tenantId,
      principal.actorId,
      idempotencyKey,
      parsed.data,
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
    const records = await this.service.listEntitlements(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: 'R26-F20',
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
    return { feature: 'R26-F20', tenantId: principal.tenantId, ...summary };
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
    const parsed = F20DegradedModeSchema.safeParse(body);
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
    const record = await this.service.getEntitlementById(
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F20 billing entitlement ${id} not found`,
      });
    }
    return { feature: 'R26-F20', record };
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
        message: `R26-F20 billing entitlement ${id} not found for streaming`,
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
    const parsed = UpdateBillingEntitlementSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateEntitlement(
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
    return this.service.deleteEntitlement(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
