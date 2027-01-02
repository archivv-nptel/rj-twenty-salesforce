import { fxCreditSchema } from './fx-credit-query';
import { queryWorkspaceRecord } from '../../security/query-workspace-record';
import { dailyQuoteSchema, rateKeySchema } from './dated-rate';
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
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  CreateFxSplitCreditSchema,
  F47DegradedModeSchema,
  UpdateFxSplitCreditSchema,
} from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.schema';
import {
  F47_ALIAS_ROUTE,
  F47_FEATURE_CODE,
  F47_PRIMARY_ROUTE,
  R26F47FxSplitCreditService,
} from 'src/engine/core-modules/r26-prod/batch10/f47-fx-split-credit/f47-fx-split-credit.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
@UseGuards(R26WorkspacePermissionGuard)
@Controller([F47_PRIMARY_ROUTE, F47_ALIAS_ROUTE])
export class R26F47FxSplitCreditController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F47FxSplitCreditService,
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
        message: 'Idempotency-Key header must be at least 4 characters',
      });
    }
    const parsed = CreateFxSplitCreditSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }

    return this.service.createAttribution(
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
    const records = await this.service.listAttributions(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: F47_FEATURE_CODE,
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
      feature: F47_FEATURE_CODE,
      tenantId: principal.tenantId,
      ...summary,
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
    const parsed = F47DegradedModeSchema.safeParse(body);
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

  @Post('rates/sync')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async syncRates(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const request = dailyQuoteSchema.safeParse(body);
    if (!request.success) {
      throw new BadRequestException(
        'Expected a provider, date and up to 16 currency pairs',
      );
    }
    return this.service.syncRates(principal.tenantId, request.data);
  }

  @Get('rates')
  @Header('Cache-Control', 'no-store')
  async getRate(@Req() req: R26AuthRequestLike, @Query() query: unknown) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const parsed = rateKeySchema.strict().safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException(
        'Expected provider, date and currency pair',
      );
    }
    return {
      ...parsed.data,
      lockedFxRate: await this.service.lookupRate(
        principal.tenantId,
        parsed.data,
      ),
    };
  }

  @Post('graphql')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async queryRecord(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return queryWorkspaceRecord(
      fxCreditSchema,
      body,
      'fxCredit',
      async (id) => {
        const record = await this.service.getAttributionById(
          principal.tenantId,
          id,
        );
        return record
          ? {
              ...record.payloadJson,
              id: record.id,
              status: record.status,
              version: record.version,
            }
          : null;
      },
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const record = await this.service.getAttributionById(
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `${F47_FEATURE_CODE} attribution ${id} not found`,
      });
    }
    return { feature: F47_FEATURE_CODE, record };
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
        message: `${F47_FEATURE_CODE} attribution ${id} not found for streaming`,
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
    const parsed = UpdateFxSplitCreditSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateAttribution(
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
    return this.service.deleteAttribution(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
