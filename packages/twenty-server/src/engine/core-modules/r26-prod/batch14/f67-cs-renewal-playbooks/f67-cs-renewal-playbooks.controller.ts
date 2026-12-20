import {
  BadRequestException,
  Body,
  Controller,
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
  CreateCsRenewalPlaybookSchema,
  F67_ALIAS_ROUTE,
  F67_PRIMARY_ROUTE,
  F67DegradedModeSchema,
  UpdateCsRenewalPlaybookSchema,
} from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.schema';
import { R26F67CsRenewalPlaybooksService } from 'src/engine/core-modules/r26-prod/batch14/f67-cs-renewal-playbooks/f67-cs-renewal-playbooks.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F67_PRIMARY_ROUTE, F67_ALIAS_ROUTE])
export class R26F67CsRenewalPlaybooksController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F67CsRenewalPlaybooksService)
    private readonly service: R26F67CsRenewalPlaybooksService,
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
    const parsed = CreateCsRenewalPlaybookSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.createRenewalPlaybook(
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
    return this.service.listRenewalPlaybooks(principal.tenantId);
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
    const parsed = F67DegradedModeSchema.safeParse(body);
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
    return this.service.getRenewalPlaybook(principal.tenantId, id);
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
    return this.service.streamRenewalPlaybook(principal.tenantId, id);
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
    const parsed = UpdateCsRenewalPlaybookSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateRenewalPlaybook(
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
    return this.service.deleteRenewalPlaybook(
      principal.tenantId,
      principal.actorId,
      id,
    );
  }
}
