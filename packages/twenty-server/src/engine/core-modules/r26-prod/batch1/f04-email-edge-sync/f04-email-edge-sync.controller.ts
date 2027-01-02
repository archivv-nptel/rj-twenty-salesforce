import { R26WorkspacePermissionGuard } from '../../security/r26-workspace-permission.guard';
import {
  BadRequestException,
  Body,
  Controller,
  Inject,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { type z } from 'zod';

import {
  CreateEmailEdgeSyncSchema,
  DegradedModeToggleSchema,
  ListEmailEdgeSyncQuerySchema,
  UpdateEmailEdgeSyncSchema,
} from 'src/engine/core-modules/r26-prod/batch1/f04-email-edge-sync/f04-email-edge-sync.schema';
import {
  R26F04EmailEdgeSyncService,
  type DegradedModeResult,
  type DeleteEmailSyncResult,
  type EmailSyncUsageSummaryResult,
  type GetEmailSyncResult,
  type IngestEmailSyncResult,
  type ListEmailSyncsResult,
  type UpdateEmailSyncResult,
} from 'src/engine/core-modules/r26-prod/batch1/f04-email-edge-sync/f04-email-edge-sync.service';
import {
  R26ProdAuthGuard,
  type R26AuthenticatedPrincipal,
  type R26AuthRequestLike,
  type R26Role,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

function validateWithZod<TSchema extends z.ZodType>(
  schema: TSchema,
  rawInput: unknown,
  label: string,
): z.infer<TSchema> {
  const parsed = schema.safeParse(rawInput);
  if (!parsed.success) {
    throw new BadRequestException({
      code: 'VALIDATION_FAILED',
      message: `Invalid ${label} payload`,
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

@Controller([
  'api/v2/rj_twenty_salesforce/r25-omnichannel-email-edge-sync',
  'api/v2/r26/f04/email-edge-sync',
])
@UseGuards(R26WorkspacePermissionGuard)
export class R26F04EmailEdgeSyncController {
  constructor(
    @Inject(R26F04EmailEdgeSyncService)
    private readonly service: R26F04EmailEdgeSyncService,
    @Inject(R26ProdAuthGuard) private readonly authGuard: R26ProdAuthGuard,
  ) {}

  private async authenticate(
    request: R26AuthRequestLike,
    requiredRole?: R26Role,
  ): Promise<R26AuthenticatedPrincipal> {
    return this.authGuard.authenticateRequest(request, { requiredRole });
  }

  @Post('delta')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async pull(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const principal = await this.authenticate(req, 'operator');
    return this.service.pullDelta(principal, body);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Header('Cache-Control', 'no-store')
  public async ingestEmailSync(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKeyHeader?: string,
  ): Promise<IngestEmailSyncResult> {
    const principal = await this.authenticate(request, 'member');
    const rawIdempotencyKey =
      idempotencyKeyHeader ??
      (typeof request.headers?.['idempotency-key'] === 'string'
        ? request.headers['idempotency-key']
        : undefined);
    const idempotencyKey = rawIdempotencyKey?.trim();
    if (!idempotencyKey || idempotencyKey.length < 4) {
      throw new BadRequestException(
        'Idempotency-Key header is required (min 4 chars)',
      );
    }
    const validated = validateWithZod(
      CreateEmailEdgeSyncSchema,
      body,
      'email edge sync creation',
    );
    return this.service.ingestEmailSync(principal, {
      ...validated,
      idempotencyKey,
    });
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async listSyncs(
    @Req() request: R26AuthRequestLike,
    @Query() query: Record<string, unknown>,
  ): Promise<ListEmailSyncsResult> {
    const principal = await this.authenticate(request, 'viewer');
    const validated = validateWithZod(
      ListEmailEdgeSyncQuerySchema,
      query ?? {},
      'email edge sync list query',
    );
    return this.service.listSyncs(principal, validated);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async getUsageSummary(
    @Req() request: R26AuthRequestLike,
  ): Promise<EmailSyncUsageSummaryResult> {
    const principal = await this.authenticate(request, 'viewer');
    return this.service.getUsageSummary(principal);
  }

  @Post('degraded-mode')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  public async setTenantDegraded(
    @Req() request: R26AuthRequestLike,
    @Body() body: unknown,
  ): Promise<DegradedModeResult> {
    const principal = await this.authenticate(request, 'operator');
    const validated = validateWithZod(
      DegradedModeToggleSchema,
      body,
      'degraded mode toggle',
    );
    return this.service.setTenantDegraded(principal, validated);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream; charset=utf-8')
  public async streamProgressSse(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<string> {
    const principal = await this.authenticate(request, 'viewer');
    return this.service.streamProgressSse(principal, id);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getSyncById(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<GetEmailSyncResult> {
    const principal = await this.authenticate(request, 'viewer');
    return this.service.getSyncById(principal, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async updateSync(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<UpdateEmailSyncResult> {
    const principal = await this.authenticate(request, 'member');
    const validated = validateWithZod(
      UpdateEmailEdgeSyncSchema,
      body,
      'email edge sync update',
    );
    return this.service.updateSync(principal, id, validated);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async deleteSync(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
  ): Promise<DeleteEmailSyncResult> {
    const principal = await this.authenticate(request, 'operator');
    return this.service.deleteSync(principal, id);
  }
}
