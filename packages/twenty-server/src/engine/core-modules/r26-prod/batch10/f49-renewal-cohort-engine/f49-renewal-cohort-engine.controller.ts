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
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import { type R26StateRow } from 'src/engine/core-modules/r26-prod/batch1/entities/r26-batch1.entities';
import {
  R26F49RenewalCohortEngineService,
  type F49CreateResult,
  type F49DegradedModeResult,
  type F49DeleteResult,
  type F49ListResult,
  type F49UpdateResult,
  type F49UsageResult,
} from 'src/engine/core-modules/r26-prod/batch10/f49-renewal-cohort-engine/f49-renewal-cohort-engine.service';
import {
  R26ProdAuthGuard,
  type R26AuthenticatedPrincipal,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

export interface R26F49AuthenticatedRequest extends R26AuthRequestLike {
  readonly r26Principal?: R26AuthenticatedPrincipal;
}

@Controller([
  'api/v2/rj_twenty_salesforce/multi-year-renewal-expansion-contraction-cohort-engine',
  'api/v2/r26/f49/renewal-cohort-engine',
])
@UseGuards(R26ProdAuthGuard)
export class R26F49RenewalCohortEngineController {
  constructor(
    @Inject(R26F49RenewalCohortEngineService)
    private readonly cohortService: R26F49RenewalCohortEngineService,
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
  ) {}

  private async resolvePrincipal(
    req: R26F49AuthenticatedRequest,
    requiredRole: R26Role,
  ): Promise<R26AuthenticatedPrincipal> {
    if (req.r26Principal) {
      return req.r26Principal;
    }
    return this.authGuard.authenticateRequest(req, { requiredRole });
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async createCohort(
    @Req() req: R26F49AuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @Body() body: unknown,
  ): Promise<F49CreateResult> {
    const principal = await this.resolvePrincipal(req, 'member');
    const idempotencyKey = idempotencyKeyHeader?.trim() ?? '';
    if (idempotencyKey.length < 4) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key header must be at least 4 characters',
      });
    }
    return this.cohortService.createCohort(principal, idempotencyKey, body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async listCohorts(
    @Req() req: R26F49AuthenticatedRequest,
    @Query('limit') limitRaw?: string,
  ): Promise<F49ListResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    const parsedLimit =
      limitRaw !== undefined && /^\d+$/.test(limitRaw)
        ? Number.parseInt(limitRaw, 10)
        : 50;
    return this.cohortService.listCohorts(principal, parsedLimit);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsage(
    @Req() req: R26F49AuthenticatedRequest,
  ): Promise<F49UsageResult> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.cohortService.getUsage(principal);
  }

  @Post('degraded-mode')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26F49AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<F49DegradedModeResult> {
    const principal = await this.resolvePrincipal(req, 'operator');
    return this.cohortService.setDegradedMode(principal, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getCohortById(
    @Req() req: R26F49AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<R26StateRow> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.cohortService.getCohortById(principal, id);
  }

  @Get(':id/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-store')
  public async streamCohort(
    @Req() req: R26F49AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.resolvePrincipal(req, 'viewer');
    return this.cohortService.streamCohortEvents(principal, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async updateCohort(
    @Req() req: R26F49AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<F49UpdateResult> {
    const principal = await this.resolvePrincipal(req, 'member');
    return this.cohortService.updateCohort(principal, id, body);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async deleteCohort(
    @Req() req: R26F49AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<F49DeleteResult> {
    const principal = await this.resolvePrincipal(req, 'operator');
    return this.cohortService.deleteCohort(principal, id);
  }
}
