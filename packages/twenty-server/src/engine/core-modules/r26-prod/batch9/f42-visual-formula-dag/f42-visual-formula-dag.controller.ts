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
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';

import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

import {
  F42_ALIAS_ROUTE,
  F42_PRIMARY_ROUTE,
} from './f42-visual-formula-dag.schema';
import {
  R26F42VisualFormulaDagService,
  type F42CreateResponse,
} from './f42-visual-formula-dag.service';

@UseGuards(R26WorkspacePermissionGuard)
@Controller([F42_PRIMARY_ROUTE, F42_ALIAS_ROUTE])
export class R26F42VisualFormulaDagController {
  constructor(
    @Inject(R26F42VisualFormulaDagService)
    private readonly service: R26F42VisualFormulaDagService,
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ): Promise<F42CreateResponse> {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'member',
    });
    const key = (idempotencyKey ?? '').trim();
    if (key.length < 4) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency-Key header (min 4 chars) is required',
      });
    }
    return this.service.create(
      principal.tenantId,
      principal.actorId,
      key,
      body,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(
    @Req() req: R26AuthRequestLike,
    @Query('limit') limit?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsedLimit = limit ? Number.parseInt(limit, 10) : undefined;
    return this.service.list(
      principal.tenantId,
      Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    );
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsage(@Req() req: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getUsage(principal.tenantId);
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
    return this.service.setDegradedMode(principal.tenantId, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getById(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getById(principal.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream')
  public async streamById(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.streamById(principal.tenantId, id);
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
    return this.service.update(principal.tenantId, principal.actorId, id, body);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.remove(principal.tenantId, principal.actorId, id);
  }
}
