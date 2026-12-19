import type { OperationContext, User } from '@n8n/db';
import type { ApiKeyScopeRequirement } from '@n8n/decorators';
import type { ApiKeyScope } from '@n8n/permissions';
import { z } from 'zod';

export type Call = {
	user: User;
	ctx: OperationContext;
	scopes: readonly ApiKeyScope[];
	signal: AbortSignal;
};

export type Risk = 'read' | 'write' | 'destructive' | 'admin';

export type Operation = {
	name: string;
	description: string;
	risk: Risk;
	scope: ApiKeyScopeRequirement;
	direct?: boolean;
	enabled?: () => boolean;
	schema: Record<string, unknown>;
	invoke: (call: Call, input: unknown) => Promise<unknown>;
};

/** Only use this error for messages that are safe to show to the caller. */
export class OperationError extends Error {}

export async function parseInput<T extends z.ZodType>(schema: T, value: unknown) {
	const result = await z.safeParseAsync(schema, value);
	if (result.success) return result.data;

	// Messages and record keys can contain caller data. Only report a declared field.
	const [issue] = result.error.issues;
	const key = issue.path[0];
	const field =
		schema instanceof z.ZodObject && typeof key === 'string' && Object.hasOwn(schema.shape, key)
			? ` for ${key}`
			: '';
	throw new OperationError(`Invalid input${field}: ${issue.code}.`);
}

export function operation<T extends z.ZodType>({
	input,
	run,
	...metadata
}: Omit<Operation, 'schema' | 'invoke'> & {
	input: T;
	run: (call: Call, input: z.output<T>) => Promise<unknown>;
}): Operation {
	return {
		...metadata,
		schema: z.toJSONSchema(input, { io: 'input' }),
		invoke: async (call, value) => await run(call, await parseInput(input, value)),
	};
}
