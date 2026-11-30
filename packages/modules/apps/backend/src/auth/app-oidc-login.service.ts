import { CacheService, JwtService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { AuthError, BadRequestError, ForbiddenError } from '@n8n/errors';
import type { Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { Cipher } from 'n8n-core';
import { createHash, randomBytes } from 'node:crypto';
import type { Configuration } from 'openid-client';
import { z } from 'zod';

import { appCookieName, appCookieOptions, readCookie } from './app-cookies';
import type { AppVisitor } from './app-visitor';
import type { App, StoredAppOidcAuth } from '../app.entity';
import { AppRepository } from '../app.repository';
import { AppHostService } from '../serving/app-host.service';

export type OidcApp = App & { auth: StoredAppOidcAuth };

const nullableText = z.string().nullable();

/** Identifies the app and the provider config that a flow or a session belongs to. */
const appBinding = { appId: z.string(), namespace: z.string(), source: z.string() };

/** Stored on the server under the OAuth `state`, which the provider sends back unchanged. */
const flowSchema = z.object({
	...appBinding,
	nonce: z.string(),
	verifier: z.string(),
	returnPath: z.string(),
	browserSecretHash: z.string(),
});

const visitorSchema = z.object({
	id: z.string(),
	email: nullableText,
	name: nullableText,
	firstName: nullableText,
	lastName: nullableText,
});

/** Carries the signed-in visitor from the n8n host to the app host. Usable once. */
const handoffSchema = z.object({
	...appBinding,
	visitor: visitorSchema,
	returnPath: z.string(),
	stateHash: z.string(),
	browserSecretHash: z.string(),
});

const sessionSchema = visitorSchema.extend(appBinding);
type SessionClaims = z.infer<typeof sessionSchema>;

const FLOW_TTL_MS = 5 * 60 * 1000;
const HANDOFF_TTL_MS = 60 * 1000;
const SESSION_TTL_SECONDS = 60 * 60;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;
const FLOW_PREFIX = 'apps:oidc-flow:';
const HANDOFF_PREFIX = 'apps:oidc-handoff:';

const restartMessage = 'App sign-in expired or is invalid. Open the app again to restart sign-in.';

export function isOidcApp(app: App): app is OidcApp {
	return app.auth?.provider === 'oidc';
}

/**
 * Signs visitors in to an app with the app's own OpenID Connect provider. The visitor is not an
 * n8n user: the app session is a JWT that n8n signs, bound to the app and to its provider config.
 *
 * All apps share one redirect URL on the n8n host. The flow is stored under the OAuth `state`,
 * so the callback finds the app. A one-time code then moves the visitor to the app host, and a
 * browser secret makes sure that the browser that started the sign-in also finishes it.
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

	/** Runs on the app host. */
	async begin(app: OidcApp, returnPath: string, res: Response): Promise<void> {
		const client = await import('openid-client');
		const config = await this.configuration(app);
		const state = client.randomState();
		const nonce = client.randomNonce();
		const verifier = client.randomPKCECodeVerifier();
		const browserSecret = randomBytes(32).toString('hex');
		const flow: z.infer<typeof flowSchema> = {
			...this.binding(app),
			nonce,
			verifier,
			returnPath,
			browserSecretHash: hash(browserSecret),
		};
		await this.cache.set(FLOW_PREFIX + hash(state), JSON.stringify(flow), FLOW_TTL_MS);
		res.cookie(this.flowCookieName(hash(state)), browserSecret, {
			...appCookieOptions(this.hosts.baseUrl),
			maxAge: FLOW_TTL_MS,
		});
		const authorizeUrl = client.buildAuthorizationUrl(config, {
			redirect_uri: this.hosts.oidcCallbackUrl(),
			scope: 'openid email profile',
			state,
			nonce,
			code_challenge: await client.calculatePKCECodeChallenge(verifier),
			code_challenge_method: 'S256',
		});
		res.redirect(authorizeUrl.toString());
	}

	/** Runs on the n8n host. Checks the provider's answer and sends the visitor to the app host. */
	async handleProviderCallback(req: Request, res: Response): Promise<void> {
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		const state = typeof req.query.state === 'string' ? req.query.state : '';
		const flow = state
			? parse(flowSchema, await this.cache.take(FLOW_PREFIX + hash(state)))
			: undefined;
		const app = flow ? await this.apps.findById(flow.appId) : null;
		if (!flow || !app || !isOidcApp(app) || !app.publishedVersionId || !this.matches(app, flow)) {
			throw new AuthError(restartMessage);
		}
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
			throw new BadRequestError('App sign-in failed. Open the app again to retry.');
		}
		if (!claims) throw new BadRequestError('App sign-in failed. Open the app again to retry.');

		const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : null;
		this.assertAllowedEmail(app, email, claims.email_verified === true);
		const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
		const handoff: z.infer<typeof handoffSchema> = {
			...this.binding(app),
			visitor: {
				// Hashed to the length of an n8n user ID, so it fits where those IDs go.
				id: `oidc:${hash(`${app.auth.issuer}|${claims.sub}`).slice(0, 31)}`,
				email,
				name: text(claims.name),
				firstName: text(claims.given_name),
				lastName: text(claims.family_name),
			},
			returnPath: flow.returnPath,
			stateHash: hash(state),
			browserSecretHash: flow.browserSecretHash,
		};
		const code = randomBytes(32).toString('hex');
		await this.cache.set(HANDOFF_PREFIX + hash(code), JSON.stringify(handoff), HANDOFF_TTL_MS);

		const sessionUrl = new URL(`/_n8n/auth/${app.id}/session`, this.hosts.callbackUrl(app));
		sessionUrl.searchParams.set('code', code);
		res.redirect(sessionUrl.toString());
	}

	/** Runs on the app host. Returns the signed session and the path to return to. */
	async finishOnAppHost(
		app: OidcApp,
		req: Request,
		res: Response,
	): Promise<{ session: string; maxAge: number; returnPath: string }> {
		const code = typeof req.query.code === 'string' ? req.query.code : '';
		const handoff = code
			? parse(handoffSchema, await this.cache.take(HANDOFF_PREFIX + hash(code)))
			: undefined;
		if (!handoff || !this.matches(app, handoff)) throw new AuthError(restartMessage);

		const cookieName = this.flowCookieName(handoff.stateHash);
		const browserSecret = readCookie(req, cookieName);
		res.clearCookie(cookieName, appCookieOptions(this.hosts.baseUrl));
		if (!browserSecret || hash(browserSecret) !== handoff.browserSecretHash) {
			throw new AuthError('Restart app sign-in in this browser.');
		}

		const session: SessionClaims = { ...handoff.visitor, ...this.binding(app) };
		return {
			session: this.jwt.sign('appVisitor', session, { expiresIn: SESSION_TTL_SECONDS }),
			maxAge: SESSION_TTL_SECONDS * 1000,
			returnPath: handoff.returnPath,
		};
	}

	/** Returns the visitor of a session, or `undefined` when the session is not valid for the app. */
	verifySession(app: OidcApp, token: string): AppVisitor | undefined {
		let claims: SessionClaims | undefined;
		try {
			claims = parse(sessionSchema, this.jwt.verify('appVisitor', token));
		} catch {
			return undefined;
		}
		// A change of the provider config ends the sessions it issued.
		if (!claims || !this.matches(app, claims)) return undefined;
		const { id, email, name, firstName, lastName } = claims;
		return { kind: 'external', id, email, name, firstName, lastName };
	}

	private assertAllowedEmail(app: OidcApp, email: string | null, verified: boolean) {
		const domains = app.auth.allowedEmailDomains;
		if (domains.length === 0) return;
		const domain = email?.split('@')[1];
		if (!verified || !domain || !domains.includes(domain)) {
			throw new ForbiddenError("This account can't access this app. Use another account.");
		}
	}

	private async configuration(app: OidcApp): Promise<Configuration> {
		const { issuer, clientId, clientSecretEncrypted } = app.auth;
		const key = `${this.source(app)}:${clientSecretEncrypted ?? ''}`;
		const cached = this.configs.get(key);
		if (cached) return cached;
		const client = await import('openid-client');
		const secret = clientSecretEncrypted
			? await this.cipher.decryptV2(clientSecretEncrypted)
			: undefined;
		let config: Configuration;
		try {
			config = secret
				? await client.discovery(new URL(issuer), clientId, secret)
				: await client.discovery(new URL(issuer), clientId, undefined, client.None());
		} catch {
			throw new BadRequestError(
				'The sign-in provider of this app is not reachable. Contact the app owner.',
			);
		}
		this.configs.set(key, config);
		return config;
	}

	private binding(app: OidcApp) {
		return { appId: app.id, namespace: app.namespace, source: this.source(app) };
	}

	private matches(app: OidcApp, value: { appId: string; namespace: string; source: string }) {
		return (
			value.appId === app.id &&
			value.namespace === app.namespace &&
			value.source === this.source(app)
		);
	}

	/** Identifies the provider config, so flows and sessions end when it changes. */
	private source(app: OidcApp): string {
		return hash(`${app.auth.issuer}|${app.auth.clientId}`).slice(0, 16);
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
