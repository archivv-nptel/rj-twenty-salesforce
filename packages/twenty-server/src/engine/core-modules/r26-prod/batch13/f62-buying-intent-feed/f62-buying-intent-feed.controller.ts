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
  CreateBuyingIntentFeedSchema,
  F62_ALIAS_ROUTE,
  F62_PRIMARY_ROUTE,
  F62DegradedModeSchema,
  UpdateBuyingIntentFeedSchema,
} from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.schema';
import { R26F62BuyingIntentFeedService } from 'src/engine/core-modules/r26-prod/batch13/f62-buying-intent-feed/f62-buying-intent-feed.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
@UseGuards(R26WorkspacePermissionGuard)
@Controller([F62_PRIMARY_ROUTE, F62_ALIAS_ROUTE])
export class R26F62BuyingIntentFeedController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F62BuyingIntentFeedService)
    private readonly service: R26F62BuyingIntentFeedService,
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
    if (idempotencyKey.trim().startsWith('intent:')) {
      throw new BadRequestException('Reserved delivery key');
    }
    const parsed = CreateBuyingIntentFeedSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.ingestFeed(
      principal.tenantId,
      principal.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Post('webhook')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async webhook(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('x-r26-signature') signature?: string,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    return this.service.receiveWebhook(
      principal.tenantId,
      principal.actorId,
      body,
      signature,
    );
  }

  @Post('stream/import')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async importStream(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'operator',
    });
    return this.service.importStream(
      principal.tenantId,
      principal.actorId,
      body,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(@Req() request: R26AuthRequestLike) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return this.service.listFeeds(principal.tenantId);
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
    const parsed = F62DegradedModeSchema.safeParse(body);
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
    return this.service.getFeed(principal.tenantId, id);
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
    return this.service.streamFeed(principal.tenantId, id);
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
    const parsed = UpdateBuyingIntentFeedSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateFeed(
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
    return this.service.deleteFeed(principal.tenantId, principal.actorId, id);
  }
}
