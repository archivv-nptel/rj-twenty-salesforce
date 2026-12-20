import { z } from 'zod';

export const F38_FEATURE_CODE = 'R26-F38' as const;

export const F38_EVENT_TYPE =
  'com.meridian.r26.standalone_web_application.v1' as const;

export const F38_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/standalone-web-application' as const;

export const F38_ALIAS_ROUTE = 'api/v2/r26/f38/standalone-web-app' as const;

export const F38_LCP_SLA_MS = 1200;
export const F38_CLS_SLA = 0.05;
export const F38_INP_SLA_MS = 100;

export const F38_ACTIVE_ROUTES = [
  '/objects/:name',
  '/record/:id',
  '/forecasts',
  '/deal-rooms',
  '/apps',
  '/settings/territories',
] as const;

export const F38_SSO_MODES = ['OIDC', 'SAML', 'PASSKEY', 'LOCAL'] as const;

export const F38_ONBOARDING_STEPS = [
  'WELCOME',
  'IMPORT',
  'SSO',
  'COMPLETE',
] as const;

export const CreateWebSessionSchema = z.object({
  activeRoute: z.enum(F38_ACTIVE_ROUTES),
  ssoMode: z.enum(F38_SSO_MODES),
  prefsJsonb: z.record(z.string(), z.unknown()).default({}),
  wcag22AaEnabled: z.boolean().default(true),
  onboardingStep: z.enum(F38_ONBOARDING_STEPS).default('WELCOME'),
  commandPaletteEnabled: z.boolean().default(true),
  measuredLcpMs: z.number().positive().max(10_000).default(820),
  measuredCls: z.number().min(0).max(1).default(0.02),
  measuredInpMs: z.number().positive().max(2000).default(54),
});

export const UpdateWebSessionSchema = z.object({
  expectedVersion: z.number().int().min(1),
  activeRoute: z.enum(F38_ACTIVE_ROUTES).optional(),
  prefsJsonb: z.record(z.string(), z.unknown()).optional(),
  onboardingStep: z.enum(F38_ONBOARDING_STEPS).optional(),
  measuredLcpMs: z.number().positive().max(10_000).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F38DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type CreateWebSessionInput = z.infer<typeof CreateWebSessionSchema>;
export type UpdateWebSessionInput = z.infer<typeof UpdateWebSessionSchema>;
export type F38DegradedModeInput = z.infer<typeof F38DegradedModeSchema>;
