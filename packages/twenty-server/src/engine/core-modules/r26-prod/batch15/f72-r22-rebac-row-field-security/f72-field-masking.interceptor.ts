import { R26_PRINCIPAL } from '../../security/r26-workspace-permission.guard';
import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import { type Observable } from 'rxjs';
import { map } from 'rxjs/operators';

import { type R26AuthenticatedPrincipal } from 'src/engine/core-modules/r26-prod/security/r26-prod-auth.guard';

const REDACTED_MARKER = '[REDACTED_SOC2_HIPAA]';
const MAX_MASK_DEPTH = 12;

const UNMASK_ROLES = new Set<string>([
  'compliance_auditor',
  'field_unmask',
  'super_admin',
  'admin',
]);

const UNMASK_PERMISSION = 'r26:field:unmask';

const SENSITIVE_FIELD_KEYS = new Set<string>([
  'ssn',
  'socialsecuritynumber',
  'salary',
  'compensation',
  'taxid',
  'ein',
  'medicalnotes',
  'healthrecord',
  'bankaccount',
  'routingnumber',
  'iban',
]);

type R26PrincipalWithPermissions = R26AuthenticatedPrincipal & {
  readonly roles: readonly string[];
  readonly permissions?: readonly string[];
};

type R26RequestWithPrincipal = {
  readonly [R26_PRINCIPAL]?: R26AuthenticatedPrincipal;
  readonly r26Principal?: R26PrincipalWithPermissions;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function canPrincipalUnmask(
  principal: R26PrincipalWithPermissions | undefined,
): boolean {
  if (!principal) {
    return false;
  }
  if (
    Array.isArray(principal.roles) &&
    principal.roles.some((role) => UNMASK_ROLES.has(role))
  ) {
    return true;
  }
  if (
    Array.isArray(principal.permissions) &&
    principal.permissions.includes(UNMASK_PERMISSION)
  ) {
    return true;
  }
  return false;
}

function walkAndMask(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_MASK_DEPTH) {
    return REDACTED_MARKER;
  }
  if (seen.has(value)) {
    return REDACTED_MARKER;
  }

  if (Array.isArray(value)) {
    seen.add(value);
    const result = value.map((item) => walkAndMask(item, depth + 1, seen));
    seen.delete(value);
    return result;
  }

  if (!isPlainObject(value)) {
    return value;
  }

  seen.add(value);
  const masked: Record<string, unknown> = {};
  for (const [key, entryValue] of Object.entries(value)) {
    if (SENSITIVE_FIELD_KEYS.has(key.toLowerCase())) {
      masked[key] = REDACTED_MARKER;
    } else {
      masked[key] = walkAndMask(entryValue, depth + 1, seen);
    }
  }
  seen.delete(value);
  return masked;
}

/**
 * Recursively masks sensitive SOC2/HIPAA fields in plain objects and arrays.
 * Protected by a max depth guard (12) and cycle tracking via WeakSet.
 */
export function maskSensitiveFieldsDeep(
  value: unknown,
  canUnmask: boolean,
): unknown {
  if (canUnmask) {
    return value;
  }
  return walkAndMask(value, 0, new WeakSet<object>());
}

@Injectable()
export class R26F72FieldMaskingInterceptor implements NestInterceptor {
  public intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    const request = context
      .switchToHttp()
      .getRequest<R26RequestWithPrincipal>();
    const canUnmask = canPrincipalUnmask(
      request?.[R26_PRINCIPAL] ?? request?.r26Principal,
    );

    if (canUnmask) {
      return next.handle();
    }

    return next
      .handle()
      .pipe(
        map((responseBody) => maskSensitiveFieldsDeep(responseBody, false)),
      );
  }
}
