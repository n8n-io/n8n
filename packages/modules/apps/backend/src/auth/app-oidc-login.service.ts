import { JwtService } from '@n8n/backend-services';
import { Service } from '@n8n/di';
import { AuthError, BadRequestError, ForbiddenError } from '@n8n/errors';
import type { Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { Cipher } from 'n8n-core';
import { createHash } from 'node:crypto';
import type { Configuration } from 'openid-client';

import { appCookieName, appCookieOptions, readCookie } from './app-cookies';
import type { AppVisitor } from './app-visitor';
import type { App, StoredAppOidcAuth } from '../app.entity';
import { AppHostService } from '../serving/app-host.service';

export type OidcApp = App & { auth: StoredAppOidcAuth };

type FlowState = {
	appId: string;
	namespace: string;
	source: string;
	state: string;
	nonce: string;
	verifier: string;
	returnPath: string;
};

type SessionClaims = Omit<AppVisitor, 'kind'> & {
	appId: string;
	namespace: string;
	source: string;
};

const FLOW_TTL_SECONDS = 5 * 60;
const SESSION_TTL_SECONDS = 60 * 60;
const DISCOVERY_TTL_MS = 60 * 60 * 1000;

export function isOidcApp(app: App): app is OidcApp {
	return app.auth?.provider === 'oidc';
}

/**
 * Signs visitors in to an app with the app's own OpenID Connect provider. The visitor is not an
 * n8n user: the app session is a JWT that n8n signs, bound to the app and to its provider config.
 */
@Service()
export class AppOidcLoginService {
	private readonly configs = new LRUCache<string, Configuration>({
		max: 100,
		ttl: DISCOVERY_TTL_MS,
	});

	constructor(
		private readonly hosts: AppHostService,
		private readonly jwt: JwtService,
		private readonly cipher: Cipher,
	) {}

	async begin(app: OidcApp, returnPath: string, res: Response): Promise<void> {
		const client = await import('openid-client');
		const config = await this.configuration(app);
		const flow: FlowState = {
			appId: app.id,
			namespace: app.namespace,
			source: this.source(app),
			state: client.randomState(),
			nonce: client.randomNonce(),
			verifier: client.randomPKCECodeVerifier(),
			returnPath,
		};
		const authorizeUrl = client.buildAuthorizationUrl(config, {
			redirect_uri: this.hosts.callbackUrl(app),
			scope: 'openid email profile',
			state: flow.state,
			nonce: flow.nonce,
			code_challenge: await client.calculatePKCECodeChallenge(flow.verifier),
			code_challenge_method: 'S256',
		});
		res.cookie(
			this.flowCookieName(),
			this.jwt.sign('appOidcFlow', flow, { expiresIn: FLOW_TTL_SECONDS }),
			{ ...appCookieOptions(this.hosts.baseUrl), maxAge: FLOW_TTL_SECONDS * 1000 },
		);
		res.redirect(authorizeUrl.toString());
	}

	/** Checks the callback and returns the signed session and the path to return to. */
	async complete(
		app: OidcApp,
		req: Request,
		res: Response,
	): Promise<{ session: string; maxAge: number; returnPath: string }> {
		const flow = this.readFlow(req);
		res.clearCookie(this.flowCookieName(), appCookieOptions(this.hosts.baseUrl));
		if (
			!flow ||
			flow.appId !== app.id ||
			flow.namespace !== app.namespace ||
			flow.source !== this.source(app)
		) {
			throw new AuthError(
				'App sign-in expired or is invalid. Open the app again to restart sign-in.',
			);
		}
		if (typeof req.query.error === 'string') {
			throw new AuthError('App sign-in was canceled or failed. Open the app again to retry.');
		}

		const client = await import('openid-client');
		const currentUrl = new URL(this.hosts.callbackUrl(app));
		currentUrl.search = new URL(req.originalUrl, currentUrl).search;
		let claims;
		try {
			const tokens = await client.authorizationCodeGrant(
				await this.configuration(app),
				currentUrl,
				{
					pkceCodeVerifier: flow.verifier,
					expectedState: flow.state,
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
		const session: SessionClaims = {
			// Hashed to the length of an n8n user ID, so it fits where those IDs go, such as agent threads.
			id: `oidc:${hash(`${app.auth.issuer}|${claims.sub}`).slice(0, 31)}`,
			email,
			name: text(claims.name),
			firstName: text(claims.given_name),
			lastName: text(claims.family_name),
			appId: app.id,
			namespace: app.namespace,
			source: this.source(app),
		};
		return {
			session: this.jwt.sign('appVisitor', session, { expiresIn: SESSION_TTL_SECONDS }),
			maxAge: SESSION_TTL_SECONDS * 1000,
			returnPath: flow.returnPath,
		};
	}

	/** Returns the visitor of a session, or `undefined` when the session is not valid for the app. */
	verifySession(app: OidcApp, token: string): AppVisitor | undefined {
		let claims: SessionClaims;
		try {
			claims = this.jwt.verify<SessionClaims>('appVisitor', token);
		} catch {
			return undefined;
		}
		// A change of the provider config ends the sessions it issued.
		if (
			claims.appId !== app.id ||
			claims.namespace !== app.namespace ||
			claims.source !== this.source(app)
		) {
			return undefined;
		}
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

	private readFlow(req: Request): FlowState | undefined {
		const token = readCookie(req, this.flowCookieName());
		if (!token) return undefined;
		try {
			return this.jwt.verify<FlowState>('appOidcFlow', token);
		} catch {
			return undefined;
		}
	}

	/** Identifies the provider config, so sessions and flows end when it changes. */
	private source(app: OidcApp): string {
		return hash(`${app.auth.issuer}|${app.auth.clientId}`).slice(0, 16);
	}

	private flowCookieName(): string {
		return appCookieName(this.hosts.baseUrl, 'oidc-flow');
	}
}

function hash(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}
