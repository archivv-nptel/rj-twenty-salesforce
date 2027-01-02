import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';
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
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';

import {
  CreateFuzzyDedupeMergeSchema,
  F68_ALIAS_ROUTE,
  F68_PRIMARY_ROUTE,
  F68DegradedModeSchema,
  UpdateFuzzyDedupeMergeSchema,
} from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.schema';
import { R26F68FuzzyDedupeMergeService } from 'src/engine/core-modules/r26-prod/batch14/f68-fuzzy-dedupe-merge/f68-fuzzy-dedupe-merge.service';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
} from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

const UnmergeGoldenRecordSchema = z.object({
  expectedVersion: z.number().int().min(1),
});

@UseGuards(R26WorkspacePermissionGuard)
@Controller([F68_PRIMARY_ROUTE, F68_ALIAS_ROUTE])
export class R26F68FuzzyDedupeMergeController {
  constructor(
    @Inject(R26ProdAuthGuard)
    private readonly authGuard: R26ProdAuthGuard,
    @Inject(R26F68FuzzyDedupeMergeService)
    private readonly service: R26F68FuzzyDedupeMergeService,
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
    const parsed = CreateFuzzyDedupeMergeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    if (parsed.data.nativeCrm) {
      await this.authGuard.authenticateRequest(request, {
        requiredRole: 'admin',
      });
    }
    return this.service.createMerge(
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
    return this.service.listMerges(principal.tenantId);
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
    const parsed = F68DegradedModeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.setDegradedMode(
      principal.tenantId,
      parsed.data.degraded,
    );
  }

  @Get('candidates')
  @Header('Cache-Control', 'no-store')
  public async search(
    @Req() request: R26AuthRequestLike,
    @Query('name') raw: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    const name = z
      .string()
      .trim()
      .min(3)
      .max(128)
      .regex(/[\p{L}\p{N}]/u)
      .safeParse(raw);
    if (!name.success) {
      throw new BadRequestException(
        'Provide a candidate name of 3 to 128 characters',
      );
    }
    return this.service.searchCandidates(principal.tenantId, name.data);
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
    return this.service.getMerge(principal.tenantId, id);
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
    return this.service.streamMerge(principal.tenantId, id);
  }

  @Post(':id/unmerge')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  public async unmerge(
    @Req() request: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const principal = await this.authGuard.authenticateRequest(request, {
      requiredRole: 'member',
    });
    const parsed = UnmergeGoldenRecordSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.unmergeGoldenRecord(
      principal.tenantId,
      principal.actorId,
      id,
      parsed.data.expectedVersion,
      'UNMERGE_COMPLETED',
      undefined,
      principal.roles.includes('admin'),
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
    const parsed = UpdateFuzzyDedupeMergeSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    return this.service.updateMerge(
      principal.tenantId,
      principal.actorId,
      id,
      parsed.data,
      principal.roles.includes('admin'),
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
    return this.service.deleteMerge(principal.tenantId, principal.actorId, id);
  }
}
