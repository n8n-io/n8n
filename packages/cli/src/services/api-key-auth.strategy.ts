import { Logger } from '@n8n/backend-common';
import { Time } from '@n8n/constants';
import type { AuthenticatedRequest, TokenGrant } from '@n8n/db';
import { ApiKeyRepository } from '@n8n/db';
import { Service } from '@n8n/di';
import { GLOBAL_AGENT_ROLE_SLUG } from '@n8n/permissions';
import { TokenExpiredError } from 'jsonwebtoken';

import { isApiKeyAuthEnabled } from '@/public-api';

import type {
	AuthStrategy,
	AuthStrategyOptions,
	AuthStrategyResult,
} from '@n8n/backend-services/auth';
import { JwtService, API_KEY_PURPOSES } from '@n8n/backend-services';
import { API_KEY_AUDIENCE, API_KEY_ISSUER, PREFIX_LEGACY_API_KEY } from './public-api-key.service';

const API_KEY_HEADER = 'x-n8n-api-key';
const LAST_USED_AT_THROTTLE_MS = 1 * Time.minutes.toMilliseconds;

@Service()
export class ApiKeyAuthStrategy implements AuthStrategy {
	constructor(
		private readonly apiKeyRepository: ApiKeyRepository,
		private readonly jwtService: JwtService,
		private readonly logger: Logger,
	) {}

	async buildTokenGrant(
		token: string,
		options?: AuthStrategyOptions,
	): Promise<TokenGrant | false | null> {
		if (typeof token !== 'string' || !token) return null;

		const issuer = options?.issuer ?? API_KEY_ISSUER;
		const audience = options?.audience ?? API_KEY_AUDIENCE;

		// Abstain from non-API-key JWTs so other strategies (e.g. ScopedJwtStrategy) can handle them.
		// Legacy keys (PREFIX_LEGACY_API_KEY prefix) are never JWTs — skip the decode for them.
		// A null decode means the string is not a structurally valid JWT — reject authentication.
		if (!token.startsWith(PREFIX_LEGACY_API_KEY)) {
			const decoded = this.jwtService.decodeUnverified<{ iss?: string }>(token);
			// Note: decodeUnverified casts its return as T, but jwt.decode() can still return null at runtime.
			if (decoded === null) return false;
			if (decoded.iss !== issuer) return null;
		}

		const apiKeyRecord = await this.apiKeyRepository.findOne({
			where: { apiKey: token, audience },
			relations: { user: { role: true } },
		});

		if (!apiKeyRecord?.user) return false;

		if (apiKeyRecord.user.disabled) return false;

		// An agent account acts only inside an agent run, never through its own key.
		if (apiKeyRecord.user.role.slug === GLOBAL_AGENT_ROLE_SLUG) return false;

		if (!token.startsWith(PREFIX_LEGACY_API_KEY)) {
			try {
				this.jwtService.verify(API_KEY_PURPOSES[audience], token, { issuer });
			} catch (e) {
				if (e instanceof TokenExpiredError) return false;
				throw e;
			}
		}

		this.touchLastUsedAt(apiKeyRecord.id, apiKeyRecord.lastUsedAt);

		return {
			scopes: apiKeyRecord.user.role.scopes.map((s) => s.slug),
			subject: apiKeyRecord.user,
			apiKeyScopes: apiKeyRecord.scopes ?? [],
			apiKeyId: apiKeyRecord.id,
		};
	}

	private touchLastUsedAt(apiKeyId: string, previous: Date | null) {
		const previousMs = previous?.getTime() ?? 0;
		if (Date.now() - previousMs < LAST_USED_AT_THROTTLE_MS) return;

		// Best-effort: never block auth if the write fails, but log so we don't hide bugs.
		void this.apiKeyRepository
			.update({ id: apiKeyId }, { lastUsedAt: new Date() })
			.catch((error) => {
				this.logger.warn('Failed to update lastUsedAt on API key', { apiKeyId, error });
			});
	}

	async authenticate(req: AuthenticatedRequest): Promise<AuthStrategyResult> {
		// Abstain when API-key auth is disabled so other strategies (e.g. session
		// cookie) can still authenticate the request.
		if (!isApiKeyAuthEnabled()) return { outcome: 'abstained' };

		const providedApiKey = req.headers[API_KEY_HEADER];

		if (typeof providedApiKey !== 'string' || !providedApiKey) return { outcome: 'abstained' };

		const tokenGrant = await this.buildTokenGrant(providedApiKey);

		if (tokenGrant === false) {
			return { outcome: 'rejected' };
		}
		if (tokenGrant === null) {
			return { outcome: 'abstained' };
		}

		req.user = tokenGrant.subject;
		req.tokenGrant = tokenGrant;

		return { outcome: 'authenticated' };
	}
}
