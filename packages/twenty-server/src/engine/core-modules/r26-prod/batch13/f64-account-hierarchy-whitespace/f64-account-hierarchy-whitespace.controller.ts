import { R26WorkspacePermissionGuard } from 'src/engine/core-modules/r26-prod/security/r26-workspace-permission.guard';
import {
  Body,
  Controller,
  UseGuards,
  Delete,
  Get,
  Header,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  R26_F64_ALIAS_ROUTE,
  R26_F64_PRIMARY_ROUTE,
} from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.schema';
import { R26F64AccountHierarchyWhitespaceService } from 'src/engine/core-modules/r26-prod/batch13/f64-account-hierarchy-whitespace/f64-account-hierarchy-whitespace.service';
import { type R26AuthRequestLike } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';
@UseGuards(R26WorkspacePermissionGuard)
@Controller([R26_F64_PRIMARY_ROUTE, R26_F64_ALIAS_ROUTE])
export class R26F64AccountHierarchyWhitespaceController {
  constructor(
    @Inject(R26F64AccountHierarchyWhitespaceService)
    private readonly service: R26F64AccountHierarchyWhitespaceService,
  ) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  public create(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.service.create(req, body, idempotencyKey);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  public list(@Req() req: R26AuthRequestLike, @Query('limit') limit?: string) {
    return this.service.list(req, limit);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  public getUsage(@Req() req: R26AuthRequestLike) {
    return this.service.getUsage(req);
  }

  @Post('degraded-mode')
  @Header('Cache-Control', 'no-store')
  public setDegradedMode(
    @Req() req: R26AuthRequestLike,
    @Body() body: unknown,
  ) {
    return this.service.setDegradedMode(req, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  public getById(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    return this.service.getById(req, id);
  }

  @Get(':id/stream')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/event-stream; charset=utf-8')
  public stream(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    return this.service.stream(req, id);
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  public update(
    @Req() req: R26AuthRequestLike,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.service.update(req, id, body);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  public delete(@Req() req: R26AuthRequestLike, @Param('id') id: string) {
    return this.service.delete(req, id);
  }
}
