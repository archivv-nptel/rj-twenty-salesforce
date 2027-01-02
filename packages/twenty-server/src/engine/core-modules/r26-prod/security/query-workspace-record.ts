import { BadRequestException } from '@nestjs/common';
import {
  execute,
  Kind,
  parse,
  validate,
  type DocumentNode,
  type GraphQLSchema,
} from 'graphql';
import { z } from 'zod';

const requestSchema = z
  .object({
    query: z.string().min(1).max(8192),
    operationName: z.string().max(128).nullish(),
    variables: z.record(z.string(), z.unknown()).nullish(),
  })
  .strict();

export async function queryWorkspaceRecord(
  schema: GraphQLSchema,
  body: unknown,
  field: string,
  lookup: (id: string) => Promise<Record<string, unknown> | null>,
) {
  const parsed = requestSchema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException('Invalid GraphQL request');
  }
  const { query, operationName, variables } = parsed.data;
  let document: DocumentNode;
  try {
    document = parse(query, { maxTokens: 256 });
  } catch {
    throw new BadRequestException('Invalid GraphQL document');
  }
  const operation = document.definitions[0];
  if (
    document.definitions.length !== 1 ||
    operation.kind !== Kind.OPERATION_DEFINITION ||
    operation.operation !== 'query' ||
    operation.selectionSet.selections.length !== 1 ||
    operation.selectionSet.selections[0].kind !== Kind.FIELD ||
    operation.selectionSet.selections[0].name.value !== field
  ) {
    throw new BadRequestException('Expected one record query');
  }
  const errors = validate(schema, document);
  if (errors.length) {
    return { errors: errors.map(({ message }) => ({ message })) };
  }
  const result = await execute({
    schema,
    document,
    operationName,
    variableValues: variables,
    rootValue: {
      [field]: async ({ id }: { id: string }) =>
        z.uuid().safeParse(id).success ? lookup(id) : null,
    },
  });
  if (result.errors?.length) {
    return {
      data: null,
      errors: [{ message: 'Unable to resolve the requested record' }],
    };
  }
  return { data: result.data };
}
