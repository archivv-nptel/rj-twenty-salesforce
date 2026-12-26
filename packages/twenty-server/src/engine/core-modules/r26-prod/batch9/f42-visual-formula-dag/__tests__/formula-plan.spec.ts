import { BadRequestException } from '@nestjs/common';
import { type FormulaDagField } from '../f42-visual-formula-dag.schema';
import { compileFormulaGraph, evaluateFormulaGraph } from '../formula-plan';

const field = (
  fieldName: string,
  expression: string,
  dependencies: string[] = [],
  returnType: FormulaDagField['returnType'] = 'NUMBER',
) => ({ fieldName, expression, dependencies, returnType });
const run = (
  fields: FormulaDagField[],
  bindings: Record<string, number> = {},
) => evaluateFormulaGraph(compileFormulaGraph(fields).plan, bindings);

describe('restricted formula plans', () => {
  it('evaluates in dependency order with precedence, unary signs, comparisons and typed text', () => {
    const fields = [
      field('positive', 'amount >= 20', ['amount'], 'BOOLEAN'),
      field('label', '"Total" + " USD"', [], 'TEXT'),
      field('amount', '(x + 1)*5 - -2 / 2'),
    ];
    expect(run(fields, { x: 3 })).toEqual({
      positive: true,
      label: 'Total USD',
      amount: 21,
    });
    expect(run(fields, { x: 2 })).toMatchObject({
      positive: false,
      amount: 16,
    });
  });
  it.each([
    '1/0',
    '0/0',
    'unknown+1',
    'a.b',
    'evil(1)',
    '1;2',
    '1e999',
    '"x"',
    '1 +',
    '(1',
    '1 2',
    '__proto__',
    '-'.repeat(50) + '1',
  ])('rejects %s', (expression) => {
    expect(() => run([field('total', expression)])).toThrow(
      BadRequestException,
    );
  });
  it('rejects renamed inputs, hidden edges, transitive cycles, duplicate IDs and shadowed fields', () => {
    for (const graph of [
      [field('a', 'c', ['c']), field('b', 'a', ['a']), field('c', 'b', ['b'])],
      [field('a', '1'), field('b', 'a')],
      [field('renamed', '1'), field('b', 'a', ['a'])],
      [field('a', '1'), field('a', '2')],
    ]) {
      expect(() => compileFormulaGraph(graph)).toThrow(BadRequestException);
    }
    expect(() => run([field('a', '1')], { a: 2 })).toThrow(BadRequestException);
  });
  it('bounds evaluation at the 50-field limit', () => {
    const { plan } = compileFormulaGraph(
      Array.from({ length: 50 }, (_, index) =>
        index === 0
          ? field('f0', '1')
          : field('f' + index, 'f' + (index - 1) + ' + 1', ['f' + (index - 1)]),
      ),
    );
    const start = process.hrtime.bigint();
    const result = evaluateFormulaGraph(plan, {});
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    expect(result.f49).toBe(50);
    expect(ms).toBeLessThan(15);
  });
});
