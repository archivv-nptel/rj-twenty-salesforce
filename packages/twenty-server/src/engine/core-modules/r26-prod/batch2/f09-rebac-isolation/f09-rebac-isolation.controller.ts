import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';

import {
  BadRequestException,
  Body,
  Controller,
  Inject,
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
  CreateRebacIsolationSchema,
  F09DegradedModeSchema,
  UpdateRebacIsolationSchema,
} from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.schema';
import { R26F09RebacIsolationService } from 'src/engine/core-modules/r26-prod/batch2/f09-rebac-isolation/f09-rebac-isolation.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@UseGuards(R26WorkspacePermissionGuard)
@Controller([
  'api/v2/rj_twenty_salesforce/r22-authzed-rebac-tenant-isolation',
  'api/v2/r26/f09/rebac-isolation',
])
export class R26F09RebacIsolationController {
  constructor(
    @Inject(R26ProdAuthGuard) private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F09RebacIsolationService)
    private readonly service: R26F09RebacIsolationService,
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
    const parsed = CreateRebacIsolationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    const idempotencyKey =
      idempotencyHeader?.trim() || parsed.data.idempotencyKey?.trim();
    if (!idempotencyKey || idempotencyKey.length < 4) {
      throw new BadRequestException('Supply an idempotency key');
    }

    return this.service.createIsolationPolicy(
      principal.tenantId,
      principal.actorId,
      idempotencyKey,
      parsed.data,
    );
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async publish(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() raw: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'admin',
    });
    const parsed = UpdateRebacIsolationSchema.pick({ expectedVersion: true })
      .strict()
      .safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException('Expected version required');
    }
    return this.service.enforce(
      principal.tenantId,
      principal.actorId,
      id,
      undefined,
      parsed.data.expectedVersion,
    );
  }
  @Post(':id/check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async check(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() raw: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsed = CreateRebacIsolationSchema.shape.checkPermission
      .unwrap()
      .pick({ objectType: true, objectId: true, relation: true })
      .extend({
        expectedVersion: UpdateRebacIsolationSchema.shape.expectedVersion,
      })
      .strict()
      .safeParse(raw);
    if (!parsed.success) {
      throw new BadRequestException('Invalid permission check');
    }
    return this.service.enforce(
      principal.tenantId,
      principal.actorId,
      id,
      { ...parsed.data, subjectType: 'user', subjectId: principal.actorId },
      parsed.data.expectedVersion,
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
    const records = await this.service.listIsolationPolicies(
      principal.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
    return {
      feature: 'R26-F09',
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
    return { feature: 'R26-F09', tenantId: principal.tenantId, ...summary };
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
    const parsed = F09DegradedModeSchema.safeParse(body);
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
    const record = await this.service.getIsolationPolicyById(
      principal.tenantId,
      id,
    );
    if (!record) {
      throw new NotFoundException({
        code: 'RESOURCE_NOT_FOUND',
        message: `R26-F09 isolation policy ${id} not found`,
      });
    }
    return { feature: 'R26-F09', record };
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
        message: `R26-F09 isolation policy ${id} not found for streaming`,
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
    const parsed = UpdateRebacIsolationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateIsolationPolicy(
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
    return this.service.deleteIsolationPolicy(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
