import { z } from 'zod';

export const F54_EVENT_TYPE =
  'com.meridian.r26.relationship_strength_email_calendar_decay_scorer.v1' as const;

export const F54_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/relationship-strength-email-calendar-decay-scorer' as const;

export const F54_ALIAS_ROUTE =
  'api/v2/r26/f54/relationship-decay-scorer' as const;

export const DEFAULT_PERSONAL_DOMAIN_BLOCKLIST = [
  'gmail.com',
  'yahoo.com',
  'icloud.com',
  'outlook.com',
] as const;

export const RelationshipInteractionSchema = z.object({
  interactionId: z.string().min(2).max(128),
  channel: z.enum(['EMAIL', 'CALENDAR', 'CALL']),
  counterpartyEmail: z.string().email(),
  daysAgo: z.number().min(0).max(3650),
  replyIntentScore: z.number().min(0).max(1),
});

export const CreateRelationshipDecaySchema = z.object({
  accountId: z.string().min(2).max(128),
  halfLifeDays: z.number().min(1).max(90).default(14),
  personalDomainBlocklist: z
    .array(z.string().min(1).max(128))
    .max(100)
    .default([...DEFAULT_PERSONAL_DOMAIN_BLOCKLIST]),
  interactions: z.array(RelationshipInteractionSchema).min(1).max(200),
  refreshLagMinutes: z.number().min(0).max(1440).default(1.5),
});

export const UpdateRelationshipDecaySchema = z.object({
  expectedVersion: z.number().int().min(1),
  interactions: z
    .array(RelationshipInteractionSchema)
    .min(1)
    .max(200)
    .optional(),
  halfLifeDays: z.number().min(1).max(90).optional(),
  refreshLagMinutes: z.number().min(0).max(1440).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F54DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type RelationshipInteraction = z.infer<
  typeof RelationshipInteractionSchema
>;
export type CreateRelationshipDecayInput = z.infer<
  typeof CreateRelationshipDecaySchema
>;
export type UpdateRelationshipDecayInput = z.infer<
  typeof UpdateRelationshipDecaySchema
>;
