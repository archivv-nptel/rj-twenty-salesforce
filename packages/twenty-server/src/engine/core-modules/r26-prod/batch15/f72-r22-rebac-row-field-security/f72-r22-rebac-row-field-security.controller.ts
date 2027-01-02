import { R26F72FieldMaskingInterceptor } from './f72-field-masking.interceptor';
import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';
import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  UseInterceptors,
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
  CreateR22RebacPolicySchema,
  F72_ALIAS_ROUTE,
  F72_PRIMARY_ROUTE,
  F72DegradedModeSchema,
  UpdateR22RebacPolicySchema,
} from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.schema';
import { R26F72R22RebacRowFieldSecurityService } from 'src/engine/core-modules/r26-prod/batch15/f72-r22-rebac-row-field-security/f72-r22-rebac-row-field-security.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@UseGuards(R26WorkspacePermissionGuard)
@UseInterceptors(R26F72FieldMaskingInterceptor)
@Controller([F72_PRIMARY_ROUTE, F72_ALIAS_ROUTE])
export class R26F72R22RebacRowFieldSecurityController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F72R22RebacRowFieldSecurityService)
    private readonly service: R26F72R22RebacRowFieldSecurityService,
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
    const parsed = CreateR22RebacPolicySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    if (
      !principal.roles.includes('admin') &&
      (parsed.data.actorRelations.some(
        (role) => !['viewer', 'editor'].includes(role),
      ) ||
        !parsed.data.requireTerritoryScope ||
        !parsed.data.enforceStrictMasking ||
        parsed.data.territoryEdges?.length)
    ) {
      throw new ForbiddenException('Policy overrides require an administrator');
    }
    return this.service.createSecurityPolicy(
      principal.tenantId,
      principal.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listSecurityPolicies(
      principal.tenantId,
      principal.roles.includes('admin') ? null : principal.actorId,
    );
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
    const parsed = F72DegradedModeSchema.safeParse(body);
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
    return this.service.getSecurityPolicy(
      principal.tenantId,
      id,
      principal.roles.includes('admin') ? null : principal.actorId,
    );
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
    return this.service.streamSecurityPolicy(
      principal.tenantId,
      id,
      principal.roles.includes('admin') ? null : principal.actorId,
    );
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
    const parsed = UpdateR22RebacPolicySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    if (!principal.roles.includes('admin')) {
      throw new ForbiddenException('Policy updates require an administrator');
    }
    return this.service.updateSecurityPolicy(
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
    return this.service.deleteSecurityPolicy(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
