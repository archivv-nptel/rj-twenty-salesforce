import {
  Inject,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import {
  R26ProdAuthGuard,
  type R26AuthRequestLike,
  type R26AuthenticatedPrincipal,
} from './r26-prod-auth.guard';
export const R26_PRINCIPAL = Symbol('r26-principal');
export type R26Request = R26AuthRequestLike & {
  [R26_PRINCIPAL]: R26AuthenticatedPrincipal;
};

@Injectable()
export class R26WorkspacePermissionGuard implements CanActivate {
  constructor(
    @Inject(R26ProdAuthGuard) private readonly guard: R26ProdAuthGuard,
  ) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<R26Request>();
    request[R26_PRINCIPAL] = await this.guard.authenticateRequest(request, {
      requiredRole: 'viewer',
    });
    return true;
  }
}
