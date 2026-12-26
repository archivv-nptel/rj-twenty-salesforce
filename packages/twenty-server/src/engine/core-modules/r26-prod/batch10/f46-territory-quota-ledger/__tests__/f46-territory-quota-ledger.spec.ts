import { postCredit } from '../quota-posting';
import { buildTerritoryQuotaManifest } from '../f46-territory-quota-ledger.service';
import { randomBytes } from 'node:crypto';

const west = {
  ruleId: 'aa',
  territoryCode: 'west',
  ownerRepId: 'first',
  geoMatch: 'CA',
  segment: 'SMB' as const,
  quotaUsd: 100,
  attainedUsd: 20,
};
const east = { ...west, ruleId: 'bb', ownerRepId: 'second' };
const assignment = {
  tenantId: 'acme',
  fiscalQuarter: 'FY28-Q1',
  rules: [east, west],
  precedenceEdges: [],
  sampleLeadGeo: 'ca',
  sampleLeadSegment: 'SMB',
  signingSecret: randomBytes(32).toString('hex'),
};
const credit = {
  entryId: '1',
  kind: 'CREDIT' as const,
  cents: 1001,
  sourceId: 'deal-1',
  leadGeo: 'CA',
  leadSegment: 'SMB' as const,
};
it('breaks equal priorities by stable ID and respects explicit precedence', () => {
  expect(buildTerritoryQuotaManifest(assignment).matchedRuleId).toBe('aa');
  expect(
    buildTerritoryQuotaManifest({
      ...assignment,
      precedenceEdges: [
        { higherPriorityRuleId: 'bb', lowerPriorityRuleId: 'aa' },
      ],
    }).matchedRuleId,
  ).toBe('bb');
});
it('reverses the original cents and owner, including after a mid-quarter change', () => {
  const history = postCredit([], credit, west, 'actor', 2);
  expect(() =>
    postCredit(history, { ...credit, entryId: '2' }, east, 'actor', 3),
  ).toThrow();
  const reverse = { kind: 'REVERSE' as const, entryId: '3', reverses: '1' };
  const result = postCredit(history, reverse, east, 'mgr', 3);
  expect(result[1]).toMatchObject({
    cents: -1001,
    ownerRepId: 'first',
    actorId: 'mgr',
  });
  expect(
    buildTerritoryQuotaManifest({ ...assignment, history: result })
      .totalAttainedUsd,
  ).toBe(40);
  expect(() =>
    postCredit(result, { ...reverse, entryId: '4' }, east, 'mgr', 4),
  ).toThrow();
  expect(() => postCredit([], credit, undefined, 'actor', 2)).toThrow();
});
