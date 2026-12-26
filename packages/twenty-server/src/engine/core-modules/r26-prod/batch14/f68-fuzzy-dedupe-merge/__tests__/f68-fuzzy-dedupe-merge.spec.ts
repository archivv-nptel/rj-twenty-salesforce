import { performance } from 'node:perf_hooks';
import { CreateFuzzyDedupeMergeSchema } from '../f68-fuzzy-dedupe-merge.schema';
import {
  applyGoldenRecords,
  computeFuzzyDedupeMerge,
  computeNormalizedDomainHash,
  computeTrigramJaccardSimilarity,
} from '../f68-fuzzy-dedupe-merge.service';

const first = {
  recordId: 'a',
  name: 'Acme Systems',
  domain: 'www.acme.example',
  updatedAtIso: '2026-02-10T00:00:00Z',
};
const second = {
  ...first,
  recordId: 'b',
  industry: 'Finance',
  customFields: { licensed: false, credit: 0 },
};
const input = CreateFuzzyDedupeMergeSchema.parse({
  candidates: [first, second],
  relationships: [{ relationshipId: 'deal', recordId: 'a' }],
});
const run = (data = input, workspace = 'alpha') =>
  computeFuzzyDedupeMerge(workspace, data, 'unit-test-only', performance.now());
it('preserves provenance and redirects links without mutating the source', () => {
  const result = run();
  expect(result.clusters[0].fieldProvenance.industry).toBe('b');
  expect(result.clusters[0].goldenRecord.customFields).toEqual(
    second.customFields,
  );
  expect(applyGoldenRecords(input, result).activeRelationships).toEqual([
    { relationshipId: 'deal', recordId: 'b' },
  ]);
  expect(input.relationships?.[0].recordId).toBe('a');
  expect(run(input, 'beta').attestationHmac).not.toBe(result.attestationHmac);
  expect(run({ ...input, relationships: [] }).mergeDigestSha256).not.toBe(
    result.mergeDigestSha256,
  );
});
it('rejects missing or ambiguous link targets', () => {
  expect(() =>
    run({
      ...input,
      relationships: [{ relationshipId: 'rel', recordId: 'unknown' }],
    }),
  ).toThrow();
  expect(() =>
    run({
      ...input,
      relationships: [
        { relationshipId: 'x', recordId: 'a' },
        { relationshipId: 'x', recordId: 'b' },
      ],
    }),
  ).toThrow();
});
it('never treats punctuation or unrelated non-Latin names as exact matches', () => {
  expect(computeTrigramJaccardSimilarity('.....', '###')).toBe(0);
  expect(computeTrigramJaccardSimilarity('পদ্মা', 'কলকাতা')).toBeLessThan(0.5);
  expect(computeTrigramJaccardSimilarity('Ｋｙｏｔｏ', 'Kyoto')).toBe(1);
});
it('does not merge two contacts based on employer domain alone', () => {
  expect(
    run({
      ...input,
      entityType: 'CONTACT',
      domainMatchBoost: 1,
      candidates: [
        { ...first, name: 'Alex' },
        { ...second, name: 'Wei' },
      ],
    }).clusterCount,
  ).toBe(2);
});
it('validates the normalized domain before hashing', () => {
  expect(computeNormalizedDomainHash('https://WWW.Acme.Example./path')).toBe(
    computeNormalizedDomainHash(undefined, 'ops@acme.example'),
  );
  expect(() =>
    computeNormalizedDomainHash('https://user@other.example'),
  ).toThrow();
});
it('rejects oversized, nested and blank input', () => {
  for (const candidate of [
    { ...first, customFields: { nested: {} } },
    { ...first, name: '  ' },
    { ...first, recordId: ' ' },
  ]) {
    expect(
      CreateFuzzyDedupeMergeSchema.safeParse({
        candidates: [candidate, second],
      }).success,
    ).toBe(false);
  }
  expect(
    CreateFuzzyDedupeMergeSchema.safeParse({
      candidates: Array(201).fill(first),
    }).success,
  ).toBe(false);
});

it('separates unrelated companies with identical names and conflicting domains', () => {
  const data = {
    ...input,
    candidates: [first, { ...second, domain: 'unrelated.example' }],
  };
  const result = run(data);
  expect(result).toMatchObject({
    clusterCount: 2,
    reviewPairCount: 1,
    reversible: false,
    duplicatePairCount: 0,
  });
  expect(result.pairScores[0]).toMatchObject({
    requiresReview: true,
    matched: false,
  });
  expect(applyGoldenRecords(data, result).activeRelationships).toEqual(
    input.relationships,
  );
});

it('blocks indirect same-name links without splitting verified email matches', () => {
  const rows = [
    {
      recordId: 'a',
      name: 'Lee Smith',
      email: 'lee@east.example',
      updatedAtIso: first.updatedAtIso,
    },
    { recordId: 'b', name: 'Lee Smith', updatedAtIso: first.updatedAtIso },
    {
      recordId: 'c',
      name: 'Lee Smith',
      email: 'lee@west.example',
      updatedAtIso: first.updatedAtIso,
    },
    {
      recordId: 'd',
      name: 'Lee Smith',
      email: 'LEE@EAST.EXAMPLE',
      updatedAtIso: first.updatedAtIso,
    },
  ];
  for (const candidates of [rows, [...rows].reverse()]) {
    const result = run({ ...input, entityType: 'CONTACT', candidates });
    expect(result.clusters.map((c) => c.mergedRecordIds)).toEqual([
      ['a', 'd'],
      ['b'],
      ['c'],
    ]);
    expect(result.reviewPairCount).toBe(5);
    expect(result.duplicatePairCount).toBe(1);
  }
});
