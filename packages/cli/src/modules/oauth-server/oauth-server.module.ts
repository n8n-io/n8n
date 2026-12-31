import { Logger } from '@n8n/backend-common';
import type { ModuleInterface } from '@n8n/decorators';
import { BackendModule } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { InstanceSettings } from 'n8n-core';

/**
 * Shared OAuth 2.1 authorization server.
 *
 * Serves a single issuer (the instance origin) with shared
 * `/authorize`/`/token`/`/register`/`/revoke` endpoints and discovery
 * documents for the protected resources registered in the
 * `ProtectedResourceRegistry` (e.g. the instance MCP server).
 */
// Loaded on workers too: in queue mode an MCP trigger tool call executes on a
// worker, where resolving the caller's private credentials verifies the n8n
// OAuth token through `OAuthTokenVerifierProxy`. Without the module the verifier
// provider is unregistered and resolution fails with `verifier_not_registered`.
@BackendModule({ name: 'oauth-server', instanceTypes: ['main', 'webhook', 'worker'] })
export class OAuthServerModule implements ModuleInterface {
	async init() {
		const { instanceType } = Container.get(InstanceSettings);
		const { OAuthGrantRepository } = await import(
			'./database/repositories/oauth-grant.repository.js'
		);
		const { UserDeactivationHooks } = await import('@n8n/backend-services');
		const grants = Container.get(OAuthGrantRepository);
		Container.get(UserDeactivationHooks).register('oauth-server', async (userId, ctx) => {
			await grants.deleteUserGrants(userId, ctx);
		});

		if (instanceType === 'main') {
			await grants.deleteGrantsForDisabledUsers().catch((error: unknown) => {
				Container.get(Logger).error('Failed to clean up OAuth grants for disabled users', {
					error,
				});
			});
			// Webhook and worker processes do not serve these controllers.
			await import('./oauth.controller.js');
			await import('./oauth-consent.controller.js');
			await import('./oauth-clients.controller.js');
			await import('./connected-apps.controller.js');
		}

		// Main and webhook processes admit requests at the surfaces, so both count the usage
		// of service accounts. A worker admits none.
		if (instanceType === 'main' || instanceType === 'webhook') {
			// The module resolves the service on purpose, so the flusher is registered even if the relay changes.
			const { ServiceAccountUsageTelemetryService } = await import(
				'./service-account-usage-telemetry.service.js'
			);
			const { ServiceAccountUsageTelemetryEventRelay } = await import(
				'./service-account-usage-telemetry.event-relay.js'
			);
			Container.get(ServiceAccountUsageTelemetryService);
			Container.get(ServiceAccountUsageTelemetryEventRelay).init();
		}

		// Main and webhook processes mint access tokens (Form and Chat flows mint
		// on webhook processes), so they load the private signing key. Workers only
		// verify, and load the public keys on first use.
		if (instanceType === 'main' || instanceType === 'webhook') {
			const { OAuthSigningKeyService } = await import('./oauth-signing-key.service.js');
			await Container.get(OAuthSigningKeyService).initialize();
		}

		// The JWKS endpoint is served by main only.
		if (instanceType === 'main') {
			const { JwksRegistry } = await import('@n8n/backend-services/auth');
			const { OAuthSigningJwksProvider } = await import('./oauth-signing-jwks.provider.js');
			Container.get(JwksRegistry).register(Container.get(OAuthSigningJwksProvider));
		}

		// Register the token service as the OAuth token verifier provider, so
		// protected-resource modules verify bearer tokens through the core
		// `OAuthTokenVerifierProxy` instead of importing this module.
		const { OAuthTokenVerifierProxy } = await import('@n8n/backend-services/auth');
		const { OAuthTokenService } = await import('./oauth-token.service.js');
		Container.get(OAuthTokenVerifierProxy).registerProvider(Container.get(OAuthTokenService));

		const { registerProtectedResourceResolvers } = await import(
			'./protected-resource-resolvers/index.js'
		);
		registerProtectedResourceResolvers();

		const { OAuth2FlowProxy } = await import('@n8n/backend-services/auth');
		const { OAuth2FlowService } = await import('./oauth-flow.service.js');
		Container.get(OAuth2FlowProxy).registerProvider(Container.get(OAuth2FlowService));

		// Last: discovery reads this server's metadata in process as soon as it registers, and
		// that metadata lists the scopes of the resolvers registered above.
		const { LocalAuthorizationServerProxy } = await import(
			'@/modules/inbound-auth-core/local-authorization-server.proxy.js'
		);
		const { OAuthServerLocalAuthorizationServer } = await import(
			'./oauth-local-authorization-server.js'
		);
		await Container.get(LocalAuthorizationServerProxy).registerProvider(
			Container.get(OAuthServerLocalAuthorizationServer),
		);
	}

	async systemTasks() {
		const { ExpiredTokenCleanupTask } = await import('./expired-token-cleanup.task.js');
		return [ExpiredTokenCleanupTask];
	}

	async entities() {
		const { OAuthClient } = await import('./database/entities/oauth-client.entity.js');
		const { OAuthClientCredential } = await import(
			'./database/entities/oauth-client-credential.entity.js'
		);
		const { AuthorizationCode } = await import(
			'./database/entities/oauth-authorization-code.entity.js'
		);
		const { AccessToken } = await import('./database/entities/oauth-access-token.entity.js');
		const { RefreshToken } = await import('./database/entities/oauth-refresh-token.entity.js');
		const { UserConsent } = await import('./database/entities/oauth-user-consent.entity.js');

		return [
			OAuthClient,
			OAuthClientCredential,
			AuthorizationCode,
			AccessToken,
			RefreshToken,
			UserConsent,
		] as never;
	}
}
