import { JwtService, UrlService } from '@n8n/backend-services';
import { OAuth2FlowProxy } from '@n8n/backend-services/auth';
import { ResourceAdmission, type ProtectedResource } from '@n8n/inbound-auth';
import { AuthError } from '@n8n/errors';
import type { SecurityContext } from '@n8n/permissions';
import type { Response } from 'express';
import type { ExecutionContextService } from 'n8n-core';
import { createHash } from 'node:crypto';
import { mock } from 'vitest-mock-extended';

import { AppAuthService, type AppRequest } from '../app-auth.service';
import { AppOidcLoginService } from '../app-oidc-login.service';
import { AppProtectedResource } from '../app-protected-resource';
import type { App } from '../../app.entity';
import { AppRepository } from '../../app.repository';
import type { AppIdentityProvider } from '../../identity-providers/app-identity-provider.entity';
import { AppHostService, type AppHostKind } from '../../serving/app-host.service';

const issuer = 'https://n8n.example.net';
const state = 'opaque.State_~-1';
const flowCookieName = `__Host-n8n-app-flow-${createHash('sha256').update(state).digest('hex')}`;
const appId = '11111111-1111-4111-8111-111111111111';
const callbackUrl = `https://sales.apps.example.com/_n8n/auth/${appId}/callback`;
const previewCallbackUrl = `https://sales--preview.apps.example.com/_n8n/auth/${appId}/callback`;

function setup({ host = 'published' }: { host?: AppHostKind } = {}) {
	const app = mock<App>({
		id: appId,
		namespace: 'sales',
		publishedVersionId: 'version',
		identityProvider: null,
		auth: null,
	});
	const apps = mock<AppRepository>();
	apps.findByNamespace.mockResolvedValue(app);
	const hosts = mock<AppHostService>({
		baseUrl: new URL('https://apps.example.com'),
		callbackUrl: (_app, kind) => (kind === 'preview' ? previewCallbackUrl : callbackUrl),
	});
	hosts.namespace.mockReturnValue(host === 'published' ? 'sales' : undefined);
	hosts.previewNamespace.mockReturnValue(host === 'preview' ? 'sales' : undefined);
	const resources = mock<AppProtectedResource>();
	resources.forApp.mockReturnValue(mock<ProtectedResource>());
	resources.grantFor.mockImplementation((_app, kind) => ({
		audiences: [kind === 'preview' ? previewCallbackUrl : callbackUrl],
	}));
	const executionContext = mock<ExecutionContextService>();
	executionContext.buildTriggerIdentityCredentials.mockResolvedValue('sealed-identity');
	const flow = mock<OAuth2FlowProxy>();
	flow.begin.mockResolvedValue(`${issuer}/oauth/authorize?state=${state}`);
	flow.complete.mockImplementation(async () => ({
		valid: true,
		token: 'app-token',
		expiresIn: 3600,
		user: { id: 'user', email: '', firstName: '', lastName: '' },
		metadata: flow.begin.mock.calls[0]?.[1],
	}));
	const admission = mock<ResourceAdmission>();
	admission.admitBearer.mockResolvedValue({ ok: true, context: mock<SecurityContext>() });
	const jwt = mock<JwtService>();
	jwt.decodeUnverified.mockReturnValue({});
	const oidc = mock<AppOidcLoginService>();
	const service = new AppAuthService(
		apps,
		hosts,
		resources,
		flow,
		admission,
		mock<UrlService>({ getInstanceBaseUrl: () => issuer }),
		jwt,
		executionContext,
		oidc,
	);
	const req = mock<AppRequest>({
		method: 'GET',
		path: '/',
		originalUrl: '/orders/123',
		cookies: {},
	});
	req.query = { code: 'code', state, iss: issuer };
	const res = mock<Response>();
	res.set.mockReturnValue(res);
	res.status.mockReturnValue(res);
	res.type.mockReturnValue(res);
	return {
		service,
		app,
		apps,
		hosts,
		resources,
		admission,
		flow,
		jwt,
		executionContext,
		oidc,
		req,
		res,
	};
}

const sessionCookie = { '__Host-n8n-app-session': 'app-token' };

describe('AppAuthService', () => {
	it('requires a published app', async () => {
		const { service, req, res, apps } = setup();
		apps.findByNamespace.mockResolvedValue(null);
		await expect(service.authenticate(req, res, vi.fn())).rejects.toThrow('App not found');
	});

	it('authenticates apps with the session cookie', async () => {
		const { service, req, res, admission } = setup();
		req.cookies = { '__Host-n8n-app-session': 'app-token' };
		const next = vi.fn();
		await service.authenticate(req, res, next);
		expect(admission.admitBearer).toHaveBeenCalledWith(
			expect.anything(),
			expect.anything(),
			'app-token',
		);
		expect(next).toHaveBeenCalledOnce();
	});

	it('returns the session token with an admitted visitor', async () => {
		const { service, req, apps, hosts } = setup();
		req.cookies = { '__Host-n8n-app-session': 'app-token' };

		await expect(service.admit(req)).resolves.toMatchObject({ ok: true, token: 'app-token' });
		expect(apps.findByNamespace).toHaveBeenCalledExactlyOnceWith('sales');
		expect(hosts.previewNamespace).not.toHaveBeenCalled();
	});

	it('seals the visitor with the app grant and the user ID', async () => {
		const { service, app, executionContext } = setup();

		await expect(service.sealVisitor(app, 'app-token', 'user')).resolves.toBe('sealed-identity');

		expect(executionContext.buildTriggerIdentityCredentials).toHaveBeenCalledExactlyOnceWith(
			'app-token',
			callbackUrl,
			{ audiences: [callbackUrl] },
			'user',
		);
	});

	describe('with an OIDC provider', () => {
		const visitor = {
			kind: 'external' as const,
			id: 'oidc:abc:sub',
			email: 'ada@example.com',
			firstName: null,
			lastName: null,
			name: 'Ada',
		};
		const oidcSetup = (host: AppHostKind = 'published', previewWithN8n = true) => {
			const context = setup({ host });
			context.app.name = 'Sales <Tracker>';
			context.app.identityProvider = mock<AppIdentityProvider>({
				id: '22222222-2222-4222-8222-222222222222',
				name: 'Google',
				type: 'oidc',
				config: { issuer: 'https://accounts.example.com', clientId: 'client' },
			});
			context.app.auth = { allowedEmailDomains: ['example.com'], previewWithN8n };
			context.req.params = { appId };
			return context;
		};
		const session = { session: 'visitor-token', maxAge: 1000, returnPath: '/orders' };

		it('admits a valid visitor session without n8n admission', async () => {
			const { service, req, oidc, admission } = oidcSetup();
			req.cookies = sessionCookie;
			oidc.verifySession.mockReturnValue(visitor);

			await expect(service.admit(req)).resolves.toMatchObject({ ok: true, visitor });
			expect(oidc.verifySession).toHaveBeenCalledWith(expect.anything(), 'published', 'app-token');
			expect(admission.admitBearer).not.toHaveBeenCalled();
		});

		it('refuses a session that the provider did not issue', async () => {
			const { service, req, oidc } = oidcSetup();
			req.cookies = sessionCookie;
			oidc.verifySession.mockReturnValue(undefined);

			await expect(service.admit(req)).resolves.toMatchObject({
				ok: false,
				reason: 'unauthenticated',
			});
		});

		it('admits the n8n session on the preview host when previews use n8n', async () => {
			const { service, req, oidc, admission } = oidcSetup('preview');
			req.cookies = sessionCookie;

			expect((await service.admit(req, 'preview')).ok).toBe(true);
			expect(oidc.verifySession).not.toHaveBeenCalled();
			expect(admission.admitBearer).toHaveBeenCalledOnce();
		});

		it('checks the provider session on the preview host when previews use the provider', async () => {
			const { service, req, oidc, admission } = oidcSetup('preview', false);
			req.cookies = sessionCookie;
			oidc.verifySession.mockReturnValue(visitor);

			expect((await service.admit(req, 'preview')).ok).toBe(true);
			expect(oidc.verifySession).toHaveBeenCalledWith(expect.anything(), 'preview', 'app-token');
			expect(admission.admitBearer).not.toHaveBeenCalled();
		});

		it('shows a sign-in page that names the app and the provider', async () => {
			const { service, req, res, flow } = oidcSetup();
			req.query = { returnTo: '/orders' };

			await service.showSignIn(req, res, appId);

			const html = String(vi.mocked(res.send).mock.calls[0][0]);
			expect(html).toContain('Sales &lt;Tracker&gt;');
			expect(html).toContain('Continue with Google');
			expect(html).toContain('Only accounts from example.com can sign in.');
			expect(html).toContain(`/_n8n/auth/${appId}/login/start?returnTo=%2Forders`);
			expect(flow.begin).not.toHaveBeenCalled();
		});

		it('redirects to the provider on a top-level start', async () => {
			const { service, req, res, oidc } = oidcSetup();
			req.query = { returnTo: '/orders' };
			oidc.start.mockResolvedValue({ authorizeUrl: 'https://idp.example.com/a', flow: 'f' });

			await service.startExternal(req, res, appId);

			expect(oidc.start).toHaveBeenCalledWith(
				expect.anything(),
				'published',
				'redirect',
				'/orders',
				res,
				undefined,
			);
			expect(res.redirect).toHaveBeenCalledWith('https://idp.example.com/a');
		});

		it.each([
			{ prompt: 'select_account', expected: 'select_account' },
			{ prompt: 'consent', expected: undefined },
		])('passes only a known prompt to the provider ($prompt)', async ({ prompt, expected }) => {
			const { service, req, res, oidc } = oidcSetup();
			req.query = { returnTo: '/orders', prompt };
			oidc.start.mockResolvedValue({ authorizeUrl: 'https://idp.example.com/a', flow: 'f' });

			await service.startExternal(req, res, appId);

			expect(oidc.start).toHaveBeenCalledWith(
				expect.anything(),
				'published',
				'redirect',
				'/orders',
				res,
				expected,
			);
		});

		it('starts a pop-up sign-in only from the app origin', async () => {
			const { service, req, res, oidc } = oidcSetup('preview', false);
			oidc.start.mockResolvedValue({ authorizeUrl: 'https://idp.example.com/a', flow: 'f' });
			Object.assign(req, { get: () => 'https://evil.example.com' });

			await expect(service.startExternalPopup(req, res, appId)).rejects.toThrow('from the app');

			Object.assign(req, { get: () => 'https://sales--preview.apps.example.com' });
			await service.startExternalPopup(req, res, appId);
			expect(oidc.start).toHaveBeenCalledWith(
				expect.anything(),
				'preview',
				'popup',
				'/',
				res,
				undefined,
			);
			expect(res.json).toHaveBeenCalledWith({
				authorizeUrl: 'https://idp.example.com/a',
				pollUrl: `/_n8n/auth/${appId}/session/poll?flow=f`,
			});
		});

		it('sets the visitor session after the provider redirected back', async () => {
			const { service, req, res, oidc, flow } = oidcSetup();
			oidc.pickUp.mockResolvedValue(session);

			await service.completeExternal(req, res, appId);

			expect(res.cookie).toHaveBeenCalledWith(
				'__Host-n8n-app-session',
				'visitor-token',
				expect.objectContaining({ maxAge: 1000, httpOnly: true, sameSite: 'lax' }),
			);
			expect(res.redirect).toHaveBeenCalledWith('/orders');
			expect(flow.complete).not.toHaveBeenCalled();
		});

		it.each([
			{
				case: 'fails',
				pickUp: async () => {
					throw new AuthError('Restart app sign-in in this browser.');
				},
				message: 'Restart app sign-in in this browser.',
			},
			{ case: 'has no result', pickUp: async () => undefined, message: 'expired or is invalid' },
		])('shows a page with a retry link when the pick-up $case', async ({ pickUp, message }) => {
			const { service, req, res, oidc } = oidcSetup();
			oidc.pickUp.mockImplementation(pickUp);

			await service.completeExternal(req, res, appId);

			expect(res.status).toHaveBeenCalledWith(401);
			const html = String(vi.mocked(res.send).mock.calls[0][0]);
			expect(html).toContain(message);
			expect(html).toContain(`href="/_n8n/auth/${appId}/login"`);
			expect(res.cookie).not.toHaveBeenCalled();
			expect(res.redirect).not.toHaveBeenCalled();
		});

		it('answers the poll with 204 until the pop-up finishes, then sets a frame cookie', async () => {
			const { service, req, res, oidc } = oidcSetup('preview', false);
			oidc.pickUp.mockResolvedValueOnce(undefined).mockResolvedValueOnce(session);

			await service.pollExternal(req, res, appId);
			expect(res.status).toHaveBeenCalledWith(204);

			await service.pollExternal(req, res, appId);
			expect(res.cookie).toHaveBeenCalledWith(
				'__Host-n8n-app-session',
				'visitor-token',
				expect.objectContaining({ sameSite: 'none', partitioned: true }),
			);
			expect(res.json).toHaveBeenCalledWith({});
		});

		it('refuses provider sign-in on the preview host when previews use n8n', async () => {
			const { service, req, res, oidc } = oidcSetup('preview');

			await expect(service.startExternal(req, res, appId)).rejects.toThrow('App not found');
			await expect(service.showSignIn(req, res, appId)).rejects.toThrow('App not found');
			expect(oidc.start).not.toHaveBeenCalled();
		});

		it('refuses the handoff for an app that signs in with n8n', async () => {
			const { service, app, req, res, oidc } = setup();

			await expect(service.completeExternal(req, res, app.id)).rejects.toThrow('App not found');
			expect(oidc.pickUp).not.toHaveBeenCalled();
		});

		it('signs the visitor out', async () => {
			const { service, req, res } = oidcSetup();

			service.signOut(req, res);

			expect(res.clearCookie).toHaveBeenCalledWith('__Host-n8n-app-session', expect.anything());
			expect(res.redirect).toHaveBeenCalledWith('/');
		});
	});

	describe('on a preview host', () => {
		it('admits the session token against the preview resource', async () => {
			const { service, app, apps, hosts, req, resources, admission } = setup({ host: 'preview' });
			req.cookies = sessionCookie;

			await expect(service.admit(req, 'preview')).resolves.toMatchObject({
				ok: true,
				token: 'app-token',
			});

			expect(apps.findByNamespace).toHaveBeenCalledExactlyOnceWith('sales');
			expect(hosts.namespace).not.toHaveBeenCalled();
			expect(resources.forApp).toHaveBeenCalledWith(app, { kind: 'preview', revalidate: false });
			expect(admission.admitBearer).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ url: previewCallbackUrl }),
				'app-token',
			);
		});

		it('admits an app that was never published', async () => {
			const { service, app, req } = setup({ host: 'preview' });
			req.cookies = sessionCookie;
			app.publishedVersionId = null;

			expect((await service.admit(req, 'preview')).ok).toBe(true);
		});

		it('throws when the app no longer exists', async () => {
			const { service, req, apps } = setup({ host: 'preview' });
			req.cookies = sessionCookie;
			apps.findByNamespace.mockResolvedValue(null);

			await expect(service.admit(req, 'preview')).rejects.toThrow('App not found');
		});

		it('reads a cached admission without looking up the app', async () => {
			const { service, req, apps, admission } = setup({ host: 'preview' });
			req.cookies = sessionCookie;

			await service.admit(req, 'preview');
			await service.admit(req, 'preview');

			expect(apps.findByNamespace).toHaveBeenCalledOnce();
			expect(admission.admitBearer).toHaveBeenCalledOnce();
		});

		it('looks up the app again after its sign-in settings change', async () => {
			const { service, req, apps, admission } = setup({ host: 'preview' });
			req.cookies = sessionCookie;

			await service.admit(req, 'preview');
			service.forgetApp(appId);
			await service.admit(req, 'preview');

			expect(apps.findByNamespace).toHaveBeenCalledTimes(2);
			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('does not share cached admissions with the published host', async () => {
			const { service, req, hosts, admission } = setup({ host: 'preview' });
			req.cookies = sessionCookie;
			// Both hosts resolve here, so only the cache key can keep the entries apart.
			hosts.namespace.mockReturnValue('sales');

			await service.admit(req);
			await service.admit(req, 'preview');

			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('signs in against the preview resource with cookies that work in a frame', async () => {
			const { service, app, req, res, flow, resources, admission } = setup({ host: 'preview' });
			const embedded = {
				httpOnly: true,
				secure: true,
				sameSite: 'none',
				partitioned: true,
				path: '/',
			};

			const signIn = await service.startSignIn(app, 'preview', { userId: 'user', versionId: 'v1' });
			service.setFlowCookie(res, 'preview', signIn);

			expect(signIn).toMatchObject({ authorizeUrl: `${issuer}/oauth/authorize?state=${state}` });
			expect(flow.begin).toHaveBeenCalledWith(
				previewCallbackUrl,
				expect.objectContaining({ appId, userId: 'user', versionId: 'v1' }),
			);
			expect(res.cookie).toHaveBeenCalledWith(flowCookieName, signIn.nonce, {
				...embedded,
				maxAge: 300_000,
			});

			req.cookies = { [flowCookieName]: signIn.nonce };
			const signedIn = await service.finishSignIn(req, res, appId, 'preview');

			expect(signedIn).toMatchObject({
				app,
				token: 'app-token',
				expiresIn: 3600,
				userId: 'user',
				metadata: { userId: 'user', versionId: 'v1' },
			});
			expect(res.clearCookie).toHaveBeenCalledWith(flowCookieName, embedded);
			expect(flow.complete).toHaveBeenCalledWith(
				'code',
				state,
				expect.objectContaining({ url: previewCallbackUrl }),
			);
			expect(resources.forApp).toHaveBeenCalledWith(app, { kind: 'preview' });
			expect(admission.admitBearer).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ url: previewCallbackUrl }),
				'app-token',
			);
		});

		it('does not finish a preview sign-in on the published host', async () => {
			const { service, req, res, flow } = setup();

			await expect(service.finishSignIn(req, res, appId, 'preview')).rejects.toThrow(
				'App not found',
			);
			expect(flow.complete).not.toHaveBeenCalled();
		});
	});

	it('seals a preview visitor with the preview grant', async () => {
		const { service, app, executionContext } = setup();

		await service.sealVisitor(app, 'preview-token', 'user', 'preview');

		expect(executionContext.buildTriggerIdentityCredentials).toHaveBeenCalledExactlyOnceWith(
			'preview-token',
			previewCallbackUrl,
			{ audiences: [previewCallbackUrl] },
			'user',
		);
	});

	it('authenticates app requests with the session cookie', async () => {
		const { service, req, res, admission } = setup();
		req.cookies = { '__Host-n8n-app-session': 'app-token' };
		const next = vi.fn();
		await service.authenticate(req, res, next);
		expect(admission.admitBearer).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				method: 'GET',
				url: `https://sales.apps.example.com/_n8n/auth/${appId}/callback`,
			}),
			'app-token',
		);
		expect(next).toHaveBeenCalledOnce();
	});

	it('returns an auth error for assets without starting navigation', async () => {
		const { service, req, res, admission, flow } = setup();
		admission.admitBearer.mockResolvedValue({
			ok: false,
			reason: 'no-credential',
			advertised: mock(),
		});
		await service.authenticate(req, res, vi.fn());
		expect(res.status).toHaveBeenCalledWith(401);
		expect(res.set).toHaveBeenCalledWith('WWW-Authenticate', 'Bearer');
		expect(flow.begin).not.toHaveBeenCalled();
	});

	it('routes private document visits through the app sign-in controller', async () => {
		const { service, req, res, admission, flow } = setup();
		req.get.mockReturnValue('navigate');
		admission.admitBearer.mockResolvedValue({
			ok: false,
			reason: 'no-credential',
			advertised: mock(),
		});
		await service.authenticate(req, res, vi.fn());
		expect(res.redirect).toHaveBeenCalledWith(
			`https://sales.apps.example.com/_n8n/auth/${appId}/login?returnTo=%2Forders%2F123`,
		);
		expect(flow.begin).not.toHaveBeenCalled();
	});

	it('denies insufficient permissions instead of restarting sign-in', async () => {
		const { service, req, res, admission, flow } = setup();
		req.cookies = sessionCookie;
		admission.admitBearer.mockResolvedValue({
			ok: false,
			reason: 'insufficient_scope',
			advertised: mock(),
		});
		await service.authenticate(req, res, vi.fn());
		expect(res.status).toHaveBeenCalledWith(403);
		expect(flow.begin).not.toHaveBeenCalled();
	});

	describe('admission cache', () => {
		let elapsed: number;
		const advance = (ms: number) => {
			elapsed += ms;
			vi.advanceTimersByTime(ms);
		};

		beforeEach(() => {
			elapsed = 1_000;
			vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });
			vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
		});

		afterEach(() => {
			vi.restoreAllMocks();
			vi.useRealTimers();
		});

		it('admits a repeated request without queries', async () => {
			const { service, req, apps, admission } = setup();
			req.cookies = sessionCookie;

			const first = await service.admit(req);
			const second = await service.admit(req);

			expect(first.ok && second.ok).toBe(true);
			expect(second).toEqual(first);
			expect(apps.findByNamespace).toHaveBeenCalledOnce();
			expect(admission.admitBearer).toHaveBeenCalledOnce();
		});

		it('admits again after the TTL', async () => {
			const { service, req, admission } = setup();
			req.cookies = sessionCookie;

			await service.admit(req);
			advance(30_001);
			await service.admit(req);

			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('drops a cached admission as soon as the namespace is revoked', async () => {
			const { service, req, admission } = setup();
			req.cookies = sessionCookie;
			await service.admit(req);
			service.forgetNamespaces(['sales']);
			admission.admitBearer.mockResolvedValue({
				ok: false,
				reason: 'revoked',
				advertised: mock(),
			});

			expect((await service.admit(req)).ok).toBe(false);
			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('stops admitting a revoked token after the TTL', async () => {
			const { service, req, admission } = setup();
			req.cookies = sessionCookie;
			await service.admit(req);
			admission.admitBearer.mockResolvedValue({
				ok: false,
				reason: 'revoked',
				advertised: mock(),
			});

			expect((await service.admit(req)).ok).toBe(true);
			advance(30_001);
			expect((await service.admit(req)).ok).toBe(false);
		});

		it('drops an entry when the token expires', async () => {
			const { service, req, admission, jwt } = setup();
			req.cookies = sessionCookie;
			jwt.decodeUnverified.mockReturnValue({ exp: Date.now() / 1000 + 5 });

			await service.admit(req);
			advance(4_000);
			await service.admit(req);
			expect(admission.admitBearer).toHaveBeenCalledOnce();

			advance(2_000);
			await service.admit(req);
			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('does not cache refusals', async () => {
			const { service, req, admission } = setup();
			req.cookies = sessionCookie;
			admission.admitBearer.mockResolvedValue({
				ok: false,
				reason: 'insufficient_scope',
				advertised: mock(),
			});

			await service.admit(req);
			await service.admit(req);

			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('does not share entries between tokens', async () => {
			const { service, req, admission } = setup();
			req.cookies = sessionCookie;
			await service.admit(req);
			req.cookies = { '__Host-n8n-app-session': 'other-token' };
			await service.admit(req);

			expect(admission.admitBearer).toHaveBeenCalledTimes(2);
		});

		it('refuses a request without a session cookie without running the admission', async () => {
			const { service, req, admission } = setup();

			expect(await service.admit(req)).toMatchObject({ ok: false, reason: 'unauthenticated' });
			expect(admission.admitBearer).not.toHaveBeenCalled();
		});
	});

	it('sets a host-only app cookie after a browser-bound exchange', async () => {
		const { service, app, req, res, flow } = setup();
		await service.begin(app, '/orders/123?view=all', res);
		const [name, nonce] = res.cookie.mock.calls[0];
		expect(name).toBe(flowCookieName);
		req.cookies = { [name]: nonce };
		await service.complete(req, res, appId);
		expect(flow.complete).toHaveBeenCalledWith(
			'code',
			state,
			expect.objectContaining({ method: 'GET' }),
		);
		expect(res.cookie).toHaveBeenLastCalledWith('__Host-n8n-app-session', 'app-token', {
			httpOnly: true,
			secure: true,
			sameSite: 'lax',
			path: '/',
			maxAge: 3600000,
		});
		expect(res.redirect).toHaveBeenLastCalledWith('/orders/123?view=all');
	});

	it.each([
		['access_denied', 'App sign-in was canceled. Open the app again to restart sign-in.'],
		['server_error', 'App sign-in failed. Open the app again to restart sign-in.'],
	])('handles an OAuth %s callback without a code', async (error, message) => {
		const { service, app, req, res, flow, admission } = setup();
		await service.begin(app, '/', res);
		const [name, nonce] = res.cookie.mock.calls[0];
		req.cookies = { [name]: nonce };
		req.query = { error, error_description: 'Authorization server details', state, iss: issuer };
		res.cookie.mockClear();
		res.redirect.mockClear();

		await expect(service.complete(req, res, appId)).rejects.toMatchObject({
			message,
			httpStatusCode: 401,
		});

		expect(res.clearCookie).toHaveBeenCalledExactlyOnceWith(name, {
			httpOnly: true,
			secure: true,
			sameSite: 'lax',
			path: '/',
		});
		expect(res.set).toHaveBeenCalledWith({
			'Cache-Control': 'no-store',
			'Referrer-Policy': 'no-referrer',
		});
		expect(flow.complete).not.toHaveBeenCalled();
		expect(admission.admitBearer).not.toHaveBeenCalled();
		expect(res.cookie).not.toHaveBeenCalled();
		expect(res.redirect).not.toHaveBeenCalled();
	});

	it.each([
		{ name: 'an empty state', query: { state: '' } },
		{ name: 'a repeated state', query: { state: [state, state] } },
		{ name: 'another issuer', query: { iss: 'https://other.example' } },
		{ name: 'an empty OAuth error', query: { error: '' } },
		{ name: 'a repeated OAuth error', query: { error: ['access_denied', 'server_error'] } },
		{ name: 'no code or OAuth error', query: { error: undefined } },
	])('rejects callbacks with $name', async ({ query }) => {
		const { service, req, res, flow } = setup();
		req.cookies = { [flowCookieName]: 'nonce' };
		req.query = { error: 'access_denied', state, iss: issuer, ...query };

		await expect(service.complete(req, res, appId)).rejects.toThrow('Invalid app sign-in callback');

		expect(flow.complete).not.toHaveBeenCalled();
		expect(res.cookie).not.toHaveBeenCalled();
	});

	it('requires a browser flow cookie for an OAuth error callback', async () => {
		const { service, req, res, flow } = setup();
		req.query = { error: 'access_denied', state, iss: issuer };

		await expect(service.complete(req, res, appId)).rejects.toThrow('this browser');

		expect(flow.complete).not.toHaveBeenCalled();
		expect(res.cookie).not.toHaveBeenCalled();
	});

	it('rejects completion when the exchanged token is not admitted', async () => {
		const { service, app, req, res, admission } = setup();
		await service.begin(app, '/orders/123', res);
		const [name, nonce] = res.cookie.mock.calls[0];
		req.cookies = { [name]: nonce };
		admission.admitBearer.mockResolvedValue({
			ok: false,
			reason: 'insufficient_scope',
			advertised: mock(),
		});
		res.cookie.mockClear();
		res.redirect.mockClear();

		await expect(service.complete(req, res, appId)).rejects.toThrow(
			'App access is no longer available',
		);

		expect(admission.admitBearer).toHaveBeenCalledExactlyOnceWith(
			expect.anything(),
			expect.objectContaining({
				method: 'GET',
				url: `https://sales.apps.example.com/_n8n/auth/${appId}/callback`,
			}),
			'app-token',
		);
		expect(res.cookie).not.toHaveBeenCalled();
		expect(res.redirect).not.toHaveBeenCalled();
	});

	it('does not exchange a callback from another browser or issuer', async () => {
		const { service, req, res, flow } = setup();
		await expect(service.complete(req, res, appId)).rejects.toThrow('this browser');
		expect(flow.complete).not.toHaveBeenCalled();
		req.query.iss = 'https://other.example';
		await expect(service.complete(req, res, appId)).rejects.toThrow('Invalid app sign-in callback');
	});

	it('rejects a mismatched browser binding after exchange', async () => {
		const { service, app, req, res } = setup();
		await service.begin(app, '/', res);
		req.cookies = { [res.cookie.mock.calls[0][0]]: 'another-browser' };
		await expect(service.complete(req, res, appId)).rejects.toThrow('expired or is invalid');
		expect(res.cookie).toHaveBeenCalledTimes(1);
	});

	it('keeps the return destination local to the app', async () => {
		const { service, app, req, res } = setup();
		await service.begin(app, '//other.example/path', res);
		const [name, nonce] = res.cookie.mock.calls[0];
		req.cookies = { [name]: nonce };
		await service.complete(req, res, appId);
		expect(res.redirect).toHaveBeenLastCalledWith('/');
	});
});
