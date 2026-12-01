import { CacheService, JwtService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { AuthError, BadRequestError, ForbiddenError, ResponseError } from '@n8n/errors';
import type { Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { Cipher } from 'n8n-core';
import { createHash, randomBytes } from 'node:crypto';
import type { Configuration } from 'openid-client';
import { z } from 'zod';

import { appCookieName, hostCookieOptions, readCookie } from './app-cookies';
import { messagePage } from './app-sign-in-page';
import { checkVisitorEmail, externalVisitorId, type AppVisitor } from './app-visitor';
import type { App, AppAccessPolicy } from '../app.entity';
import { AppRepository } from '../app.repository';
import type { AppIdentityProvider } from '../identity-providers/app-identity-provider.entity';
import { discoverOidc } from '../identity-providers/oidc-discovery';
import { AppHostService, type AppHostKind } from '../serving/app-host.service';

/** An app that signs visitors in with an OIDC identity provider. */
export type OidcApp = App & { identityProvider: AppIdentityProvider; auth: AppAccessPolicy };

const nullableText = z.string().nullable();

/** Identifies the app, the host, and the provider config that a flow or a session belongs to. */
const appBinding = {
	appId: z.string(),
	namespace: z.string(),
	source: z.string(),
	host: z.enum(['published', 'preview']),
};

/** Stored on the server under the OAuth `state`, which the provider sends back unchanged. */
const flowSchema = z.object({
	...appBinding,
	/** `redirect` returns to the app host. `popup` stores the result for the page that polls it. */
	display: z.enum(['redirect', 'popup']),
	nonce: z.string(),
	verifier: z.string(),
	returnPath: z.string(),
	browserSecretHash: z.string(),
});
type Flow = z.infer<typeof flowSchema>;
type Display = Flow['display'];

const visitorSchema = z.object({
	id: z.string(),
	email: nullableText,
	name: nullableText,
	firstName: nullableText,
	lastName: nullableText,
});

/** The result of a sign-in, waiting for the app host to pick it up. Usable once. */
const resultSchema = z.object({
	...appBinding,
	visitor: visitorSchema.optional(),
	error: z.string().optional(),
	returnPath: z.string(),
	stateHash: z.string(),
	browserSecretHash: z.string(),
});
type Result = z.infer<typeof resultSchema>;

const sessionSchema = visitorSchema.extend(appBinding);
type SessionClaims = z.infer<typeof sessionSchema>;

export type AppSession = { session: string; maxAge: number; returnPath: string };

/** Asks the provider to show its account picker, so the visitor can choose another account. */
export type SignInPrompt = 'select_account';

const FLOW_TTL_MS = 5 * 60 * 1000;
const RESULT_TTL_MS = 5 * 60 * 1000;
const SESSION_TTL_SECONDS = 60 * 60;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const FLOW_PREFIX = 'apps:oidc-flow:';
const RESULT_PREFIX = 'apps:oidc-result:';

export const restartSignInMessage =
	'App sign-in expired or is invalid. Open the app again to restart sign-in.';
const signInFailedMessage = 'App sign-in failed. Open the app again to retry.';

export function isOidcApp(app: App): app is OidcApp {
	return app.identityProvider?.type === 'oidc' && !!app.auth;
}

/** Whether visitors on this host sign in with the app's provider instead of n8n. */
export function usesProvider(app: App, host: AppHostKind): app is OidcApp {
	return isOidcApp(app) && (host === 'published' || !app.auth.previewWithN8n);
}

export function providerName(app: OidcApp): string {
	return app.identityProvider.name;
}

/**
 * Signs visitors in to an app with the app's OpenID Connect identity provider. The visitor is not an
 * n8n user: the app session is a JWT that n8n signs, bound to the app, the host, and the provider.
 *
 * All apps share one redirect URL on the n8n host. The flow is stored under the OAuth `state`,
 * so the callback finds the app. The app host then picks up the result: a redirect carries a
 * one-time code, and a pop-up leaves the result for the page that polls. In both cases a browser
 * secret makes sure that the browser that started the sign-in also finishes it.
 */
@Service()
export class AppOidcLoginService {
	private readonly configs = new LRUCache<string, Configuration>({
		max: 100,
		ttl: DISCOVERY_TTL_MS,
	});

	constructor(
		private readonly apps: AppRepository,
		private readonly hosts: AppHostService,
		private readonly jwt: JwtService,
		private readonly cipher: Cipher,
		private readonly cache: CacheService,
	) {}

	/** Runs on the app host. Returns the provider URL and the handle that the page polls with. */
	async start(
		app: OidcApp,
		host: AppHostKind,
		display: Display,
		returnPath: string,
		res: Response,
		prompt?: SignInPrompt,
	): Promise<{ authorizeUrl: string; flow: string }> {
		const client = await import('openid-client');
		const config = await this.configuration(app);
		const state = client.randomState();
		const browserSecret = randomBytes(32).toString('hex');
		const flow: Flow = {
			...this.binding(app, host),
			display,
			nonce: client.randomNonce(),
			verifier: client.randomPKCECodeVerifier(),
			returnPath,
			browserSecretHash: hash(browserSecret),
		};
		await this.cache.set(FLOW_PREFIX + hash(state), JSON.stringify(flow), FLOW_TTL_MS);
		res.cookie(this.flowCookieName(hash(state)), browserSecret, {
			...hostCookieOptions(this.hosts.baseUrl, host),
			maxAge: FLOW_TTL_MS,
		});
		const authorizeUrl = client.buildAuthorizationUrl(config, {
			redirect_uri: this.hosts.oidcCallbackUrl(),
			scope: 'openid email profile',
			state,
			nonce: flow.nonce,
			code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
			code_challenge_method: 'S256',
			...(prompt ? { prompt } : {}),
		});
		return { authorizeUrl: authorizeUrl.toString(), flow: hash(state) };
	}

	/** Runs on the n8n host, where the provider sends every app's callback. */
	async handleProviderCallback(req: Request, res: Response): Promise<void> {
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		const state = typeof req.query.state === 'string' ? req.query.state : '';
		const flow = state
			? parse(flowSchema, await this.cache.take(FLOW_PREFIX + hash(state)))
			: undefined;
		const app = flow ? await this.apps.findById(flow.appId) : null;
		if (!flow || !app || !this.isCurrent(app, flow)) throw new AuthError(restartSignInMessage);

		const result: Result = {
			...this.binding(app, flow.host),
			returnPath: flow.returnPath,
			stateHash: hash(state),
			browserSecretHash: flow.browserSecretHash,
		};
		let failure: ResponseError | undefined;
		try {
			result.visitor = await this.signIn(app, flow, state, req);
		} catch (error) {
			// Only a response error has a message for the visitor.
			failure = error instanceof ResponseError ? error : new BadRequestError(signInFailedMessage);
		}

		if (failure && flow.display === 'redirect') {
			// `signIn` refuses an email with a `ForbiddenError`. Another account can open the app.
			const refused = failure instanceof ForbiddenError;
			res
				.status(failure.httpStatusCode)
				.type('html')
				.send(
					messagePage(refused ? "Can't open this app" : 'Sign-in failed', failure.message, {
						action: {
							label: refused ? 'Sign in with another account' : 'Try again',
							href: this.retryUrl(app, flow, refused),
						},
					}),
				);
			return;
		}

		result.error = failure?.message;
		await this.cache.set(RESULT_PREFIX + hash(state), JSON.stringify(result), RESULT_TTL_MS);

		if (flow.display === 'popup') {
			// The page that polls shows the result, so the pop-up closes itself.
			const nonce: unknown = res.locals.cspNonce;
			res.type('html').send(
				messagePage(failure ? 'Sign-in failed' : 'Signed in', 'You can close this window.', {
					closeWindow: true,
					cspNonce: typeof nonce === 'string' ? nonce : undefined,
				}),
			);
			return;
		}
		const sessionUrl = new URL(
			`/_n8n/auth/${app.id}/session`,
			this.hosts.callbackUrl(app, flow.host),
		);
		sessionUrl.searchParams.set('flow', hash(state));
		res.redirect(sessionUrl.toString());
	}

	/**
	 * Runs on the app host. Returns the session once the sign-in finished, or `undefined` while it
	 * still runs. Throws when the sign-in failed or belongs to another browser.
	 */
	async pickUp(
		app: OidcApp,
		host: AppHostKind,
		req: Request,
		res: Response,
	): Promise<AppSession | undefined> {
		const flow = typeof req.query.flow === 'string' ? req.query.flow : '';
		if (!/^[0-9a-f]{64}$/.test(flow)) throw new AuthError(restartSignInMessage);
		const result = parse(resultSchema, await this.cache.take(RESULT_PREFIX + flow));
		if (!result) return undefined;

		const cookieName = this.flowCookieName(result.stateHash);
		const browserSecret = readCookie(req, cookieName);
		res.clearCookie(cookieName, hostCookieOptions(this.hosts.baseUrl, host));
		if (!this.isCurrent(app, result) || result.host !== host)
			throw new AuthError(restartSignInMessage);
		if (!browserSecret || hash(browserSecret) !== result.browserSecretHash) {
			throw new AuthError('Restart app sign-in in this browser.');
		}
		if (result.error || !result.visitor) throw new AuthError(result.error ?? restartSignInMessage);

		const session: SessionClaims = { ...result.visitor, ...this.binding(app, host) };
		return {
			session: this.jwt.sign('appVisitor', session, { expiresIn: SESSION_TTL_SECONDS }),
			maxAge: SESSION_TTL_SECONDS * 1000,
			returnPath: result.returnPath,
		};
	}

	/** Returns the visitor of a session, or `undefined` when the session is not valid here. */
	verifySession(app: OidcApp, host: AppHostKind, token: string): AppVisitor | undefined {
		let claims: SessionClaims | undefined;
		try {
			claims = parse(sessionSchema, this.jwt.verify('appVisitor', token));
		} catch {
			return undefined;
		}
		// A change of the provider config ends the sessions it issued.
		if (!claims || claims.host !== host || !this.matches(app, claims)) return undefined;
		const { id, email, name, firstName, lastName } = claims;
		return { kind: 'external', id, email, name, firstName, lastName };
	}

	private async signIn(app: OidcApp, flow: Flow, state: string, req: Request) {
		if (typeof req.query.error === 'string') {
			throw new AuthError('App sign-in was canceled or failed. Open the app again to retry.');
		}
		const client = await import('openid-client');
		const currentUrl = new URL(this.hosts.oidcCallbackUrl());
		currentUrl.search = new URL(req.originalUrl, currentUrl).search;
		let claims;
		try {
			const tokens = await client.authorizationCodeGrant(
				await this.configuration(app),
				currentUrl,
				{
					pkceCodeVerifier: flow.verifier,
					expectedState: state,
					expectedNonce: flow.nonce,
					idTokenExpected: true,
				},
			);
			claims = tokens.claims();
		} catch {
			throw new BadRequestError(signInFailedMessage);
		}
		if (!claims) throw new BadRequestError(signInFailedMessage);

		const email =
			typeof claims.email === 'string' && claims.email ? claims.email.toLowerCase() : null;
		const refusal = checkVisitorEmail(email, claims.email_verified === true, {
			provider: providerName(app),
			allowedDomains: app.auth.allowedEmailDomains,
		});
		if (refusal) throw new ForbiddenError(refusal);
		const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
		return {
			id: externalVisitorId(app.identityProvider.config.issuer, claims.sub),
			email,
			name: text(claims.name),
			firstName: text(claims.given_name),
			lastName: text(claims.family_name),
		};
	}

	/** The app still uses this provider on this host, and a published host still has a version. */
	private isCurrent(app: App, value: SessionClaims | Flow | Result): app is OidcApp {
		return (
			usesProvider(app, value.host) &&
			(value.host === 'preview' || !!app.publishedVersionId) &&
			this.matches(app, value)
		);
	}

	/** Apps that share a provider share its metadata. A changed connection reads it again. */
	private async configuration(app: OidcApp): Promise<Configuration> {
		const { config } = app.identityProvider;
		const key = `${this.source(app)}:${config.clientSecretEncrypted ?? ''}`;
		const cached = this.configs.get(key);
		if (cached) return cached;
		const secret = config.clientSecretEncrypted
			? await this.cipher.decryptV2(config.clientSecretEncrypted)
			: undefined;
		let configuration: Configuration;
		try {
			configuration = await discoverOidc(config.issuer, config.clientId, secret);
		} catch {
			throw new BadRequestError(
				'The sign-in provider of this app is not reachable. Contact the app owner.',
			);
		}
		this.configs.set(key, configuration);
		return configuration;
	}

	/** Starts a new sign-in on the app host. The visitor already saw the sign-in page. */
	private retryUrl(app: OidcApp, flow: Flow, selectAccount: boolean): string {
		const url = new URL(`/_n8n/auth/${app.id}/login/start`, this.hosts.callbackUrl(app, flow.host));
		url.searchParams.set('returnTo', flow.returnPath);
		if (selectAccount) url.searchParams.set('prompt', 'select_account');
		return url.toString();
	}

	private binding(app: OidcApp, host: AppHostKind) {
		return { appId: app.id, namespace: app.namespace, source: this.source(app), host };
	}

	private matches(app: OidcApp, value: { appId: string; namespace: string; source: string }) {
		return (
			value.appId === app.id &&
			value.namespace === app.namespace &&
			value.source === this.source(app)
		);
	}

	/** Identifies the provider and its connection, so flows and sessions end when either changes. */
	private source(app: OidcApp): string {
		const { id, config } = app.identityProvider;
		return hash(`${id}|${config.issuer}|${config.clientId}`).slice(0, 16);
	}

	private flowCookieName(stateHash: string): string {
		return appCookieName(this.hosts.baseUrl, `oidc-${stateHash.slice(0, 16)}`);
	}
}

function hash(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

/** Reads a cached JSON string or a verified token payload. Anything else is `undefined`. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
	try {
		const result = schema.safeParse(typeof value === 'string' ? JSON.parse(value) : value);
		return result.success ? result.data : undefined;
	} catch {
		return undefined;
	}
}
