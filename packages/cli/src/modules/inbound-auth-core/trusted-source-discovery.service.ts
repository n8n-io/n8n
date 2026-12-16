import { Logger } from '@n8n/backend-common';
import { OAuthDiscoveryClient, EventService } from '@n8n/backend-services';
import { Time } from '@n8n/constants';
import { Service } from '@n8n/di';
import {
	LocalAuthorizationServer,
	resolveOAuth2Endpoints,
	TrustedSourceMetadataSchema,
	type AuthorizationServerMetadata,
	type DiscoveryDocument,
	type TrustedSource,
} from '@n8n/inbound-auth';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { OperationalError } from '@n8n/errors';

import type { TrustedSourceUnhealthyReason } from '@/events/maps/relay.event-map';

import { TrustedSourceDbStore, type DiscoveryResult } from './trusted-source.store';

/** Due sources taken per run; more than one run can finish this many in 40 s at concurrency 5. */
export const DUE_BATCH = 200;
/** Sources refreshed at once in one run. */
export const CONCURRENCY = 5;
/** A run stops taking new sources after this; the task fires every minute anyway. */
export const RUN_DEADLINE_MS = 40 * Time.seconds.toMilliseconds;

/** A discovery result, and why the source is not healthy when it is not. */
type CheckedResult = DiscoveryResult & { unhealthyReason?: TrustedSourceUnhealthyReason };

/**
 * The discovery client words every failed request as `Request to "<url>" failed: ...`. Any other
 * failure is a document that is missing or that does not name what the source needs.
 */
const unhealthyReasonOf = (message: string): TrustedSourceUnhealthyReason =>
	/^Request to ".*" failed/.test(message) ? 'request_failed' : 'invalid_metadata';

/**
 * Fetches the OAuth2 metadata and JWKS of every trusted source and stores the result as the
 * source's `metadata`. The store's lease keeps two instances from refreshing the same source.
 */
@Service()
export class TrustedSourceDiscoveryService {
	constructor(
		private readonly logger: Logger,
		private readonly store: TrustedSourceDbStore,
		private readonly client: OAuthDiscoveryClient,
		private readonly localServer: LocalAuthorizationServer,
		private readonly eventService: EventService,
	) {}

	async refresh(sourceId: string): Promise<void> {
		const source = await this.store.getById(sourceId);
		if (source) await this.refreshSource(source);
	}

	async refreshDue(signal: AbortSignal): Promise<void> {
		const deadline = Date.now() + RUN_DEADLINE_MS;
		const queue = await this.store.listDue(DUE_BATCH);

		const worker = async () => {
			while (!signal.aborted && Date.now() < deadline) {
				const source = queue.shift();
				if (source === undefined) return;
				await this.refreshSource(source);
			}
		};
		await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
	}

	/**
	 * Never throws: one source's failure must not end the run for the others. Reports a change of
	 * the status to healthy or to error, for an admin source that discovery checks.
	 */
	private async refreshSource(source: TrustedSource): Promise<void> {
		let report:
			| { healthy: true }
			| { healthy: false; reason: TrustedSourceUnhealthyReason }
			| null = null;
		try {
			const token = await this.store.claimDiscovery(source);
			if (token === null) return;
			// `source` was listed up to a minute ago and another run may have written since. Nothing
			// else writes the status while the lease is held, so the database holds the status to
			// compare; the cache does not, an in-flight read can re-populate it with the old row.
			const before = (await this.store.getStatus(source.id)) ?? source.status;
			const { unhealthyReason, ...result } = await this.discover(source);
			const recorded = await this.store.recordDiscovery(source, token, result);

			const reportable =
				recorded &&
				result.status !== before &&
				source.managedBy === 'admin' &&
				// A source of the SAML type has nothing to discover, so its status says nothing.
				source.config.authentication.type === 'oauth2';
			if (reportable && result.status === 'healthy') report = { healthy: true };
			if (reportable && result.status === 'error') {
				report = { healthy: false, reason: unhealthyReason ?? 'invalid_metadata' };
			}
		} catch (error) {
			this.logger.error('Could not write the discovery result of a trusted source', {
				id: source.id,
				error,
			});
		}

		if (report?.healthy) {
			this.eventService.emit('trusted-source-healthy', { sourceId: source.id });
		} else if (report) {
			this.eventService.emit('trusted-source-unhealthy', {
				sourceId: source.id,
				reason: report.reason,
			});
		}
	}

	/** A failed discovery becomes the source's `error` status; the previous metadata stays. */
	private async discover(source: TrustedSource): Promise<CheckedResult> {
		try {
			const documents = await this.collect(source);
			const metadata = TrustedSourceMetadataSchema.parse({ version: 1, documents });
			return { metadata, status: 'healthy', lastError: null };
		} catch (error) {
			const lastError = ensureError(error).message;
			this.logger.warn('Trusted source discovery failed', { id: source.id, reason: lastError });
			return { status: 'error', lastError, unhealthyReason: unhealthyReasonOf(lastError) };
		}
	}

	/** All or nothing: a source is healthy only when every document it needs was fetched. */
	private async collect(source: TrustedSource): Promise<DiscoveryDocument[]> {
		const { issuer, config } = source;
		const { authentication } = config;
		const fetchedAt = new Date().toISOString();

		// A source of the SAML type has nothing to discover: the SAML login holds the provider metadata.
		if (authentication.type !== 'oauth2') return [];

		if (authentication.keys.kind === 'local-keystore') {
			const document = await this.localServer.getMetadata();
			// The same checks as the remote path: the document must name this issuer and a JWKS.
			if (document.issuer !== issuer) {
				throw new OperationalError(
					`Local server metadata names issuer "${document.issuer}", expected "${issuer}"`,
				);
			}
			if (!document.jwks_uri) throw new OperationalError(`Issuer "${issuer}" has no jwks_uri`);
			const { keys } = await this.localServer.getJwks();
			return [
				{ kind: 'oauth2-authorization-server', fetchedAt, document },
				{ kind: 'jwks', fetchedAt, url: document.jwks_uri, keys },
			];
		}

		const documents: DiscoveryDocument[] = [];
		const { discovery } = authentication;

		// Only the SSO save writes the `sso-login` block: the trusted-sources API refuses it. Thus
		// only this endpoint, and the JWKS URL that its document names, get the network rules of
		// the SSO login. These rules allow http and internal hosts, as the SSO settings page does.
		const ssoEndpoint = config['sso-login']?.oidc?.discoveryEndpoint;
		let ssoDocument: AuthorizationServerMetadata | undefined;
		if (ssoEndpoint !== undefined) {
			const url = oidcDiscoveryUrl(ssoEndpoint);
			const fetched = await this.client.fetchOpenIdConfiguration(issuer, {
				url,
				network: 'sso-login',
			});
			if (!fetched) {
				throw new OperationalError(`Discovery endpoint "${url}" offers no document`);
			}
			ssoDocument = fetched.document;
			documents.push({ kind: 'openid-configuration', fetchedAt, document: ssoDocument });
		}

		if (discovery.mode === 'manual') {
			// The SSO save writes an https discovery endpoint here too. That URL is fetched only once.
			if (discovery.metadataUrl && !isSameUrl(discovery.metadataUrl, ssoEndpoint)) {
				const fetched = await this.client.fetchOAuth2ServerMetadata({
					issuer,
					url: discovery.metadataUrl,
				});
				if (!fetched) {
					throw new OperationalError(`Metadata URL "${discovery.metadataUrl}" offers no document`);
				}
				documents.push({
					kind: 'oauth2-authorization-server',
					fetchedAt,
					document: fetched.document,
				});
			}
		} else if (ssoDocument === undefined) {
			// Discovery from the issuer. The SSO document replaces it, because the strict rules refuse
			// the issuer of an internal http provider.
			const [oidc, oauth2] = await Promise.all([
				this.client.fetchOpenIdConfiguration(issuer),
				this.client.fetchOAuth2ServerMetadata({ issuer }),
			]);
			if (oidc)
				documents.push({ kind: 'openid-configuration', fetchedAt, document: oidc.document });
			if (oauth2) {
				documents.push({
					kind: 'oauth2-authorization-server',
					fetchedAt,
					document: oauth2.document,
				});
			}
			if (documents.length === 0) {
				throw new OperationalError(`Issuer "${issuer}" offers no OAuth2 metadata document`);
			}
		}

		// The SSO login verifies with the keys of this source. Thus with the SSO login, the keys come
		// only from the JWKS that the SSO document names, and a URL from the API cannot replace them.
		// Other sources use the URL that `resolveOAuth2Endpoints` gives, with the strict rules.
		const jwksUri = ssoDocument
			? ssoDocument.jwks_uri
			: resolveOAuth2Endpoints(config, documents).jwksUri;
		if (!jwksUri) throw new OperationalError(`Issuer "${issuer}" has no jwks_uri`);
		const { keys } = ssoDocument
			? await this.client.fetchJwks(jwksUri, { network: 'sso-login' })
			: await this.client.fetchJwks(jwksUri);
		documents.push({ kind: 'jwks', fetchedAt, url: jwksUri, keys });
		return documents;
	}
}

/**
 * The URL of the OIDC discovery document for an SSO discovery endpoint, as openid-client reads it:
 * an endpoint without a well-known path is an issuer, so the OIDC well-known path is added to it.
 */
function oidcDiscoveryUrl(endpoint: string): string {
	const url = new URL(endpoint);
	if (url.href.includes('/.well-known/')) return endpoint;
	url.pathname = url.pathname.endsWith('/')
		? `${url.pathname}.well-known/openid-configuration`
		: `${url.pathname}/.well-known/openid-configuration`;
	return url.href;
}

/**
 * Whether two URLs are the same after normalization. The SSO save writes the metadata URL in
 * normalized form, and the discovery endpoint as the admin entered it.
 */
function isSameUrl(url: string, other: string | undefined): boolean {
	const parsed = URL.parse(url);
	return parsed !== null && other !== undefined && parsed.href === URL.parse(other)?.href;
}
