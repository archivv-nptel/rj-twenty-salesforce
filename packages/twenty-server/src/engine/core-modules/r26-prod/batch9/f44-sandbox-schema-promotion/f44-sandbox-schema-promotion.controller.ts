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
  CreateSandboxPromotionSchema,
  F44DegradedModeSchema,
  UpdateSandboxPromotionSchema,
} from 'src/engine/core-modules/r26-prod/batch9/f44-sandbox-schema-promotion/f44-sandbox-schema-promotion.schema';
import {
  F44_FEATURE_CODE,
  F44_PRIMARY_ROUTE,
  R26F44SandboxSchemaPromotionService,
} from 'src/engine/core-modules/r26-prod/batch9/f44-sandbox-schema-promotion/f44-sandbox-schema-promotion.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F44_PRIMARY_ROUTE, 'api/v2/r26/f44/sandbox-schema-promotion'])
export class R26F44SandboxSchemaPromotionController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F44SandboxSchemaPromotionService,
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

    const idempotencyKey = idempotencyHeader?.trim() ?? '';
    if (idempotencyKey.length < 4) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message:
          'Idempotency-Key header is required and must be at least 4 characters',
      });
    }

    const parsed = CreateSandboxPromotionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }

    return this.service.createPromotion(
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
    const records = await this.service.listPromotions(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: F44_FEATURE_CODE,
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
    return {
      feature: F44_FEATURE_CODE,
      tenantId: principal.tenantId,
      totalUnits: summary.totalUnits,
      totalEvents: summary.totalEvents,
    };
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
    const parsed = F44DegradedModeSchema.safeParse(body);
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
    const record = await this.service.getPromotionById(principal.tenantId, id);
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F44_FEATURE_CODE} sandbox promotion ${id} not found`,
      });
    }
    return { feature: F44_FEATURE_CODE, record };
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
    const sse = await this.service.streamPromotionSse(principal.tenantId, id);
    if (!sse) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F44_FEATURE_CODE} sandbox promotion ${id} not found for streaming`,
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
    const parsed = UpdateSandboxPromotionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updatePromotion(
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
    return this.service.deletePromotion(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
