import { Logger } from '@n8n/backend-common';
import { UrlService } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import {
	LocalAuthorizationServer,
	migrateToLatest,
	SSO_TRUSTED_SOURCE_ID,
	trustedSourceConfigSchemaFor,
	TrustedSourceProvider,
	type TrustedSource,
	type TrustedSourceConfigInput,
	type TrustedSourceMetadata,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';

import { getCurrentAuthenticationMethod, isSamlOrOidcLoginEnabled } from '@/sso.ee/sso-helpers';

/**
 * Brokered login: the visitor signs in through the existing SAML or OIDC login and n8n mints the
 * trigger token itself. So the source verifies n8n's own tokens exactly like the system source,
 * and only tokens that carry `src: 'sso'` route here (see `Oauth2BearerDriver.selectSource`).
 * The subject is the n8n user id, because the SSO login already linked or provisioned the user.
 */
const SSO_TRUSTED_SOURCE_CONFIG = {
	version: 2,
	authentication: {
		type: 'oauth2',
		discovery: { mode: 'auto' },
		keys: { kind: 'local-keystore' },
		verification: { mode: 'jwt' },
		client: { kind: 'virtual' },
	},
	surfaces: { trigger: {} },
	identity: {
		subject: 'n8n-user-id',
		claimMapping: { subject: 'sub', clientId: 'client_id', scopes: 'scope' },
		linkByEmail: 'off',
		provision: { person: 'off' },
		roleMapping: { mode: 'off', instanceRoleRules: [], projectRoleRules: [] },
	},
} satisfies TrustedSourceConfigInput;

// The local server's keys rotate rarely and the system source refreshes them hourly anyway.
const METADATA_TTL = 5 * Time.minutes.toMilliseconds;

type Discovered = { ok: true; value: TrustedSourceMetadata } | { ok: false; error: string };

/**
 * Derives the built-in `sso` source from the active SAML or OIDC login. Nothing is stored: the
 * source exists while SSO login is licensed and on, which every main and webhook process reads
 * from the same settings the SSO modules reload on their pub-sub commands.
 */
@Service()
export class SsoTrustedSourceProvider extends TrustedSourceProvider {
	readonly sourceId = SSO_TRUSTED_SOURCE_ID;

	private readonly config = migrateToLatest(
		trustedSourceConfigSchemaFor('sso').parse(SSO_TRUSTED_SOURCE_CONFIG),
		{ managedBy: 'sso' },
	);

	private readonly createdAt = new Date().toISOString();

	private cachedMetadata?: { issuer: string; expiresAt: number; value: TrustedSourceMetadata };

	private readonly logger: Logger;

	constructor(
		private readonly localServer: LocalAuthorizationServer,
		private readonly urlService: UrlService,
		logger: Logger,
	) {
		super();
		this.logger = logger.scoped('inbound-auth');
	}

	async derive(): Promise<TrustedSource | undefined> {
		if (!isSamlOrOidcLoginEnabled()) return undefined;

		const protocol = getCurrentAuthenticationMethod();
		const issuer = this.urlService.getInstanceBaseUrl();
		const discovered = await this.discover(issuer);
		const now = new Date().toISOString();

		return {
			id: this.sourceId,
			name: `SSO (${protocol.toUpperCase()})`,
			type: 'oauth2',
			issuer,
			managedBy: 'sso',
			status: discovered.ok ? 'healthy' : 'error',
			lastError: discovered.ok ? null : discovered.error,
			lastCheckedAt: now,
			firstAuthenticatedAt: null,
			createdAt: this.createdAt,
			updatedAt: this.createdAt,
			config: this.config,
			metadata: discovered.ok ? discovered.value : null,
		};
	}

	/** The same documents discovery stores for the system source, read in process and cached briefly. */
	private async discover(issuer: string): Promise<Discovered> {
		const cached = this.cachedMetadata;
		if (cached && cached.issuer === issuer && cached.expiresAt > Date.now()) {
			return { ok: true, value: cached.value };
		}
		try {
			const document = await this.localServer.getMetadata();
			if (document.issuer !== issuer) {
				throw new Error(
					`Local server metadata names issuer "${document.issuer}", expected "${issuer}"`,
				);
			}
			if (!document.jwks_uri) throw new Error(`Issuer "${issuer}" has no jwks_uri`);
			const { keys } = await this.localServer.getJwks();
			const fetchedAt = new Date().toISOString();
			const value: TrustedSourceMetadata = {
				version: 1,
				documents: [
					{ kind: 'oauth2-authorization-server', fetchedAt, document },
					{ kind: 'jwks', fetchedAt, url: document.jwks_uri, keys },
				],
			};
			this.cachedMetadata = { issuer, expiresAt: Date.now() + METADATA_TTL, value };
			return { ok: true, value };
		} catch (error) {
			const message = ensureError(error).message;
			this.logger.warn('Could not read the local authorization server for the SSO source', {
				error: message,
			});
			return { ok: false, error: message };
		}
	}
}
