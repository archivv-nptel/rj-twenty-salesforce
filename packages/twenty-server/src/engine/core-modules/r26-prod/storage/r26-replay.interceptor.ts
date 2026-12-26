import {
  HttpStatus,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { tap } from 'rxjs';

export function isR26CreateReplay(
  method: string,
  status: number,
  body: unknown,
): boolean {
  return (
    method === 'POST' &&
    status === HttpStatus.CREATED &&
    typeof body === 'object' &&
    body !== null &&
    'replayed' in body &&
    body.replayed === true
  );
}

@Injectable()
export class R26ReplayInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const { method } = http.getRequest<{ method: string }>();
    const response = http.getResponse<{ statusCode: number }>();
    return next.handle().pipe(
      tap((body: unknown) => {
        if (isR26CreateReplay(method, response.statusCode, body)) {
          response.statusCode = HttpStatus.OK;
        }
      }),
    );
  }
}
