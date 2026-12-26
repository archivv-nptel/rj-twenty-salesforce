import { BadRequestException } from '@nestjs/common';

import { validateDagAcyclic } from 'src/engine/core-modules/r26-prod/batch1/shared/r26-prod-crypto-resilience';

import { type FormulaDagField } from './f42-visual-formula-dag.schema';

type Value = number | string | boolean;
type Instruction = { literal: Value } | { read: string } | { operator: string };
const PRECEDENCE: Record<string, number> = {
  '==': 1,
  '!=': 1,
  '<': 2,
  '>': 2,
  '<=': 2,
  '>=': 2,
  '+': 3,
  '-': 3,
  '*': 4,
  '/': 4,
};
const INVALID_NAMES = new Set([
  'true',
  'false',
  'constructor',
  'prototype',
  '__proto__',
]);

function reject(code: string): never {
  throw new BadRequestException({ code, message: 'Invalid formula: ' + code });
}

function compile(expression: string) {
  const lexer =
    /\s*(\d+(?:\.\d+)?|[A-Za-z_]\w*|"(?:[^"\\\p{Cc}]|\\["\\])*"|==|!=|<=|>=|[()+*/<>-])/uy;
  const instructions: Instruction[] = [];
  const references = new Set<string>();
  let cursor = 0;
  const next = () => {
    if (cursor === expression.length) {
      return '';
    }
    lexer.lastIndex = cursor;
    const token = lexer.exec(expression);
    if (!token) {
      return reject('UNSAFE_FORMULA_EXPRESSION');
    }
    cursor = lexer.lastIndex;
    return token[1];
  };
  let current = next();
  function parse(minimum: number, depth: number) {
    if (depth > 32) {
      reject('EXPRESSION_TOO_DEEP');
    }
    const operand = current;
    current = next();
    if (operand === '(') {
      parse(1, depth + 1);
      if (current !== ')') {
        reject('UNBALANCED_EXPRESSION');
      }
      current = next();
    } else if (operand === '-') {
      parse(5, depth + 1);
      instructions.push({ operator: 'negate' });
    } else if (operand.startsWith('"')) {
      instructions.push({ literal: JSON.parse(operand) });
    } else if (operand === 'true' || operand === 'false') {
      instructions.push({ literal: operand === 'true' });
    } else if (/^\d/.test(operand) && Number.isFinite(Number(operand))) {
      instructions.push({ literal: Number(operand) });
    } else if (/^[A-Za-z_]/.test(operand) && !INVALID_NAMES.has(operand)) {
      references.add(operand);
      instructions.push({ read: operand });
    } else {
      reject('EXPECTED_OPERAND');
    }
    while (
      Object.prototype.hasOwnProperty.call(PRECEDENCE, current) &&
      PRECEDENCE[current] >= minimum
    ) {
      const operator = current;
      current = next();
      parse(PRECEDENCE[operator] + 1, depth + 1);
      instructions.push({ operator });
    }
  }
  parse(1, 0);
  if (current) {
    reject('UNEXPECTED_TOKEN');
  }
  return { instructions, references };
}

export function compileFormulaGraph(fields: readonly FormulaDagField[]) {
  const names = new Set(fields.map((field) => field.fieldName));
  if (names.size !== fields.length) {
    reject('DUPLICATE_FORMULA_FIELD');
  }
  const edges: { from: string; to: string }[] = [];
  const plans = fields.map(
    ({ fieldName, expression, dependencies, returnType }) => {
      if (INVALID_NAMES.has(fieldName)) {
        reject('RESERVED_IDENTIFIER');
      }
      const { instructions, references } = compile(expression);
      const inferred = [...references].filter((name) => names.has(name));
      if (
        inferred.length !== dependencies.length ||
        inferred.some((name) => !dependencies.includes(name))
      ) {
        reject('DEPENDENCY_MISMATCH');
      }
      for (const from of inferred) {
        edges.push({ from, to: fieldName });
      }
      return { fieldName, returnType, instructions };
    },
  );
  const dag = validateDagAcyclic([...names], edges);
  if (!dag.valid) {
    reject('FORMULA_DAG_CYCLE_DETECTED');
  }
  const lookup = new Map(plans.map((plan) => [plan.fieldName, plan]));
  return {
    topologicalOrder: dag.topologicalOrder,
    edgeCount: edges.length,
    cycleCount: 0 as const,
    plan: dag.topologicalOrder.map(
      (name) => lookup.get(name) ?? reject('UNKNOWN_FIELD'),
    ),
  };
}

function apply(
  operator: string,
  left: Value | undefined,
  right: Value | undefined,
): Value {
  if (operator === '==' || operator === '!=') {
    return operator === '==' ? left === right : left !== right;
  }
  if (
    operator === '+' &&
    typeof left === 'string' &&
    typeof right === 'string'
  ) {
    if (left.length + right.length > 4096) {
      reject('TEXT_LIMIT');
    }
    return left + right;
  }
  if (typeof left !== 'number' || typeof right !== 'number') {
    reject('EXPECTED_NUMBER');
  }
  switch (operator) {
    case '+':
      return left + right;
    case '-':
      return left - right;
    case '*':
      return left * right;
    case '/':
      return right === 0 ? reject('DIVISION_BY_ZERO') : left / right;
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
    default:
      return reject('UNKNOWN_OPERATOR');
  }
}

export function evaluateFormulaGraph(
  plan: ReturnType<typeof compileFormulaGraph>['plan'],
  bindings: Record<string, number>,
) {
  const values: Record<string, Value> = Object.create(null);
  for (const { fieldName, instructions, returnType } of plan) {
    if (Object.prototype.hasOwnProperty.call(bindings, fieldName)) {
      reject('SHADOWED_FORMULA');
    }
    const stack: Value[] = [];
    for (const step of instructions) {
      if ('literal' in step) {
        stack.push(step.literal);
      } else if ('read' in step) {
        if (Object.prototype.hasOwnProperty.call(values, step.read)) {
          stack.push(values[step.read]);
        } else if (Object.prototype.hasOwnProperty.call(bindings, step.read)) {
          stack.push(bindings[step.read]);
        } else {
          reject('MISSING_BINDING');
        }
      } else {
        const right = stack.pop();
        const result =
          step.operator === 'negate'
            ? apply('-', 0, right)
            : apply(step.operator, stack.pop(), right);
        if (typeof result === 'number' && !Number.isFinite(result)) {
          reject('NUMERIC_OVERFLOW');
        }
        stack.push(result);
      }
    }
    const value = stack[0];
    const expected =
      returnType === 'BOOLEAN'
        ? 'boolean'
        : returnType === 'TEXT'
          ? 'string'
          : 'number';
    if (stack.length !== 1 || typeof value !== expected) {
      reject('INVALID_RETURN_TYPE');
    }
    values[fieldName] = value;
  }
  return values;
}
