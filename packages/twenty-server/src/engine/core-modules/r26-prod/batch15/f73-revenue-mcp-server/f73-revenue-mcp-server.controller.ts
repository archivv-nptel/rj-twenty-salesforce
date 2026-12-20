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
import { z } from 'zod';

import {
  CreateRevenueMcpCallSchema,
  F73_ALIAS_ROUTE,
  F73_PRIMARY_ROUTE,
  F73DegradedModeSchema,
  UpdateRevenueMcpCallSchema,
} from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.schema';
import { R26F73RevenueMcpServerService } from 'src/engine/core-modules/r26-prod/batch15/f73-revenue-mcp-server/f73-revenue-mcp-server.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

const McpJsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]),
  method: z.string().min(1).max(128),
  params: z.record(z.string(), z.unknown()).optional(),
});

@Controller([F73_PRIMARY_ROUTE, F73_ALIAS_ROUTE])
export class R26F73RevenueMcpServerController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F73RevenueMcpServerService)
    private readonly service: R26F73RevenueMcpServerService,
  ) {}

  @Post('rpc')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async handleRpc(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    const parsed = McpJsonRpcRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.handleJsonRpc(
      principal.tenantId,
      principal.actorId,
      parsed.data,
      [...principal.roles],
    );
  }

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
    const parsed = CreateRevenueMcpCallSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.executeMcpCall(
      principal.tenantId,
      principal.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Get('tools')
  @Header('Cache-Control', 'no-store')
  public async listTools(@Req() request: R26AuthRequestLike) {
    await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listTools();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listCalls(principal.tenantId);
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
    const parsed = F73DegradedModeSchema.safeParse(body);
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
    return this.service.getCall(principal.tenantId, id);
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
    return this.service.streamCall(principal.tenantId, id);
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
    const parsed = UpdateRevenueMcpCallSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateCall(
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
    return this.service.deleteCall(principal.tenantId, principal.actorId, id);
  }
}
