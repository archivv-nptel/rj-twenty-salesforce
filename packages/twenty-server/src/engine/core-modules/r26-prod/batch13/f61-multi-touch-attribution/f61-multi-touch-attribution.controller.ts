import { createHash } from 'node:crypto';
import { z } from 'zod';
import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';
import {
  BadRequestException,
  Body,
  Controller,
  UseGuards,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  CreateMultiTouchAttributionSchema,
  F61_ALIAS_ROUTE,
  F61_PRIMARY_ROUTE,
  F61DegradedModeSchema,
  UpdateMultiTouchAttributionSchema,
} from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.schema';
import { R26F61MultiTouchAttributionService } from 'src/engine/core-modules/r26-prod/batch13/f61-multi-touch-attribution/f61-multi-touch-attribution.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
@UseGuards(R26WorkspacePermissionGuard)
@Controller([F61_PRIMARY_ROUTE, F61_ALIAS_ROUTE])
export class R26F61MultiTouchAttributionController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F61MultiTouchAttributionService)
    private readonly service: R26F61MultiTouchAttributionService,
  ) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'member',
    });
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException(
        'Idempotency-Key header (>= 4 chars) is required',
      );
    }
    const parsed = CreateMultiTouchAttributionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.createAttributionLedger(
      principal.tenantId,
      principal.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Post('sources/:source')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async receive(
    @Req() request: R26AuthRequestLike,
    @Param('source') source: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    const parsed = CreateMultiTouchAttributionSchema.strict().safeParse(body);
    if (
      !parsed.success ||
      !['R12_SOCIAL', 'R05_WEB', 'R07_PRODUCT_USAGE'].includes(source) ||
      !parsed.data.touchpoints.some((touch) => touch.source === source)
    ) {
      throw new BadRequestException(
        'Expected signed source events matching the delivery channel',
      );
    }
    const payload = parsed.data;
    const key = createHash('sha256')
      .update(JSON.stringify([payload.accountId, payload.dealId]))
      .digest('hex');
    return this.service.createAttributionLedger(
      principal.tenantId,
      principal.actorId,
      'delivery-' + key,
      payload,
    );
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async revoke(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    const parsed = z
      .object({ expectedVersion: z.number().int().positive() })
      .strict()
      .safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Expected the current ledger version');
    }
    return this.service.revokeGrant(
      principal.tenantId,
      principal.actorId,
      id,
      parsed.data.expectedVersion,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listAttributionLedgers(principal.tenantId);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async usage(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.getUsageSummary(principal.tenantId);
  }

  @Post('degraded-mode')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    const parsed = F61DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.setDegradedMode(
      principal.tenantId,
      parsed.data.degraded,
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.getAttributionLedger(principal.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async stream(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.streamAttributionLedger(principal.tenantId, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async update(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'member',
    });
    const parsed = UpdateMultiTouchAttributionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateAttributionLedger(
      principal.tenantId,
      principal.actorId,
      id,
      parsed.data,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    return this.service.deleteAttributionLedger(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
