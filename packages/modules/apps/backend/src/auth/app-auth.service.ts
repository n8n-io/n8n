import { JwtService, UrlService } from '@n8n/backend-services';
import { OAuth2FlowProxy } from '@n8n/backend-services/auth';
import { Service } from '@n8n/di';
import { AuthError, BadRequestError, NotFoundError } from '@n8n/errors';
import { ResourceAdmission } from '@n8n/inbound-auth';
import type { SecurityContext } from '@n8n/permissions';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { LRUCache } from 'lru-cache';
import { ExecutionContextService } from 'n8n-core';
import { createHash, randomBytes } from 'node:crypto';

import {
	appCookieName,
	appCookieOptions,
	embeddedAppCookieOptions,
	readCookie,
} from './app-cookies';
import {
	AppOidcLoginService,
	providerName,
	usesProvider,
	type AppSession,
} from './app-oidc-login.service';
import { signInPage } from './app-sign-in-page';
import { AppProtectedResource } from './app-protected-resource';
import { userVisitor, type AppVisitor } from './app-visitor';
import type { App } from '../app.entity';
import { AppRepository } from '../app.repository';
import { AppHostService, type AppHostKind } from '../serving/app-host.service';

export interface AppRequest extends Request {
	appContext?: {
		app: App;
		versionId: string | null;
		preview?: boolean;
		previewUserId?: string;
		visitor?: AppVisitor;
		/** Only set for n8n users. */
		security?: SecurityContext;
	};
}

export type AppAdmission =
	| { ok: true; app: App; visitor: AppVisitor; security?: SecurityContext; token: string }
	| { ok: false; app: App; reason: 'unauthenticated' | 'insufficient_scope' };

/** The nonce binds the callback to the browser that holds the flow cookie. */
export type AppSignIn = { authorizeUrl: string; state: string; nonce: string };

export type AppSignedIn = {
	app: App;
	token: string;
	expiresIn: number;
	userId: string;
	metadata: Record<string, string>;
};

type CachedAdmission = { app: App; visitor: AppVisitor; security?: SecurityContext };

const ADMISSION_CACHE_TTL_MS = 30_000;
const ADMISSION_CACHE_MAX_ENTRIES = 10_000;
const FLOW_COOKIE_TTL_MS = 5 * 60 * 1000;

@Service()
export class AppAuthService {
	/**
	 * Both host kinds share this cache on purpose, so an access change applies within 30 seconds.
	 * Workflow runs check access again when they resolve credentials.
	 */
	private readonly admitted = new LRUCache<string, CachedAdmission>({
		max: ADMISSION_CACHE_MAX_ENTRIES,
		ttl: ADMISSION_CACHE_TTL_MS,
	});

	constructor(
		private readonly apps: AppRepository,
		private readonly hosts: AppHostService,
		private readonly resources: AppProtectedResource,
		private readonly flow: OAuth2FlowProxy,
		private readonly admission: ResourceAdmission,
		private readonly urls: UrlService,
		private readonly jwt: JwtService,
		private readonly executionContext: ExecutionContextService,
		private readonly oidc: AppOidcLoginService,
	) {}

	async requireApp(req: Request, appId?: string, kind: AppHostKind = 'published'): Promise<App> {
		const namespace = this.namespace(req, kind);
		const app = namespace ? await this.apps.findByNamespace(namespace) : null;
		if (
			!app ||
			(kind === 'published' && !app.publishedVersionId) ||
			(appId !== undefined && app.id !== appId)
		) {
			throw new NotFoundError('App not found.');
		}
		return app;
	}

	/** Drops the cached sign-ins of an app, so a change to its sign-in settings applies at once. */
	forgetApp(appId: string): void {
		for (const [key, admitted] of this.admitted.entries()) {
			if (admitted.app.id === appId) this.admitted.delete(key);
		}
	}

	forgetNamespaces(namespaces: readonly string[]): void {
		if (namespaces.length === 0) return;
		const dropped = new Set(namespaces);
		for (const [key, { app }] of this.admitted.entries()) {
			if (dropped.has(app.namespace)) this.admitted.delete(key);
		}
	}

	/** Resolves the app of the request host and checks the visitor's session. */
	async admit(req: Request, kind: AppHostKind = 'published'): Promise<AppAdmission> {
		const token = readCookie(req, appCookieName(this.hosts.baseUrl, 'session')) ?? '';
		const namespace = this.namespace(req, kind);
		const cacheKey = this.cacheKey(kind, namespace, token);
		const cached = token ? this.admitted.get(cacheKey) : undefined;
		if (cached) return { ok: true, ...cached, token };

		const app = await this.requireApp(req, undefined, kind);
		if (!token) return { ok: false, app, reason: 'unauthenticated' };

		if (usesProvider(app, kind)) {
			const visitor = this.oidc.verifySession(app, kind, token);
			if (!visitor) return { ok: false, app, reason: 'unauthenticated' };
			this.admitted.set(cacheKey, { app, visitor }, { ttl: this.admissionTtl(token) });
			return { ok: true, app, visitor, token };
		}

		const result = await this.admission.admitBearer(
			this.resources.forApp(app, { kind, revalidate: false }),
			{ method: req.method, url: this.hosts.callbackUrl(app, kind), ip: req.ip ?? '' },
			token,
		);
		if (!result.ok) {
			const reason =
				result.reason === 'insufficient_scope' ? 'insufficient_scope' : 'unauthenticated';
			return { ok: false, app, reason };
		}

		const admitted = {
			app,
			visitor: userVisitor(result.context.subject),
			security: result.context,
		};
		this.admitted.set(cacheKey, admitted, { ttl: this.admissionTtl(token) });
		return { ok: true, ...admitted, token };
	}

	/** Seals the user ID too, so the run resolves credentials after the session token expires. */
	async sealVisitor(
		app: App,
		token: string,
		userId: string,
		kind: AppHostKind = 'published',
	): Promise<string> {
		return await this.executionContext.buildTriggerIdentityCredentials(
			token,
			this.hosts.callbackUrl(app, kind),
			this.resources.grantFor(app, kind),
			userId,
		);
	}

	async authenticate(req: AppRequest, res: Response, next: NextFunction): Promise<void> {
		const result = await this.admit(req);
		const { app } = result;
		req.appContext = { app, versionId: app.publishedVersionId };
		if (result.ok) {
			req.appContext.visitor = result.visitor;
			req.appContext.security = result.security;
			next();
			return;
		}
		res.set('Cache-Control', 'no-store');
		if (result.reason === 'insufficient_scope') {
			res.status(403).json({
				message: "You don't have access to this app. Contact your project administrator.",
			});
		} else if (this.isNavigation(req)) {
			const loginUrl = new URL(`/_n8n/auth/${app.id}/login`, this.hosts.callbackUrl(app));
			loginUrl.searchParams.set('returnTo', req.originalUrl);
			res.redirect(loginUrl.toString());
		} else {
			res.set('WWW-Authenticate', 'Bearer');
			res.status(401).json({ message: 'Sign in to access this app.' });
		}
	}

	isNavigation(req: Request): boolean {
		const mode = req.get('sec-fetch-mode');
		return (
			req.method === 'GET' &&
			!req.path.startsWith('/_n8n/') &&
			(mode ? mode === 'navigate' : (req.get('accept') ?? '').includes('text/html'))
		);
	}

	hostKind(req: Request): AppHostKind {
		return this.hosts.previewNamespace(req) ? 'preview' : 'published';
	}

	/**
	 * With the app's provider, shows a page that names the provider before the visitor leaves the
	 * app. With n8n, a published app redirects to the n8n sign-in at once.
	 */
	async showSignIn(req: Request, res: Response, appId: string): Promise<void> {
		const kind = this.hostKind(req);
		const app = await this.requireApp(req, appId, kind);
		const returnPath = this.returnPath(
			typeof req.query.returnTo === 'string' ? req.query.returnTo : '/',
		);
		if (!usesProvider(app, kind)) {
			if (kind === 'preview') throw new NotFoundError('App not found.');
			await this.begin(app, returnPath, res);
			return;
		}
		const startUrl = `/_n8n/auth/${app.id}/login/start?returnTo=${encodeURIComponent(returnPath)}`;
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		res.type('html').send(
			signInPage({
				appName: app.name,
				provider: providerName(app),
				allowedDomains: app.auth.allowedEmailDomains,
				startUrl,
				returnPath,
			}),
		);
	}

	/**
	 * Starts a sign-in with the app's provider. A GET redirects the page to the provider. A POST
	 * comes from the sign-in page in a frame, which opens the provider in a pop-up and then polls.
	 */
	async startExternal(req: Request, res: Response, appId: string): Promise<void> {
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		const kind = this.hostKind(req);
		const app = await this.requireApp(req, appId, kind);
		if (!usesProvider(app, kind)) throw new NotFoundError('App not found.');
		const returnPath = this.returnPath(
			typeof req.query.returnTo === 'string' ? req.query.returnTo : '/',
		);
		if (req.method !== 'POST') {
			const { authorizeUrl } = await this.oidc.start(app, kind, 'redirect', returnPath, res);
			res.redirect(authorizeUrl);
			return;
		}
		if (req.get('origin') !== new URL(this.hosts.callbackUrl(app, kind)).origin) {
			throw new AuthError('Start the sign-in from the app.');
		}
		const { authorizeUrl, flow } = await this.oidc.start(app, kind, 'popup', returnPath, res);
		res.json({ authorizeUrl, pollUrl: `/_n8n/auth/${app.id}/session/poll?flow=${flow}` });
	}

	/** Sets the session of an external visitor, after the provider redirected back. */
	async completeExternal(req: Request, res: Response, appId: string): Promise<void> {
		const session = await this.pickUpExternal(req, res, appId);
		if (!session) {
			throw new AuthError(
				'App sign-in expired or is invalid. Open the app again to restart sign-in.',
			);
		}
		res.redirect(this.returnPath(session.returnPath));
	}

	/** Answers the polling sign-in page: 204 while the pop-up runs, 200 once the session is set. */
	async pollExternal(req: Request, res: Response, appId: string): Promise<void> {
		const session = await this.pickUpExternal(req, res, appId);
		if (session) res.json({});
		else res.status(204).end();
	}

	async signOut(req: Request, res: Response): Promise<void> {
		const kind = this.hostKind(req);
		res.set('Cache-Control', 'no-store');
		res.clearCookie(appCookieName(this.hosts.baseUrl, 'session'), this.cookieOptions(kind));
		res.redirect('/');
	}

	private async pickUpExternal(
		req: Request,
		res: Response,
		appId: string,
	): Promise<AppSession | undefined> {
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		const kind = this.hostKind(req);
		const app = await this.requireApp(req, appId, kind);
		if (!usesProvider(app, kind)) throw new NotFoundError('App not found.');
		const session = await this.oidc.pickUp(app, kind, req, res);
		if (session) {
			res.cookie(appCookieName(this.hosts.baseUrl, 'session'), session.session, {
				...this.cookieOptions(kind),
				maxAge: session.maxAge,
			});
		}
		return session;
	}

	async begin(app: App, returnPath: string, res: Response): Promise<void> {
		const signIn = await this.startSignIn(app, 'published', {
			returnPath: this.returnPath(returnPath),
		});
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		this.setFlowCookie(res, 'published', signIn);
		res.redirect(signIn.authorizeUrl);
	}

	async complete(req: Request, res: Response, appId: string): Promise<void> {
		const { token, expiresIn, metadata } = await this.finishSignIn(req, res, appId, 'published');
		res.cookie(appCookieName(this.hosts.baseUrl, 'session'), token, {
			...appCookieOptions(this.hosts.baseUrl),
			maxAge: expiresIn * 1000,
		});
		res.redirect(this.returnPath(metadata.returnPath));
	}

	async startSignIn(
		app: App,
		kind: AppHostKind,
		metadata: Record<string, string>,
	): Promise<AppSignIn> {
		const nonce = randomBytes(32).toString('hex');
		const authorizeUrl = await this.flow.begin(this.hosts.callbackUrl(app, kind), {
			...metadata,
			appId: app.id,
			namespace: app.namespace,
			nonceHash: this.hash(nonce),
		});
		const state = new URL(authorizeUrl).searchParams.get('state');
		if (!state) throw new AuthError('Invalid app sign-in state.');
		return { authorizeUrl, state, nonce };
	}

	setFlowCookie(
		res: Response,
		kind: AppHostKind,
		{ state, nonce }: Omit<AppSignIn, 'authorizeUrl'>,
	) {
		res.cookie(this.flowCookieName(state), nonce, {
			...this.cookieOptions(kind),
			maxAge: FLOW_COOKIE_TTL_MS,
		});
	}

	async finishSignIn(
		req: Request,
		res: Response,
		appId: string,
		kind: AppHostKind,
	): Promise<AppSignedIn> {
		res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
		const app = await this.requireApp(req, appId, kind);
		const callbackUrl = this.hosts.callbackUrl(app, kind);
		const { code, state, iss, error } = req.query;
		if (typeof state !== 'string' || !state || iss !== this.urls.getInstanceBaseUrl()) {
			throw new BadRequestError('Invalid app sign-in callback.');
		}
		const name = this.flowCookieName(state);
		const nonce = readCookie(req, name);
		res.clearCookie(name, this.cookieOptions(kind));
		if (!nonce) throw new AuthError('Restart app sign-in in this browser.');
		if (typeof error === 'string' && error) {
			throw new AuthError(
				error === 'access_denied'
					? 'App sign-in was canceled. Open the app again to restart sign-in.'
					: 'App sign-in failed. Open the app again to restart sign-in.',
			);
		}
		if (typeof code !== 'string' || error !== undefined) {
			throw new BadRequestError('Invalid app sign-in callback.');
		}
		const request = { method: req.method, url: callbackUrl, ip: req.ip ?? '' };
		const result = await this.flow.complete(code, state, request);
		if (
			!result.valid ||
			result.metadata?.appId !== app.id ||
			result.metadata.namespace !== app.namespace ||
			result.metadata.nonceHash !== this.hash(nonce)
		) {
			throw new AuthError(
				'App sign-in expired or is invalid. Open the app again to restart sign-in.',
			);
		}
		// Verify against this callback's resource as well as the flow's stored resource.
		const admitted = await this.admission.admitBearer(
			this.resources.forApp(app, { kind }),
			request,
			result.token,
		);
		if (!admitted.ok)
			throw new AuthError('App access is no longer available. Open the app again to check access.');
		return {
			app,
			token: result.token,
			expiresIn: result.expiresIn,
			userId: result.user.id,
			metadata: result.metadata,
		};
	}

	returnPath(value: string | undefined): string {
		if (!value || !value.startsWith('/') || value.startsWith('//') || /[\\\r\n]/.test(value))
			return '/';
		const url = new URL(value, 'http://app');
		return url.origin === 'http://app' && !url.pathname.startsWith('/_n8n/')
			? url.pathname + url.search
			: '/';
	}

	private flowCookieName(state: string): string {
		return appCookieName(this.hosts.baseUrl, `flow-${this.hash(state)}`);
	}

	/** The editor embeds the preview host in a frame on another site. */
	private cookieOptions(kind: AppHostKind): CookieOptions {
		return kind === 'preview'
			? embeddedAppCookieOptions(this.hosts.baseUrl)
			: appCookieOptions(this.hosts.baseUrl);
	}

	/** A cache hit skips token verification, so an entry must not outlive the token. */
	private admissionTtl(token: string): number {
		const { exp } = this.jwt.decodeUnverified(token) ?? {};
		return typeof exp === 'number'
			? Math.max(1, Math.min(ADMISSION_CACHE_TTL_MS, exp * 1000 - Date.now()))
			: ADMISSION_CACHE_TTL_MS;
	}

	private namespace(req: Request, kind: AppHostKind): string | undefined {
		return kind === 'preview' ? this.hosts.previewNamespace(req) : this.hosts.namespace(req);
	}

	private cacheKey(kind: AppHostKind, namespace: string | undefined, token: string): string {
		return `${kind}:${namespace}:${this.hash(token)}`;
	}

	private hash(value: string): string {
		return createHash('sha256').update(value).digest('hex');
	}
}
