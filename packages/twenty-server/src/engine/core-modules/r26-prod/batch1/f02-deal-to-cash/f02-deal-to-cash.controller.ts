import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { type z } from 'zod';

import {
  type R26AuthenticatedPrincipal,
  type R26AuthRequestLike,
  R26ProdAuthGuard,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
import {
  CreateDealToCashSyncSchema,
  DegradedModeToggleSchema,
  UpdateDealToCashSyncSchema,
} from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.schema';
import {
  type DealToCashCreateResponse,
  type DealToCashDegradedToggleResponse,
  type DealToCashDeleteResponse,
  type DealToCashGetResponse,
  type DealToCashListResponse,
  type DealToCashUpdateResponse,
  type DealToCashUsageResponse,
  R26F02DealToCashService,
} from 'src/engine/core-modules/r26-prod/batch1/f02-deal-to-cash/f02-deal-to-cash.service';

export interface R26AuthenticatedRequest extends R26AuthRequestLike {
  readonly r26Principal?: R26AuthenticatedPrincipal;
  readonly principal?: R26AuthenticatedPrincipal;
}

const ROLE_WEIGHT: Record<R26Role, number> = {
  viewer: 1,
  member: 2,
  operator: 3,
  admin: 4,
};

function parseWithSchema<TOutput>(
  schema: z.ZodType<TOutput>,
  payload: unknown,
): TOutput {
  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new BadRequestException({
      code: 'VALIDATION_ERROR',
      message: 'Request payload validation failed',
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

function assertRoleSatisfied(
  principal: R26AuthenticatedPrincipal,
  requiredRole?: R26Role,
): void {
  if (principal.roles.length === 0) {
    throw new ForbiddenException({
      code: 'FORBIDDEN_ROLE',
      message: 'Principal has no assigned workspace roles',
      retryable: false,
      cacheControl: 'no-store',
    });
  }
  if (!requiredRole) {
    return;
  }
  const minWeight = ROLE_WEIGHT[requiredRole];
  const maxRoleWeight = Math.max(
    ...principal.roles.map((role) => ROLE_WEIGHT[role]),
  );
  if (maxRoleWeight < minWeight) {
    throw new ForbiddenException({
      code: 'FORBIDDEN_ROLE',
      message: `Role "${requiredRole}" or higher is required`,
      retryable: false,
      cacheControl: 'no-store',
    });
  }
}

@UseGuards(R26WorkspacePermissionGuard)
@Controller([
  'api/v2/rj_twenty_salesforce/deal-to-cash-r20-r33-billing-sign-sync',
  'api/v2/r26/f02/deal-to-cash',
])
@UseGuards(R26ProdAuthGuard)
export class R26F02DealToCashController {
  constructor(
    @Inject(R26F02DealToCashService)
    private readonly dealToCashService: R26F02DealToCashService,
    @Optional()
    @Inject(R26ProdAuthGuard)
    private readonly authGuard?: R26ProdAuthGuard,
  ) {}

  private async resolveAuthenticatedPrincipal(
    req: R26AuthenticatedRequest,
    requiredRole?: R26Role,
  ): Promise<R26AuthenticatedPrincipal> {
    const attachedPrincipal = req.r26Principal ?? req.principal;
    if (attachedPrincipal) {
      assertRoleSatisfied(attachedPrincipal, requiredRole);
      return attachedPrincipal;
    }

    if (!this.authGuard) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'Authenticated workspace principal is required',
        retryable: false,
        cacheControl: 'no-store',
      });
    }

    return this.authGuard.authenticateRequest(req, { requiredRole });
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  public async createSync(
    @Req() req: R26AuthenticatedRequest,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKeyHeader?: string,
  ): Promise<DealToCashCreateResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'member');
    const parsed = parseWithSchema(CreateDealToCashSyncSchema, body);

    return this.dealToCashService.createSync({
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      input: parsed,
      headerIdempotencyKey: idempotencyKeyHeader,
    });
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async listSyncs(
    @Req() req: R26AuthenticatedRequest,
    @Query('limit') limitRaw?: string,
  ): Promise<DealToCashListResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'viewer');
    let limit = 50;
    if (limitRaw !== undefined && limitRaw.trim().length > 0) {
      const parsedLimit = Number(limitRaw);
      if (
        !Number.isInteger(parsedLimit) ||
        parsedLimit < 1 ||
        parsedLimit > 200
      ) {
        throw new BadRequestException({
          code: 'VALIDATION_ERROR',
          message: 'Query parameter limit must be an integer between 1 and 200',
        });
      }
      limit = parsedLimit;
    }

    return this.dealToCashService.listSyncs(principal.tenantId, limit);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsageSummary(
    @Req() req: R26AuthenticatedRequest,
  ): Promise<DealToCashUsageResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'viewer');
    return this.dealToCashService.getUsageSummary(principal.tenantId);
  }

  @Post('degraded-mode')
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthenticatedRequest,
    @Body() body: unknown,
  ): Promise<DealToCashDegradedToggleResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'admin');
    const parsed = parseWithSchema(DegradedModeToggleSchema, body);

    return this.dealToCashService.setTenantDegraded(
      principal.tenantId,
      parsed.degraded,
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getSyncById(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<DealToCashGetResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'viewer');
    return this.dealToCashService.getSyncById(principal.tenantId, id);
  }

  @Post(':id/dispatch')
  @Header('Cache-Control', 'no-store')
  public async dispatch(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const auth = await this.resolveAuthenticatedPrincipal(req, 'operator');
    return this.dealToCashService.dispatch(auth.tenantId, auth.actorId, id);
  }
  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async updateSync(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<DealToCashUpdateResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'member');
    const parsed = parseWithSchema(UpdateDealToCashSyncSchema, body);

    return this.dealToCashService.updateSync({
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      id,
      input: parsed,
    });
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async deleteSync(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<DealToCashDeleteResponse> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'member');
    return this.dealToCashService.deleteSync({
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      id,
    });
  }

  @Get(':id/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-store')
  public async streamProgress(
    @Req() req: R26AuthenticatedRequest,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.resolveAuthenticatedPrincipal(req, 'viewer');
    return this.dealToCashService.streamProgressSse(principal.tenantId, id);
  }
}
