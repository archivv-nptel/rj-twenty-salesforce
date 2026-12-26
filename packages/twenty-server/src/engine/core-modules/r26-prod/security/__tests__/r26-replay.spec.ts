import { isR26CreateReplay } from 'src/engine/core-modules/r26-prod/storage/r26-replay.interceptor';

describe('R26 replay response status', () => {
  it('changes only a confirmed replay of a create operation', () => {
    expect(isR26CreateReplay('POST', 201, { replayed: true })).toBe(true);
    expect(isR26CreateReplay('POST', 201, { replayed: false })).toBe(false);
    expect(isR26CreateReplay('POST', 201, { replayed: 'true' })).toBe(false);
    expect(isR26CreateReplay('POST', 201, null)).toBe(false);
    expect(isR26CreateReplay('POST', 201, {})).toBe(false);
    expect(isR26CreateReplay('POST', 409, { replayed: true })).toBe(false);
    expect(isR26CreateReplay('PATCH', 201, { replayed: true })).toBe(false);
  });
});
