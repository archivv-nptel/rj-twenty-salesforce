import {
  R26ConsolePage,
  type R26ConsolePageProps,
  type R26FeatureMetadata,
} from './R26ConsolePage';

const FEATURE_CATALOG: readonly R26FeatureMetadata[] = [
  {
    key: 'R26-F51',
    label: 'Buyer Committee Org Chart & Champion Risk Detector',
    description:
      'Interactive buyer committee org chart mapping economic buyers, champions, blockers, and automated single-threading or departure risk alerts.',
    defaultTemplate: {
      opportunityId: 'opp-ent-5101',
      stakeholders: [
        {
          contactId: 'cnt-cfo-1',
          role: 'ECONOMIC_BUYER',
          sentiment: 'NEUTRAL',
        },
        { contactId: 'cnt-vp-2', role: 'CHAMPION', sentiment: 'STRONG' },
      ],
      singleThreadRiskThreshold: 2,
      detectChampionDeparture: true,
    },
  },
  {
    key: 'R26-F52',
    label: 'Mutual Action Plan & Shared Digital Deal Room',
    description:
      'Collaborative mutual action plan milestones with external buyer visibility, task ownership, target close sequencing, and deal room document tracking.',
    defaultTemplate: {
      opportunityId: 'opp-ent-5201',
      dealRoomSlug: 'acme-fy2027-expansion',
      targetCloseDate: '2027-03-31',
      milestones: [
        {
          title: 'Security Review Sign-Off',
          owner: 'BUYER',
          dueDate: '2027-02-15',
        },
        {
          title: 'Order Form Redlines',
          owner: 'SHARED',
          dueDate: '2027-03-10',
        },
      ],
      externalSharingEnabled: true,
    },
  },
  {
    key: 'R26-F53',
    label: 'Competitive Win/Loss & Objection Intelligence Miner',
    description:
      'Structured win/loss attribution and objection intelligence mining across closed opportunities, linking competitor mentions to battlecard counters.',
    defaultTemplate: {
      opportunityId: 'opp-ent-5301',
      outcome: 'CLOSED_LOST',
      competitorName: 'LegacyCRM Corp',
      primaryObjection: 'IMPLEMENTATION_TIMELINE',
      confidenceScore: 0.91,
    },
  },
  {
    key: 'R26-F54',
    label: 'Relationship Strength & Email/Calendar Decay Scorer',
    description:
      'Automated relationship health scoring combining email reciprocity, calendar cadence, response latency, and engagement decay alerts.',
    defaultTemplate: {
      accountId: 'acc-ent-5401',
      contactId: 'cnt-exec-54',
      lookbackDays: 90,
      emailReciprocityScore: 0.78,
      daysSinceLastMeeting: 21,
      decayAlertThreshold: 0.45,
    },
  },
  {
    key: 'R26-F55',
    label: 'Native CPQ Quote Builder & Product Catalog Pricer',
    description:
      'Native configure-price-quote builder with product catalog bundles, tiered volume discounting, approval guardrails, and PDF quote versioning.',
    defaultTemplate: {
      opportunityId: 'opp-ent-5501',
      currency: 'USD',
      termMonths: 24,
      lineItems: [
        { sku: 'ENT-SEAT-PRO', quantity: 150, unitPrice: 120 },
        { sku: 'SSO-ADDON', quantity: 1, unitPrice: 18000 },
      ],
      discountPercent: 10,
      requiresApproval: false,
    },
  },
];
type R26Batch11ConsolePageProps = Omit<
  R26ConsolePageProps,
  'catalog' | 'batch'
>;
export const R26Batch11ConsolePage = (props: R26Batch11ConsolePageProps) => (
  <R26ConsolePage {...props} batch={11} catalog={FEATURE_CATALOG} />
);
export default R26Batch11ConsolePage;
