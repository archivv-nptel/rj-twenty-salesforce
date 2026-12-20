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
  CREATE_NL_EXECUTION_PLAN_SCHEMA,
  DEGRADED_TOGGLE_SCHEMA,
  F80_ALIAS_ROUTE,
  F80_PRIMARY_ROUTE,
  UPDATE_NL_EXECUTION_PLAN_SCHEMA,
} from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.schema';
import { R26F80AutonomousNlAiExecutionService } from 'src/engine/core-modules/r26-prod/batch16/f80-autonomous-nl-ai-execution/f80-autonomous-nl-ai-execution.service';
import {
  type R26AuthRequestLike,
  R26ProdAuthGuard,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F80_PRIMARY_ROUTE, F80_ALIAS_ROUTE])
export class R26F80AutonomousNlAiExecutionController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F80AutonomousNlAiExecutionService)
    private readonly service: R26F80AutonomousNlAiExecutionService,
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

    const parsed = CREATE_NL_EXECUTION_PLAN_SCHEMA.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ZOD_VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }

    return this.service.createExecutionPlan(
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
    return this.service.listExecutionPlans(principal.tenantId);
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
    return this.service.getExecutionPlan(principal.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async stream(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.streamExecutionPlan(principal.tenantId, id);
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
    const parsed = UPDATE_NL_EXECUTION_PLAN_SCHEMA.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'ZOD_VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateExecutionPlan(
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
    return this.service.deleteExecutionPlan(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
