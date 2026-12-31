import type { ConsentRefusalDetails, ConsentUiHints } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import type { User, OperationContext } from '@n8n/db';
import { Service } from '@n8n/di';

import { OAuthClientRepository } from './database/repositories/oauth-client.repository';
import {
	type GrantKey,
	UserConsentRepository,
} from './database/repositories/oauth-user-consent.repository';
import { OAuthAuthorizationCodeService } from './oauth-authorization-code.service';
import { OAuthSessionService, type OAuthSessionPayload } from './oauth-session.service';
import { OAuthGrantService } from './oauth-grant.service';
import type { OAuthFlowOutcome } from './oauth-server.events';
import { OAuthHelpers } from './oauth.helpers';
import { ForbiddenError, UserError } from '@n8n/errors';
import { EventService, UrlService } from '@n8n/backend-services';
import { PUBLIC_API_RESOURCE_ID } from '@n8n/constants';
import {
	ProtectedResourceRegistry,
	type ProtectedResource,
	advertisedScopesOf,
} from '@n8n/backend-services/auth';

type ConsentDetailsResult =
	| {
			ok: true;
			autoApproved: true;
			redirectUrl: string;
			/** Presentational hints for the header icon while the redirect happens. */
			uiHints?: ConsentUiHints;
	  }
	| {
			ok: true;
			autoApproved: false;
			clientName: string;
			clientId: string;
			resourceName?: string;
			redirectUri?: string;
			/**
			 * Scopes the user can grant. The client's requested scopes act as a
			 * ceiling: when the client asked for specific scopes, only those are
			 * grantable. Empty = full user delegation (no picker).
			 */
			scopes: string[];
			/** Scopes this user granted to this client last time, to preselect in the picker. */
			previousScopes?: string[];
			/** Tool names each scope unlocks, shown per scope group in the picker. */
			scopeTools?: Record<string, string[]>;
			/** Presentational hints for the consent screen, sourced from the target resource. */
			uiHints?: ConsentUiHints;
			/** Whether the requesting client is a trusted first-party client. */
			isFirstParty: boolean;
	  }
	| { ok: false; reason: 'resource_unavailable' }
	| {
			ok: false;
			reason: 'forbidden';
			/** Set when the resource says why it refused, so the page can name the reason. */
			refusal?: ConsentRefusalDetails;
	  };

/** The public API has its own consent. One other consent covers all other resources. */
const isPublicApi = (resource: ProtectedResource | undefined) =>
	resource?.id === PUBLIC_API_RESOURCE_ID;

/**
 * Manages the consent flow for the shared OAuth server.
 * Handles user authorization decisions and generates authorization codes
 */
@Service()
export class OAuthConsentService {
	constructor(
		private readonly logger: Logger,
		private readonly oauthSessionService: OAuthSessionService,
		private readonly oauthClientRepository: OAuthClientRepository,
		private readonly userConsentRepository: UserConsentRepository,
		private readonly authorizationCodeService: OAuthAuthorizationCodeService,
		private readonly protectedResourceRegistry: ProtectedResourceRegistry,
		private readonly urlService: UrlService,
		private readonly grantService: OAuthGrantService,
		private readonly eventService: EventService,
	) {}

	/**
	 * Get consent details from session cookie
	 * Verifies JWT session token and returns client information
	 */
	async getConsentDetails(sessionToken: string, user: User): Promise<ConsentDetailsResult | null> {
		try {
			const sessionPayload = this.oauthSessionService.verifySession(sessionToken);

			const client = await this.oauthClientRepository.findById(sessionPayload.clientId, {});

			if (!client) {
				return null;
			}

			if (sessionPayload.resource) {
				const resource = await this.protectedResourceRegistry.getByResourceUrl(
					sessionPayload.resource,
				);

				if (!resource) {
					return { ok: false, reason: 'resource_unavailable' };
				}

				// Resolved once above and threaded through, so a first-time consent (the
				// common case here — a prior consent already short-circuits via
				// tryAutoApproveConsent at /oauth/authorize) doesn't pay for the resource
				// resolver's DB-backed lookup twice.
				const reuse = await this.tryReuseConsent(user, sessionPayload, resource);
				if (reuse) {
					return {
						ok: true,
						autoApproved: true,
						redirectUrl: reuse.redirectUrl,
						uiHints: resource.uiHints,
					};
				}

				if (!(await resource.authorize(user))) {
					this.recordConsentStep('refused', sessionPayload.resource, resource);
					return await this.forbidden(resource, user);
				}

				const scopes = this.grantableScopes(
					await this.supportedScopesFor(resource, user),
					sessionPayload.requestedScopes,
				);

				return {
					ok: true,
					autoApproved: false,
					clientName: client.name,
					clientId: client.id,
					resourceName: resource.displayName,
					redirectUri: sessionPayload.redirectUri,
					scopes,
					previousScopes: await this.previousScopes(
						{ userId: user.id, clientId: client.id, isPublicApi: isPublicApi(resource) },
						scopes,
					),
					scopeTools: await resource.getScopeTools?.(),
					uiHints: resource.uiHints,
					isFirstParty: client.isFirstParty,
				};
			}

			const defaultResource = this.protectedResourceRegistry.getDefaultResource();

			if (defaultResource && !(await defaultResource.authorize(user))) {
				this.recordConsentStep('refused', undefined, defaultResource);
				return { ok: false, reason: 'forbidden' };
			}

			const scopes = this.grantableScopes(
				await this.supportedScopesFor(defaultResource, user),
				sessionPayload.requestedScopes,
			);

			return {
				ok: true,
				autoApproved: false,
				clientName: client.name,
				clientId: client.id,
				redirectUri: sessionPayload.redirectUri,
				scopes,
				previousScopes: await this.previousScopes(
					{ userId: user.id, clientId: client.id, isPublicApi: isPublicApi(defaultResource) },
					scopes,
				),
				scopeTools: await defaultResource?.getScopeTools?.(),
				uiHints: defaultResource?.uiHints,
				isFirstParty: client.isFirstParty,
			};
		} catch (error) {
			this.logger.error('Error getting consent details', { error });
			return null;
		}
	}

	private async forbidden(
		resource: ProtectedResource,
		user: User,
	): Promise<Extract<ConsentDetailsResult, { reason: 'forbidden' }>> {
		// The details only explain the refusal. A failed lookup still answers `forbidden`.
		const refusal = await Promise.resolve(resource.describeRefusal?.(user)).catch(
			(error: unknown) => {
				this.logger.warn('Could not describe a refusal', { error });
				return undefined;
			},
		);
		if (!refusal) return { ok: false, reason: 'forbidden' };
		return {
			ok: false,
			reason: 'forbidden',
			refusal: { ...refusal, resourceName: resource.displayName, uiHints: resource.uiHints },
		};
	}

	/**
	 * The client's requested scopes are a ceiling: the user may narrow a grant
	 * but never widen it beyond what the client asked for.
	 */
	/**
	 * Scopes the resource supports, narrowed to what this user may grant. A
	 * resource without a per-user rule falls back to its full advertised set.
	 */
	private async supportedScopesFor(
		resource: ProtectedResource | undefined,
		user: User,
	): Promise<string[]> {
		if (!resource) return [];
		if (resource.getGrantableScopes) return await resource.getGrantableScopes(user);
		return await advertisedScopesOf(resource);
	}

	private grantableScopes(supportedScopes: string[], requestedScopes?: string[]): string[] {
		if (!requestedScopes || requestedScopes.length === 0) return supportedScopes;
		return supportedScopes.filter((scope) => requestedScopes.includes(scope));
	}

	/**
	 * Scopes this user granted to this client on a previous consent, limited to
	 * what is grantable now — used to preselect the picker so re-consent
	 * respects the user's earlier decision.
	 */
	private async previousScopes(
		grant: GrantKey,
		grantableScopes: string[],
	): Promise<string[] | undefined> {
		if (grantableScopes.length === 0) return undefined;

		const consent = await this.userConsentRepository.findGrant(grant, {});
		if (!consent?.scope) return undefined;

		const previous = consent.scope.filter((scope) => grantableScopes.includes(scope));
		return previous.length > 0 ? previous : undefined;
	}

	/**
	 * Handle consent approval/denial
	 * Uses JWT session token instead of database lookup
	 */
	async handleConsentDecision(
		sessionToken: string,
		user: User,
		approved: boolean,
		scopes?: string[],
	): Promise<{ redirectUrl: string }> {
		let sessionPayload: OAuthSessionPayload;
		try {
			sessionPayload = this.oauthSessionService.verifySession(sessionToken);
		} catch (error) {
			throw new UserError('Invalid or expired session');
		}

		const issuer = this.urlService.getInstanceBaseUrl();

		if (!approved) {
			const redirectUrl = OAuthHelpers.buildErrorRedirectUrl(
				sessionPayload.redirectUri,
				'access_denied',
				'User denied the authorization request',
				sessionPayload.state,
				issuer,
			);

			this.logger.info('Consent denied', {
				clientId: sessionPayload.clientId,
				userId: user.id,
			});
			this.recordConsentStep('denied', sessionPayload.resource);

			return { redirectUrl };
		}

		let resource: ProtectedResource | undefined;
		try {
			if (sessionPayload.resource) {
				resource = await this.protectedResourceRegistry.getByResourceUrl(sessionPayload.resource);

				if (!resource) {
					throw new UserError('Resource is not available for the requested authorization');
				}

				await this.assertAuthorized(resource, user, sessionPayload.clientId);
			} else {
				// A pre-RFC-8707 client gets the default resource's audience, so the grant
				// must clear that resource's gate too.
				resource = this.protectedResourceRegistry.getDefaultResource();

				if (resource) {
					await this.assertAuthorized(resource, user, sessionPayload.clientId);
				}
			}

			const grantedScopes = await this.resolveGrantedScopes(sessionPayload, scopes, user);

			const result = await this.issueGrant(user, sessionPayload, resource, grantedScopes);
			this.recordConsentStep('approved', sessionPayload.resource, resource);
			return result;
		} catch (error) {
			this.recordConsentStep(
				error instanceof ForbiddenError ? 'refused' : 'error',
				sessionPayload.resource,
				resource,
			);
			throw error;
		}
	}

	/** Telemetry only. A failing listener must not change the result of the consent. */
	private recordConsentStep(
		outcome: OAuthFlowOutcome,
		resourceUrl: string | undefined,
		resource?: ProtectedResource,
	): void {
		try {
			if (outcome === 'denied' && resourceUrl === undefined) {
				resource = this.protectedResourceRegistry.getDefaultResource();
			}
			this.eventService.emit('oauth-flow-step', {
				step: 'consent',
				outcome,
				...(resourceUrl !== undefined && { resourceUrl }),
				...(resource?.surface !== undefined && { surface: resource.surface }),
			});
		} catch (error) {
			this.logger.warn('Could not record an OAuth flow step', {
				error: ensureError(error).message,
			});
		}
	}

	private async assertAuthorized(
		resource: ProtectedResource,
		user: User,
		clientId: string,
	): Promise<void> {
		if (await resource.authorize(user)) return;

		this.logger.warn('User is not authorized for the requested resource', {
			clientId,
			userId: user.id,
			resourceUrl: resource.getResourceUrl(),
		});

		throw new ForbiddenError('User is not authorized for the requested resource');
	}

	private async issueGrant(
		user: User,
		sessionPayload: OAuthSessionPayload,
		resource: ProtectedResource | undefined,
		grantedScopes: string[],
		ctx: OperationContext = {},
	): Promise<{ redirectUrl: string }> {
		return await this.grantService.runForActiveUser(
			user.id,
			async (ctx) => {
				const issuer = this.urlService.getInstanceBaseUrl();

				await this.userConsentRepository.saveGrant(
					{
						userId: user.id,
						clientId: sessionPayload.clientId,
						isPublicApi: isPublicApi(resource),
					},
					grantedScopes,
					ctx,
				);

				const code = await this.authorizationCodeService.createAuthorizationCode(
					sessionPayload.clientId,
					user.id,
					sessionPayload.redirectUri,
					sessionPayload.codeChallenge,
					sessionPayload.state,
					sessionPayload.resource,
					grantedScopes,
					ctx,
				);

				const successRedirectUrl = OAuthHelpers.buildSuccessRedirectUrl(
					sessionPayload.redirectUri,
					code,
					sessionPayload.state,
					issuer,
				);

				this.logger.info('Consent approved', {
					clientId: sessionPayload.clientId,
					userId: user.id,
				});

				return { redirectUrl: successRedirectUrl };
			},
			ctx,
		);
	}

	/**
	 * Validates the user's scope selection against the target resource. Resources
	 * without grantable scopes (e.g. per-workflow MCP triggers) always grant `[]`
	 * — full delegation scoped to that resource. Otherwise the selection must be
	 * a non-empty subset of the grantable scopes: the resource's supported
	 * scopes, capped by the client's requested scopes.
	 */
	private async resolveGrantedScopes(
		sessionPayload: OAuthSessionPayload,
		scopes: string[] | undefined,
		user: User,
	): Promise<string[]> {
		const resource = sessionPayload.resource
			? await this.protectedResourceRegistry.getByResourceUrl(sessionPayload.resource)
			: this.protectedResourceRegistry.getDefaultResource();

		// Narrowed per user, not just for display: this is the check that stops a
		// hand-crafted approve request granting a scope the caller's role cannot use.
		const supportedScopes = await this.supportedScopesFor(resource, user);
		if (supportedScopes.length === 0) {
			return [];
		}

		if (!scopes || scopes.length === 0) {
			throw new UserError('At least one scope must be granted');
		}

		const grantable = this.grantableScopes(supportedScopes, sessionPayload.requestedScopes);
		const ungrantable = scopes.filter((scope) => !grantable.includes(scope));
		if (ungrantable.length > 0) {
			throw new UserError(`Scopes cannot be granted: ${ungrantable.join(', ')}`);
		}

		return scopes;
	}

	/**
	 * @param resolvedResource The caller's own resolution of `sessionPayload.resource`,
	 * when it already has one — skips resolving it again here.
	 */
	async tryReuseConsent(
		user: User,
		sessionPayload: OAuthSessionPayload,
		resolvedResource?: ProtectedResource,
	): Promise<{ redirectUrl: string } | null> {
		if (!sessionPayload.resource) return null;

		const resource =
			resolvedResource ??
			(await this.protectedResourceRegistry.getByResourceUrl(sessionPayload.resource));
		if (!resource?.isFirstParty) return null;

		if (resource.skipConsent && this.isOwnClient(resource, sessionPayload)) {
			if (!(await resource.authorize(user))) return null;
			const scopes = this.grantableScopes(
				await this.supportedScopesFor(resource, user),
				sessionPayload.requestedScopes,
			);
			return await this.issueGrant(user, sessionPayload, resource, scopes);
		}

		const grant: GrantKey = {
			userId: user.id,
			clientId: sessionPayload.clientId,
			isPublicApi: isPublicApi(resource),
		};
		const consent = await this.userConsentRepository.findGrant(grant, {});

		if (!consent) {
			return null;
		}

		const grantable = this.grantableScopes(
			await this.supportedScopesFor(resource, user),
			sessionPayload.requestedScopes,
		);

		const requestedScopes = sessionPayload.requestedScopes ?? [];
		if (requestedScopes.length > 0) {
			// The client named the scopes it needs. A consent that does not cover
			// them re-prompts, so the user can decide on the missing ones.
			if (!grantable.every((scope) => consent.scope.includes(scope))) return null;
		}

		// Reissue what the user already granted, narrowed to what is grantable
		// now. Never the full grantable set: a scope introduced after the consent
		// (an upgrade widening the supported set) must neither be granted without
		// consent nor invalidate the consent — requiring full coverage here would
		// re-prompt on every authorization, and approving the preselected scopes
		// would never converge, because the picker preselects only the previously
		// granted ones.
		const consented = grantable.filter((scope) => consent.scope.includes(scope));
		// Zero-scope resources (per-workflow MCP triggers) always grant `[]`, so
		// an empty intersection only blocks reuse when there were scopes to keep.
		if (grantable.length > 0 && consented.length === 0) return null;

		if (!(await resource.authorize(user))) {
			this.logger.debug('Consent reuse skipped: user no longer authorized for resource', {
				clientId: sessionPayload.clientId,
				userId: user.id,
				resourceUrl: sessionPayload.resource,
			});
			return null;
		}

		return await this.grantService.runForActiveUser(user.id, async (ctx) => {
			// Recheck after the user lock: consent can change while resource checks run.
			const currentConsent = await this.userConsentRepository.findGrant(grant, ctx);
			if (
				!currentConsent ||
				currentConsent.id !== consent.id ||
				currentConsent.grantedAt !== consent.grantedAt
			)
				return null;
			return await this.issueGrant(user, sessionPayload, resource, consented, ctx);
		});
	}

	private isOwnClient(resource: ProtectedResource, sessionPayload: OAuthSessionPayload): boolean {
		const resourceUrls = resource.getResourceUrls?.() ?? [resource.getResourceUrl()];
		return (
			sessionPayload.redirectUri === sessionPayload.clientId &&
			resourceUrls.includes(sessionPayload.clientId)
		);
	}
}
