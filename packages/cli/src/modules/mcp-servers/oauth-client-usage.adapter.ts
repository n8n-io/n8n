import { ModuleRegistry } from '@n8n/backend-common';
import { JwtService } from '@n8n/backend-services';
import { OAuthClientUsagePort, type OAuthClientUse } from '@n8n/backend-module-mcp-servers';
import { Service } from '@n8n/di';

import { OAuthClientUsageService } from '@/modules/oauth-server/oauth-client-usage.service';

/** Sets "Last used" of a client's grant when the client calls a custom MCP server. */
@Service()
export class OAuthClientUsageAdapter extends OAuthClientUsagePort {
	constructor(
		private readonly moduleRegistry: ModuleRegistry,
		private readonly usage: OAuthClientUsageService,
		private readonly jwtService: JwtService,
	) {
		super();
	}

	recordUse({ userId, clientId, accessToken }: OAuthClientUse): void {
		// Without the OAuth server module, no grant exists and its tables have no entities.
		if (!this.moduleRegistry.isActive('oauth-server')) return;

		// The admission verified the token, so its `jti` is safe to read here.
		let tokenId: unknown;
		try {
			tokenId = this.jwtService.decodeUnverified<{ jti?: unknown } | null>(accessToken)?.jti;
		} catch {
			return;
		}
		if (typeof tokenId !== 'string') return;

		this.usage.recordUse({ userId, clientId, tokenId, accessToken });
	}
}
