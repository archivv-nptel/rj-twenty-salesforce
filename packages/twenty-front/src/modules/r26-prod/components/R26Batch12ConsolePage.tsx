import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F56',
    label: 'Multi-Stage Discount & Deal Desk Approval Gate',
    description:
      'Tiered discount approval routing across Sales Manager, VP Revenue, Finance, and Legal deal desk gates with SLA escalation tracking.',
    defaultTemplate: {
      quoteId: 'qt-ent-5601',
      opportunityId: 'opp-ent-5601',
      requestedDiscountPercent: 28,
      netArrUsd: 185000,
      approvalStages: [
        { stage: 'SALES_MANAGER', status: 'APPROVED' },
        { stage: 'FINANCE_DEAL_DESK', status: 'PENDING' },
      ],
      slaHours: 12,
    },
  },
  {
    key: 'R26-F57',
    label: 'One-Click Quote -> R33 E-Sign -> R20 Invoice Pipeline',
    description:
      'Automated closed-won handoff chaining finalized CPQ quotes into R33 e-signature envelopes and R20 invoice generation with idempotent state checks.',
    defaultTemplate: {
      quoteId: 'qt-ent-5701',
      opportunityId: 'opp-ent-5701',
      esignProvider: 'R33_ESIGN',
      invoiceSystem: 'R20_BILLING',
      autoDispatchInvoice: true,
      paymentTermsDays: 30,
    },
  },
  {
    key: 'R26-F58',
    label: 'Usage-Based Consumption Tier Deal Estimator',
    description:
      'Interactive consumption modeling across volume tiers, overage curves, committed minimums, and projected ARR sensitivity bands.',
    defaultTemplate: {
      opportunityId: 'opp-ent-5801',
      meterName: 'api_events_million',
      monthlyEstimatedUnits: 45,
      committedMinimumUnits: 30,
      tiers: [
        { upToUnits: 25, unitRateUsd: 180 },
        { upToUnits: 100, unitRateUsd: 135 },
      ],
      overageMultiplier: 1.15,
    },
  },
  {
    key: 'R26-F59',
    label: 'Native Multi-Step Sales Sequences via R25 Email Edge',
    description:
      'Multi-step outbound cadence orchestration dispatching personalized emails through R25 Email Edge with reply-stop rules and throttling safeguards.',
    defaultTemplate: {
      sequenceName: 'Enterprise Expansion Outbound v2',
      senderMailboxId: 'mbx-r25-5901',
      steps: [
        { stepOrder: 1, channel: 'EMAIL', delayDays: 0, templateKey: 'intro' },
        {
          stepOrder: 2,
          channel: 'EMAIL',
          delayDays: 3,
          templateKey: 'case_study',
        },
      ],
      stopOnReply: true,
      dailySendCap: 150,
    },
  },
  {
    key: 'R26-F60',
    label: 'R18 Instant Lead-to-Rep Speed-to-Lead Router',
    description:
      'Real-time inbound lead assignment from R18 triggers to available sales reps using round-robin, territory fit, and SLA fallback escalation.',
    defaultTemplate: {
      leadId: 'lead-r18-6001',
      sourceChannel: 'R18_INBOUND_DEMO',
      territoryCode: 'NA-ENT-WEST',
      routingPolicy: 'ROUND_ROBIN_WEIGHTED',
      slaResponseSeconds: 300,
      fallbackQueueId: 'queue-sdr-overflow',
    },
  },
];
type R26Batch12ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch12ConsolePage = (props: R26Batch12ConsolePageProps) => (
  <R26ConsolePage {...props} batch={12} catalog={FEATURE_CATALOG} />
);
export default R26Batch12ConsolePage;
