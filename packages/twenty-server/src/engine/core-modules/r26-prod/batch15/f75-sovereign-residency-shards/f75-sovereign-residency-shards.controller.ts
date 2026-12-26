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
  Req,
} from '@nestjs/common';

import {
  CREATE_SOVEREIGN_SHARD_SCHEMA,
  DEGRADED_TOGGLE_SCHEMA,
  F75_ALIAS_ROUTE,
  F75_PRIMARY_ROUTE,
  UPDATE_SOVEREIGN_SHARD_SCHEMA,
} from 'src/engine/core-modules/r26-prod/batch15/f75-sovereign-residency-shards/f75-sovereign-residency-shards.schema';
import { R26F75SovereignResidencyShardsService } from 'src/engine/core-modules/r26-prod/batch15/f75-sovereign-residency-shards/f75-sovereign-residency-shards.service';
import {
  type R26AuthRequestLike,
  R26ProdAuthGuard,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F75_PRIMARY_ROUTE, F75_ALIAS_ROUTE])
export class R26F75SovereignResidencyShardsController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F75SovereignResidencyShardsService)
    private readonly service: R26F75SovereignResidencyShardsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const resolvedKey = idempotencyKey?.trim();
    if (!resolvedKey || resolvedKey.length < 4) {
      throw new BadRequestException(
        'Missing or invalid Idempotency-Key header (min 4 chars)',
      );
    }

    const parsed = CREATE_SOVEREIGN_SHARD_SCHEMA.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ZOD_VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }

    return this.service.createSovereignShard(
      principal.tenantId,
      principal.actorId,
      resolvedKey,
      parsed.data,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() req: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.listSovereignShards(principal.tenantId);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async usage(@Req() req: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getUsageSummary(principal.tenantId);
  }

  @Post('degraded')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = DEGRADED_TOGGLE_SCHEMA.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ZOD_VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.setDegradedMode(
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
    return this.service.getSovereignShard(principal.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async stream(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.streamSovereignShard(principal.tenantId, id);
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
    const parsed = UPDATE_SOVEREIGN_SHARD_SCHEMA.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ZOD_VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateSovereignShard(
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
    return this.service.deleteSovereignShard(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
