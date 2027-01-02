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
  CreatePartnerDealRegSchema,
  F66_ALIAS_ROUTE,
  F66_PRIMARY_ROUTE,
  F66DegradedModeSchema,
  UpdatePartnerDealRegSchema,
} from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.schema';
import { R26F66PartnerPrmDealRegService } from 'src/engine/core-modules/r26-prod/batch14/f66-partner-prm-deal-reg/f66-partner-prm-deal-reg.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
function partnerOwner(principal: {
  roles: readonly string[];
  actorId: string;
}) {
  return principal.roles.some((role) => role === 'operator' || role === 'admin')
    ? null
    : principal.actorId;
}
@UseGuards(R26WorkspacePermissionGuard)
@Controller([F66_PRIMARY_ROUTE, F66_ALIAS_ROUTE])
export class R26F66PartnerPrmDealRegController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F66PartnerPrmDealRegService)
    private readonly service: R26F66PartnerPrmDealRegService,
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
    const parsed = CreatePartnerDealRegSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.createDealRegistration(
      principal.tenantId,
      principal.actorId,
      idempotencyKey.trim(),
      partnerOwner(principal) === null
        ? parsed.data
        : {
            ...parsed.data,
            partnerId: principal.actorId,
            partnerTier: 'REGISTERED',
            r22PartnerRoleScope: 'partner:deal_reg:isolated',
            protectionWindowDays: 90,
            r20PayoutAccountId: undefined,
          },
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listDealRegistrations(
      principal.tenantId,
      partnerOwner(principal),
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
    const parsed = F66DegradedModeSchema.safeParse(body);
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
    return this.service.getDealRegistration(
      principal.tenantId,
      id,
      partnerOwner(principal),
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
    return this.service.streamDealRegistration(
      principal.tenantId,
      id,
      partnerOwner(principal),
    );
  }

  @Post(':id/payout')
  @HttpCode(200)
  public async payout(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    return this.service.payout(principal.tenantId, principal.actorId, id);
  }
  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async update(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    const parsed = UpdatePartnerDealRegSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateDealRegistration(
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
    return this.service.deleteDealRegistration(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
