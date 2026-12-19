import { JwtService } from '@n8n/backend-services';
import { ApiKey, ApiKeyRepository, type User } from '@n8n/db';
import { Service } from '@n8n/di';
import { ForbiddenError, NotFoundError } from '@n8n/errors';
import { type ApiKeyScope, getApiKeyScopesForRole, hasGlobalScope } from '@n8n/permissions';
import { JsonWebTokenError } from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';

import { ApiKeyAuthStrategy } from '@/services/api-key-auth.strategy';
import { PREFIX_LEGACY_API_KEY, PublicApiKeyService } from '@/services/public-api-key.service';

import { McpSettingsService } from './mcp.settings.service';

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
	) {}

	private async checkAccess(user: User) {
		if (!(await this.settings.isEnabled()) || !hasGlobalScope(user, 'mcpApiKey:create')) {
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

	async rotateApiKey(user: User) {
		await this.checkAccess(user);
		const scopes = getApiKeyScopesForRole(user);
		if (!scopes.length) throw new ForbiddenError('No MCP key scopes available');

		const apiKey = this.jwt.sign('mcpApiKey', { sub: user.id, iss: ISSUER, jti: randomUUID() });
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
	): Promise<{ user: User; scopes: readonly ApiKeyScope[] } | undefined> {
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
			const issued = new Set(grant.apiKeyScopes);
			const scopes = getApiKeyScopesForRole(user).filter((scope) => issued.has(scope));
			return scopes.length ? { user, scopes } : undefined;
		} catch (error) {
			if (error instanceof JsonWebTokenError) return undefined;
			throw error;
		}
	}
}
