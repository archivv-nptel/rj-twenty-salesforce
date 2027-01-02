import { cpqQuoteSchema } from './cpq-quote-query';
import { queryWorkspaceRecord } from '../../security/query-workspace-record';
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
  Param,
  Patch,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import {
  PricebookKeySchema,
  PricebookSchema,
  CreateCpqQuoteSchema,
  F55DegradedModeSchema,
  F55_ALIAS_ROUTE,
  F55_PRIMARY_ROUTE,
  UpdateCpqQuoteSchema,
} from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.schema';
import { R26F55CpqQuotePricerService } from 'src/engine/core-modules/r26-prod/batch11/f55-cpq-quote-pricer/f55-cpq-quote-pricer.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
@UseGuards(R26WorkspacePermissionGuard)
@Controller([F55_PRIMARY_ROUTE, F55_ALIAS_ROUTE])
export class R26F55CpqQuotePricerController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F55CpqQuotePricerService,
  ) {}

  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  public async create(
    @Req() req: R26AuthRequestLike,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Header Idempotency-Key (min 4 chars) is required',
      });
    }
    const parsed = CreateCpqQuoteSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.createQuote(
      auth.tenantId,
      auth.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public async list(
    @Req() req: R26AuthRequestLike,
    @Query('limit') limitRaw?: string,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 50;
    return this.service.listQuotes(
      auth.tenantId,
      Number.isFinite(limit) ? limit : 50,
    );
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public async usage(@Req() req: R26AuthRequestLike) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getUsageSummary(auth.tenantId);
  }

  @Post('degraded-mode')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async setDegradedMode(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = F55DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.setTenantDegraded(auth.tenantId, parsed.data.degraded);
  }

  @Post('catalog')
  @Header('Cache-Control', 'no-store')
  async publish(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'admin',
    });
    const parsed = PricebookSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid pricebook');
    }
    return this.service.publish(auth.tenantId, auth.actorId, parsed.data);
  }
  @Get('catalog')
  @Header('Cache-Control', 'no-store')
  async catalog(@Req() req: R26AuthRequestLike, @Query() query: unknown) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsed = PricebookKeySchema.safeParse(query);
    if (!parsed.success) {
      throw new BadRequestException('Expected pricebook revision and currency');
    }
    return this.service.catalog(
      auth.tenantId,
      parsed.data.pricebookVersion,
      parsed.data.currency,
    );
  }
  @Post('graphql')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async queryRecord(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const principal = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return queryWorkspaceRecord(
      cpqQuoteSchema,
      body,
      'cpqQuote',
      async (id) => {
        const record = await this.service.findQuote(principal.tenantId, id);
        return record
          ? {
              ...record.payloadJson,
              id: record.id,
              status: record.status,
              version: record.version,
            }
          : null;
      },
    );
  }

  @Get(':id/pdf')
  @Header('Cache-Control', 'no-store')
  async download(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return new StreamableFile(
      await this.service.approvedPdf(auth.tenantId, id),
      {
        type: 'application/pdf',
        disposition: 'attachment; filename="approved-quote.pdf"',
      },
    );
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getQuote(auth.tenantId, id);
  }

  @Get(':id/stream')
  @Header('Content-Type', 'text/event-stream')
  @Header('Cache-Control', 'no-store')
  public async stream(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.streamCheckpoints(auth.tenantId, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public async update(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    const parsed = UpdateCpqQuoteSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateQuote(
      auth.tenantId,
      auth.actorId,
      id,
      parsed.data,
      auth.roles.includes('admin'),
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.deleteQuote(auth.tenantId, auth.actorId, id);
  }
}
