import { JwtService } from '@n8n/backend-services';
import { ApiKey, ApiKeyRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';
import { type ApiKeyScope, getApiKeyScopesForRole, hasGlobalScope } from '@n8n/permissions';
import { JsonWebTokenError } from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';

import { ApiKeyAuthStrategy } from '@/services/api-key-auth.strategy';
import { PREFIX_LEGACY_API_KEY, PublicApiKeyService } from '@/services/public-api-key.service';

import { McpProtectedResource } from './mcp-protected-resource';
import { McpSettingsService } from './mcp.settings.service';
import { type EditorScope, scopeAtoms } from './operation';

type KeyPreset = 'read-only' | 'build' | 'full';
type KeyScope = ApiKeyScope | EditorScope;

// A scope must be on this list and its enabled operations must match the preset.
const readScopes = new Set<KeyScope>([
	'workflow:list',
	'workflow:read',
	'workflowTags:list',
	'agent:list',
	'agent:read',
	'app:list',
	'app:read',
	'credential:list',
	'credential:read',
	'dataTable:list',
	'dataTable:read',
	'dataTableColumn:read',
	'dataTableRow:read',
	'execution:list',
	'execution:read',
	'executionTags:list',
	'executionLimit:read',
	'insights:read',
	'modelUsage:read',
	'folder:list',
	'folder:read',
	'knowledge:list',
	'knowledge:read',
	'mcpServer:list',
	'mcpServer:read',
	'project:list',
	'skill:list',
	'skill:read',
	'tag:list',
	'tag:read',
	'testRun:list',
	'testRun:read',
]);
const buildScopes = new Set<KeyScope>([
	...readScopes,
	'workflow:create',
	'workflow:update',
	'workflowTags:update',
	'agent:create',
	'agent:update',
	'app:create',
	'app:update',
	'dataTable:create',
	'dataTable:update',
	'dataTableColumn:create',
	'dataTableColumn:update',
	'folder:create',
	'folder:update',
	'knowledge:create',
	'knowledge:update',
	'mcpServer:create',
	'mcpServer:update',
	'skill:create',
	'skill:update',
	'tag:create',
	'tag:update',
]);

const AUDIENCE = 'mcp-server-api';
const LABEL = 'n8n instance MCP (role-based v1)';
// The signed issuer distinguishes role-based keys from keys for selected workflows.
const ISSUER = 'n8n:instance-mcp:v1';

@Service()
export class McpServerApiKeyService {
	constructor(
		private readonly repository: ApiKeyRepository,
		private readonly jwt: JwtService,
		private readonly strategy: ApiKeyAuthStrategy,
		private readonly publicKeys: PublicApiKeyService,
		private readonly settings: McpSettingsService,
		private readonly resource: McpProtectedResource,
	) {}

	private async checkAccess(user: User) {
		if (
			user.disabled ||
			!(await this.settings.isEnabled()) ||
			!hasGlobalScope(user, 'mcpApiKey:create')
		) {
			throw new ForbiddenError('MCP key access is not enabled');
		}
	}

	async getApiKey(user: User) {
		await this.checkAccess(user);
		const record = await this.repository.findOneBy({
			userId: user.id,
			audience: AUDIENCE,
			label: LABEL,
		});
		if (!record?.scopes.length) throw new NotFoundError('No instance MCP key found');
		return { ...record, apiKey: this.publicKeys.redactApiKey(record.apiKey), expiresAt: null };
	}

	private keyScopes(user: User, preset?: KeyPreset) {
		const scopes = getApiKeyScopesForRole(user);
		const editorScopes = this.resource.editorScopesForKey(user);
		// Existing API clients rotate without options. Keep their role-based grant.
		if (preset === undefined) return { scopes, editorScopes };

		const operations = this.resource.getKeyOperations();
		const available = new Set(operations.flatMap(({ scope }) => scopeAtoms(scope)));
		const allowed = preset === 'build' ? buildScopes : readScopes;
		const selected = new Set<KeyScope>(
			[...scopes, ...editorScopes].filter(
				(scope) => available.has(scope) && (preset === 'full' || allowed.has(scope)),
			),
		);
		// A single atom can enable several actions. Exclude it if any action exceeds
		// the preset. For an allOf requirement, a missing atom already blocks the action.
		if (preset !== 'full') {
			for (const { scope, risk } of operations) {
				if (risk === 'read' || (preset === 'build' && risk === 'write')) continue;
				if (
					typeof scope === 'object' &&
					'allOf' in scope &&
					!scope.allOf.every((atom) => selected.has(atom))
				) {
					continue;
				}
				for (const atom of scopeAtoms(scope)) selected.delete(atom);
			}
		}
		return {
			scopes: scopes.filter((scope) => selected.has(scope)),
			editorScopes: editorScopes.filter((scope) => selected.has(scope)),
		};
	}

	async rotateApiKey(user: User, preset?: KeyPreset) {
		await this.checkAccess(user);
		if (!hasGlobalScope(user, 'mcpApiKey:rotate')) {
			throw new ForbiddenError('Cannot rotate MCP keys');
		}
		const { scopes, editorScopes } = this.keyScopes(user, preset);
		if (!scopes.length) throw new ForbiddenError('No MCP key scopes available');

		const apiKey = this.jwt.sign('mcpApiKey', {
			sub: user.id,
			iss: ISSUER,
			jti: randomUUID(),
			preset,
			editorScopes,
		});
		const owner = { userId: user.id, audience: AUDIENCE } as const;
		const record = this.repository.create({ ...owner, label: LABEL, apiKey, scopes });
		await this.repository.manager.transaction(async (manager) => {
			await manager.delete(ApiKey, owner);
			await manager.save(record);
		});
		// Only the rotation response contains the complete key.
		return { ...record, expiresAt: null };
	}

	async authenticate(
		token: string,
	): Promise<
		{ user: User; scopes: readonly ApiKeyScope[]; editorScopes: readonly EditorScope[] } | undefined
	> {
		if (!token || token.startsWith(PREFIX_LEGACY_API_KEY) || !(await this.settings.isEnabled())) {
			return undefined;
		}
		try {
			const grant = await this.strategy.buildTokenGrant(token, {
				audience: AUDIENCE,
				issuer: ISSUER,
			});
			if (!grant || !Array.isArray(grant.apiKeyScopes) || !grant.apiKeyScopes.length) {
				return undefined;
			}
			const user = grant.subject;
			if (!hasGlobalScope(user, 'mcpApiKey:create')) return undefined;
			const { preset, editorScopes: signed } = this.jwt.verify<{
				preset?: KeyPreset;
				editorScopes?: unknown;
			}>('mcpApiKey', token, { issuer: ISSUER, subject: user.id });
			// Recheck the preset if a new action now uses one of the issued scopes.
			const eligible = this.keyScopes(user, preset);
			const issued = new Set(grant.apiKeyScopes);
			const scopes = eligible.scopes.filter((scope) => issued.has(scope));
			if (!scopes.length) return undefined;
			const editorScopes = Array.isArray(signed)
				? eligible.editorScopes.filter((scope) => signed.includes(scope))
				: [];
			return { user, scopes, editorScopes };
		} catch (error) {
			if (error instanceof JsonWebTokenError) return undefined;
			throw error;
		}
	}
}
