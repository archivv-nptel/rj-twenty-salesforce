import {
  BadRequestException,
  Body,
  Controller,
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
} from '@nestjs/common';

import {
  CreateVoiceTtsSessionSchema,
  F29DegradedModeSchema,
  F29_ALIAS_ROUTE,
  F29_PRIMARY_ROUTE,
  TtsPlanInputSchema,
  UpdateVoiceTtsSessionSchema,
  VadConfigSchema,
  VoiceCommandInputSchema,
} from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.schema';
import { R26F29VoiceTtsCommandService } from 'src/engine/core-modules/r26-prod/batch6/f29-voice-tts-command/f29-voice-tts-command.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

@Controller([F29_PRIMARY_ROUTE, F29_ALIAS_ROUTE])
export class R26F29VoiceTtsCommandController {
  constructor(
    private readonly authGuard: R26ProdAuthGuard,
    private readonly service: R26F29VoiceTtsCommandService,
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
      requiredRole: 'member',
    });
    if (!idempotencyKey || idempotencyKey.trim().length < 4) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Header Idempotency-Key (min 4 chars) is required',
      });
    }
    const parsed = CreateVoiceTtsSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.createSession(
      auth.tenantId,
      auth.actorId,
      idempotencyKey.trim(),
      parsed.data,
    );
  }

  @Post('vad/segment')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async segmentVad(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsed = VadConfigSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.analyzeVad(auth.tenantId, parsed.data);
  }

  @Post('tts/plan')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async planTts(@Req() req: R26AuthRequestLike, @Body() body: unknown) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsed = TtsPlanInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.planTts(auth.tenantId, parsed.data);
  }

  @Post('command/parse')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async parseCommand(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    const parsed = VoiceCommandInputSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.parseIntent(auth.tenantId, parsed.data);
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
    return this.service.listSessions(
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
    const parsed = F29DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.setTenantDegraded(auth.tenantId, parsed.data.degraded);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public async getOne(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'viewer',
    });
    return this.service.getSession(auth.tenantId, id);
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
      requiredRole: 'member',
    });
    const parsed = UpdateVoiceTtsSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'VALIDATION_ERROR',
        issues: parsed.error.issues,
      });
    }
    return this.service.updateSession(
      auth.tenantId,
      auth.actorId,
      id,
      parsed.data,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public async remove(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    const auth = await this.authGuard.authenticateRequest(req, {
      requiredRole: 'operator',
    });
    return this.service.deleteSession(auth.tenantId, auth.actorId, id);
  }
}
