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
} from '@nestjs/common';

import {
  F43DegradedModeSchema,
  F43_ALIAS_ROUTE,
  F43_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.schema';
import {
  R26F43BitemporalPipelineReplayService,
  type F43ReplayResponse,
} from 'src/engine/core-modules/r26-prod/batch9/f43-bitemporal-pipeline-replay/f43-bitemporal-pipeline-replay.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F43_PRIMARY_ROUTE, F43_ALIAS_ROUTE])
export class R26F43BitemporalPipelineReplayController {
  constructor(
    @Inject(R26F43BitemporalPipelineReplayService)
    private readonly service: R26F43BitemporalPipelineReplayService,
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() request: R26AuthRequestLike,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<F43ReplayResponse> {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'member',
    });

    const trimmedKey = idempotencyKey?.trim() ?? '';
    if (trimmedKey.length < 4) {
      throw new BadRequestException({
        code: 'MISSING_IDEMPOTENCY_KEY',
        message:
          'Idempotency-Key header with at least 4 characters is required',
      });
    }

    return this.service.createReplay(principal, trimmedKey, body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(
    @Req() request: R26AuthRequestLike,
    @Query('limit') limitRaw?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    const parsedLimit = limitRaw ? Number(limitRaw) : undefined;
    const limit =
      parsedLimit !== undefined && Number.isFinite(parsedLimit)
        ? parsedLimit
        : undefined;
    return this.service.listReplays(principal, limit);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsage(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.getUsage(principal);
  }

  @Post('degraded-mode')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });

    const parsed = F43DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'INVALID_REQUEST_PAYLOAD',
        message: 'Validation failed for F43DegradedModeSchema',
        issues: parsed.error.issues,
      });
    }

    return this.service.setDegradedMode(principal, parsed.data.degraded);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getById(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.getReplayById(principal, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async stream(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.streamReplayCheckpoints(principal, id);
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
    return this.service.updateReplay(principal, id, body);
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
    return this.service.deleteReplay(principal, id);
  }
}
