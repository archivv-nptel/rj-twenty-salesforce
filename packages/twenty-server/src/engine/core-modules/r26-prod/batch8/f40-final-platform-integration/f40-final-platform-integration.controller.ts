import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';

import {
  CreatePlatformBindingSchema,
  F40DegradedModeSchema,
  F40_ALIAS_ROUTE,
  F40_PRIMARY_ROUTE,
  UpdatePlatformBindingSchema,
} from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.schema';
import { R26F40FinalPlatformIntegrationService } from 'src/engine/core-modules/r26-prod/batch8/f40-final-platform-integration/f40-final-platform-integration.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F40_PRIMARY_ROUTE, F40_ALIAS_ROUTE])
export class R26F40FinalPlatformIntegrationController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F40FinalPlatformIntegrationService,
  ) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Header Idempotency-Key (min 4 chars) is required',
      });
    }
    const parsed = CreatePlatformBindingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.createPlatformBinding(
      auth.tenantId,
      auth.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(
    @Req() req: R26AuthRequestLike,
    @Query('limit') limitRaw?: string,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    return this.service.listBindings(
      auth.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async usage(@Req() req: R26AuthRequestLike) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getUsageSummary(auth.tenantId);
  }

  @Post('degraded-mode')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = F40DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.setTenantDegraded(auth.tenantId, parsed.data.degraded);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getBinding(auth.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-store')
  public async stream(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.streamCheckpoints(auth.tenantId, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async update(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = UpdatePlatformBindingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateBinding(
      auth.tenantId,
      auth.actorId,
      id,
      parsed.data,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.deleteBinding(auth.tenantId, auth.actorId, id);
  }
}
