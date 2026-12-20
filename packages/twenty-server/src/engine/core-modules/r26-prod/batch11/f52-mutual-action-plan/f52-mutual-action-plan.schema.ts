import { z } from 'zod';

export const F52_EVENT_TYPE =
  'com.meridian.r26.mutual_action_plan_shared_digital_deal_room.v1' as const;

export const F52_PRIMARY_ROUTE =
  'api/v2/rj_twenty_salesforce/mutual-action-plan-shared-digital-deal-room' as const;

export const F52_ALIAS_ROUTE = 'api/v2/r26/f52/mutual-action-plan' as const;

export const MapMilestoneSchema = z.object({
  milestoneId: z.string().min(2).max(64),
  title: z.string().min(2).max(200),
  ownerSide: z.enum(['BUYER', 'SELLER', 'JOINT']),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected dueDate formatted as YYYY-MM-DD'),
  status: z.enum(['PENDING', 'IN_PROGRESS', 'COMPLETED', 'BLOCKED']),
});

export const MapDependencySchema = z.object({
  prerequisiteMilestoneId: z.string().min(2).max(64),
  dependentMilestoneId: z.string().min(2).max(64),
});

export const CreateMutualActionPlanSchema = z.object({
  opportunityId: z.string().min(2).max(128),
  dealRoomTitle: z.string().min(2).max(200),
  targetCloseDate: z
    .string()
    .regex(
      /^\d{4}-\d{2}-\d{2}$/,
      'Expected targetCloseDate formatted as YYYY-MM-DD',
    ),
  milestones: z.array(MapMilestoneSchema).min(1).max(50),
  dependencies: z.array(MapDependencySchema).max(200).default([]),
  guestBuyerEmails: z.array(z.string().email()).max(50).default([]),
  guestAclScope: z
    .enum(['READ_ONLY', 'COMMENT_AND_SIGN'])
    .default('COMMENT_AND_SIGN'),
});

export const UpdateMutualActionPlanSchema = z.object({
  expectedVersion: z.number().int().min(1),
  milestones: z.array(MapMilestoneSchema).min(1).max(50).optional(),
  dependencies: z.array(MapDependencySchema).max(200).optional(),
  guestBuyerEmails: z.array(z.string().email()).max(50).optional(),
  status: z.enum(['ACTIVE', 'DEGRADED', 'COMPLETED', 'FAILED']).optional(),
});

export const F52DegradedModeSchema = z.object({
  degraded: z.boolean(),
});

export type MapMilestone = z.infer<typeof MapMilestoneSchema>;
export type MapDependency = z.infer<typeof MapDependencySchema>;
export type CreateMutualActionPlanInput = z.infer<
  typeof CreateMutualActionPlanSchema
>;
export type UpdateMutualActionPlanInput = z.infer<
  typeof UpdateMutualActionPlanSchema
>;
