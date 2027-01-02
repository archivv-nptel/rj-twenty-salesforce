import { R26WorkspacePermissionGuard } from '../../security/r26-workspace-permission.guard';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import {
  R26F05RevenueForecastService,
  type AuditChainVerificationResult,
  type DegradedModeUpdateResult,
  type RevenueForecastDeleteResult,
  type RevenueForecastListResult,
  type RevenueForecastMutationResult,
  type RevenueForecastReadResult,
  type UsageSummaryResult,
} from 'src/engine/core-modules/r26-prod/batch1/f05-revenue-forecasting/f05-revenue-forecasting.service';
import {
  R26ProdAuthGuard,
  type R26AuthenticatedPrincipal,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

export interface R26AuthenticatedRequest extends R26AuthRequestLike {
  readonly r26Principal?: R26AuthenticatedPrincipal;
}

@Controller([
  'api/v2/rj_twenty_salesforce/ai-revenue-forecasting-pipeline-bi',
  'api/v2/r26/f05/revenue-forecasting',
])
@UseGuards(R26WorkspacePermissionGuard)
export class R26F05RevenueForecastController {
  constructor(
    @Inject(R26F05RevenueForecastService)
    private readonly forecastService: R26F05RevenueForecastService,
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
  ) {}

  private async resolvePrincipal(
    req: R26AuthenticatedRequest,
    requiredRole?: R26Role,
  ): Promise<R26AuthenticatedPrincipal> {
    return this.authGuard.authenticateRequest(req, { requiredRole });
  }

  @Post('snapshots')
  @Header('Cache-Control', 'no-store')
  public async importSnapshot(
    @Req() req: R26AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.forecastService.importSnapshot(
      await this.resolvePrincipal(req, 'operator'),
      body,
    );
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  public async createForecast(
    @Req() req: R26AuthenticatedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKeyHeader?: string,
  ): Promise<RevenueForecastMutationResult> {
    const principal = await this.resolvePrincipal(req, 'member');
    const rawIdempotencyKey =
      idempotencyKeyHeader ??
      (typeof req.headers?.['idempotency-key'] === 'string'
        ? req.headers['idempotency-key']
        : undefined);
    const idempotencyKey = rawIdempotencyKey?.trim();
    if (!idempotencyKey || idempotencyKey.length < 4) {
      throw new BadRequestException(
        'Idempotency-Key header is required (min 4 chars)',
      );
    }
    const bodyWithIdempotency =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? { ...(body as Record<string, unknown>), idempotencyKey }
        : body;
    return this.forecastService.createForecast(principal, bodyWithIdempotency);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async listForecasts(
    @Req() req: R26AuthenticatedRequest,
    @Query('limit') limitRaw?: string,
  ): Promise<RevenueForecastListResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    const parsedLimit =
      limitRaw !== undefined && /^\d+$/.test(limitRaw)
        ? Number.parseInt(limitRaw, 10)
        : 50;
    return this.forecastService.listForecasts(principal, parsedLimit);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsageSummary(
    @Req() req: R26AuthenticatedRequest,
  ): Promise<UsageSummaryResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.forecastService.getUsageSummary(principal.tenantId);
  }

  @Post('degraded-mode')
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<DegradedModeUpdateResult> {
    const principal = await this.resolvePrincipal(req, 'operator');
    return this.forecastService.setTenantDegraded(principal.tenantId, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getForecastById(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<RevenueForecastReadResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.forecastService.getForecastById(principal, id);
  }

  @Get(':id/verify-chain')
  @Header('Cache-Control', 'no-store')
  public async verifyAuditChain(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<AuditChainVerificationResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.forecastService.verifyAuditChain(principal.tenantId, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async updateForecast(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<RevenueForecastMutationResult> {
    const principal = await this.resolvePrincipal(req, 'member');
    return this.forecastService.updateForecast(principal, id, body);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async deleteForecast(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<RevenueForecastDeleteResult> {
    const principal = await this.resolvePrincipal(req, 'operator');
    return this.forecastService.deleteForecast(principal, id);
  }

  @Get(':id/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-store')
  public async streamProgress(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.forecastService.streamProgressSse(principal, id);
  }
}
