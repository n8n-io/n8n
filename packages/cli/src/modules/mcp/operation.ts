import type { OperationContext, User } from '@n8n/db';
import type { ApiKeyScopeRequirement } from '@n8n/decorators';
import { hasGlobalScope, type ApiKeyScope, type AuthPrincipal, type Scope } from '@n8n/permissions';
import { z } from 'zod';

import { apiKeyScopesSatisfy, scopesInRequirement } from '@/public-api/public-api-route-resolver';

type KnowledgeScope = `knowledge:${'create' | 'read' | 'update' | 'delete' | 'list'}`;

// Each project operation must also check access to its target at execution time.
const projectScopes = [
	'app:create',
	'app:read',
	'app:update',
	'app:delete',
	'app:list',
	'mcpServer:create',
	'mcpServer:read',
	'mcpServer:update',
	'mcpServer:delete',
	'mcpServer:list',
	'mcpServer:publish',
	'workflow:share',
	'workflow:unshare',
	'credential:connect',
	'credential:share',
	'credential:unshare',
	'knowledge:create',
	'knowledge:read',
	'knowledge:update',
	'knowledge:delete',
	'knowledge:list',
] as const satisfies readonly (Scope | KnowledgeScope)[];
const globalScopes = [
	'modelUsage:read',
	'breakingChanges:list',
	'breakingChanges:migrate',
	'workersView:manage',
] as const satisfies readonly Scope[];

export type EditorScope = (typeof projectScopes)[number] | (typeof globalScopes)[number];
const editorScopes = new Set<string>([...projectScopes, ...globalScopes]);

export function isEditorScope(scope: string): scope is EditorScope {
	return editorScopes.has(scope);
}

export function allowsEditorScope(user: AuthPrincipal, scope: EditorScope): boolean {
	const global = globalScopes.find((required) => required === scope);
	return global ? !!user.role?.scopes && hasGlobalScope(user, global) : isEditorScope(scope);
}

export type Call = {
	user: User;
	ctx: OperationContext;
	scopes: readonly ApiKeyScope[];
	editorScopes?: readonly EditorScope[];
	isOperationAvailable?: (operation: Operation) => boolean;
	signal: AbortSignal;
};

export type Risk = 'read' | 'write' | 'destructive' | 'admin';

export type Operation = {
	name: string;
	description: string;
	risk: Risk;
	scope: ApiKeyScopeRequirement | { editor: EditorScope };
	direct?: boolean;
	enabled?: () => boolean;
	schema: Record<string, unknown>;
	invoke: (call: Call, input: unknown) => Promise<unknown>;
};

export function scopeAtoms(scope: Operation['scope']): readonly (ApiKeyScope | EditorScope)[] {
	if (typeof scope === 'object' && 'editor' in scope) return [scope.editor];
	return scopesInRequirement(scope);
}

export function permits(call: Call, scope: Operation['scope']): boolean {
	if (typeof scope === 'object' && 'editor' in scope) {
		return (
			call.editorScopes?.includes(scope.editor) === true &&
			allowsEditorScope(call.user, scope.editor)
		);
	}
	return scopesInRequirement(scope).length > 0 && apiKeyScopesSatisfy(call.scopes, scope);
}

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
