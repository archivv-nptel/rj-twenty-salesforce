import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F61',
    label: 'Multi-Touch Attribution Ledger (R12 Social + R05 Web + R07)',
    description:
      'Cross-channel revenue attribution ledger reconciling R12 social campaigns, R05 web sessions, and R07 pipeline events with time-decay and W-shaped weighting.',
    defaultTemplate: {
      opportunityId: 'opp-ent-6101',
      attributionModel: 'W_SHAPED',
      totalRevenueUsd: 240000,
      touchpoints: [
        { channel: 'R12_SOCIAL', weight: 0.3, campaignId: 'cmp-li-6101' },
        { channel: 'R05_WEB', weight: 0.4, sessionId: 'web-sess-6101' },
        { channel: 'R07_PIPELINE', weight: 0.3, eventId: 'evt-r07-6101' },
      ],
      currency: 'USD',
    },
  },
  {
    key: 'R26-F62',
    label: 'Signal-Based Buying-Intent Trigger Feed',
    description:
      'Prioritized account intent feed aggregating pricing-page spikes, executive hiring signals, and integration docs visits into actionable outreach triggers.',
    defaultTemplate: {
      accountId: 'acc-ent-6201',
      signalType: 'PRICING_PAGE_SURGE',
      intentScore: 87,
      confidenceLevel: 'HIGH',
      sourceSignals: ['pricing_view_3x', 'security_whitepaper_dl'],
      windowHours: 24,
    },
  },
  {
    key: 'R26-F63',
    label: 'R16 Outbound Sequence & Pricing-Offer A/B Testing',
    description:
      'Controlled experimentation engine splitting R16 outbound sequences and pricing offers across variants with reply-rate, conversion, and statistical lift tracking.',
    defaultTemplate: {
      experimentName: 'Q4 Annual Prepay vs Ramp Offer',
      sequenceId: 'seq-r16-6301',
      trafficSplitPercent: 50,
      variants: [
        { key: 'A', offerLabel: '10% Annual Prepay Discount' },
        { key: 'B', offerLabel: '90-Day Ramp Pricing' },
      ],
      primaryMetric: 'MEETING_BOOKED_RATE',
      minSampleSize: 200,
    },
  },
  {
    key: 'R26-F64',
    label: 'Parent-Child Global Account Hierarchy & Whitespace Matrix',
    description:
      'Global parent-child corporate family roll-up combining contracted ARR, subsidiary ownership links, and product-line whitespace expansion opportunities.',
    defaultTemplate: {
      parentAccountId: 'acc-global-6401',
      subsidiaryAccountIds: ['acc-emea-6402', 'acc-apac-6403'],
      totalFamilyArrUsd: 920000,
      whitespaceMatrix: [
        { productLine: 'CORE_CRM', penetratedSubsidiaries: 3, target: 3 },
        { productLine: 'REVOPS_AI', penetratedSubsidiaries: 1, target: 3 },
      ],
      regionRollup: 'GLOBAL',
    },
  },
  {
    key: 'R26-F65',
    label: 'Live R21 Support-Health & Churn-Risk Account Sidebar',
    description:
      'Real-time account sidebar streaming R21 ticket backlog severity, SLA breach counts, NPS trends, and composite churn-risk alerts directly on account records.',
    defaultTemplate: {
      accountId: 'acc-ent-6501',
      r21HealthScore: 62,
      churnRiskBand: 'ELEVATED',
      openEscalatedTickets: 3,
      slaBreachesLast30d: 1,
      recommendedAction: 'EXECUTIVE_SPONSOR_CHECKIN',
    },
  },
];
type R26Batch13ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch13ConsolePage = (props: R26Batch13ConsolePageProps) => (
  <R26ConsolePage {...props} batch={13} catalog={FEATURE_CATALOG} />
);
export default R26Batch13ConsolePage;
