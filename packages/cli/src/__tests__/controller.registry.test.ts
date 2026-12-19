vi.mock('@n8n/backend-common', async () => {
	return {
		...(await vi.importActual<typeof import('@n8n/backend-common')>('@n8n/backend-common')),
		inProduction: true,
	};
});

import { Z } from '@n8n/api-types';
import { N8N_CLIENT_EDITOR_UI, N8N_CLIENT_HEADER } from '@n8n/constants';
import type { EventService } from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import {
	ControllerRegistryMetadata,
	Param,
	Get,
	GlobalScope,
	Post,
	Body,
	EnabledWhen,
	Licensed,
	RestController,
	RootLevelController,
	createBodyKeyedRateLimiter,
	createUserKeyedRateLimiter,
	type StaticRouterMetadata,
} from '@n8n/decorators';
import { Container } from '@n8n/di';
import express, { json } from 'express';
import { ErrorReporter } from 'n8n-core';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { AbstractServer } from '@/abstract-server';
import type { AuthService } from '@/auth/auth.service';
import { ControllerRegistry } from '@/controller.registry';
import { ForbiddenError } from '@n8n/errors';
import type { License } from '@/license';
import { userHasScopes } from '@/permissions.ee/check-access';
import type { LastActiveAtService } from '@/services/last-active-at.service';
import { RateLimitService } from '@/services/rate-limit.service';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

describe('ControllerRegistry', () => {
	const license = mock<License>();
	const authService = mock<AuthService>();
	const globalConfig = mock<GlobalConfig>({ endpoints: { rest: 'rest' } });
	const metadata = Container.get(ControllerRegistryMetadata);
	const lastActiveAtService = mock<LastActiveAtService>();
	const eventService = mock<EventService>();
	let app: express.Express;
	const authMiddleware = vi.fn().mockImplementation(async (_req, _res, next) => next());

	beforeEach(() => {
		vi.resetAllMocks();
		app = express();
		app.use(json());
		authService.createAuthMiddleware.mockImplementation(() => authMiddleware);
		new ControllerRegistry(
			license,
			authService,
			globalConfig,
			metadata,
			lastActiveAtService,
			new RateLimitService(),
			eventService,
		).activate(app);
	});

	describe('IP-based rate limiting', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/unlimited')
			unlimited() {
				return { ok: true };
			}

			@Get('/rate-limited', { ipRateLimit: true })
			rateLimited() {
				return { ok: true };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should not rate-limit by default', async () => {
			for (let i = 0; i < 6; i++) {
				await request(app).get('/rest/test/unlimited').expect(200);
			}
		});

		it('should rate-limit when configured', async () => {
			for (let i = 0; i < 5; i++) {
				await request(app).get('/rest/test/rate-limited').expect(200);
			}
			await request(app).get('/rest/test/rate-limited').expect(429);
		});
	});

	describe('controller surfaces', () => {
		const rejectUnauthenticated = vi.fn<express.RequestHandler>((_req, res) => {
			res.sendStatus(401);
		});

		@RootLevelController('/apps-only', { surface: 'apps' })
		class AppsOnlyController {
			@Get('/', { skipAuth: true, middlewares: [rejectUnauthenticated] })
			read() {
				return { ok: true };
			}
		}

		it('keeps apps controllers off the main surface', () => {
			const target = mock<express.Application>();
			new ControllerRegistry(
				license,
				authService,
				globalConfig,
				metadata,
				lastActiveAtService,
				new RateLimitService(),
				eventService,
			).activate(target);
			expect(target.use.mock.calls.map(([prefix]) => prefix)).not.toContain('/apps-only');
		});

		it('uses route middleware to reject unauthenticated apps requests', async () => {
			const target = express();
			const use = vi.spyOn(target, 'use');
			const read = vi.spyOn(Container.get(AppsOnlyController), 'read');
			rejectUnauthenticated.mockImplementation((_req, res) => {
				res.sendStatus(401);
			});
			authService.createAuthMiddleware.mockClear();
			new ControllerRegistry(
				license,
				authService,
				globalConfig,
				metadata,
				lastActiveAtService,
				new RateLimitService(),
				eventService,
			).activate(target, { surface: 'apps' });

			await request(target).get('/apps-only').expect(401);

			expect(use.mock.calls.map(([prefix]) => prefix)).toEqual(['/apps-only']);
			expect(rejectUnauthenticated).toHaveBeenCalledOnce();
			expect(authService.createAuthMiddleware).not.toHaveBeenCalled();
			expect(read).not.toHaveBeenCalled();
		});
	});

	describe('Request validation', () => {
		class ValidationBodyDto extends Z.class({
			email: z.string(),
		}) {}

		@RestController('/validation')
		// @ts-expect-error tsc complains about unused class
		class ValidationController {
			@Post('/body', { skipAuth: true })
			body(@Body _body: ValidationBodyDto) {
				return { ok: true };
			}
		}

		beforeAll(() => {
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('responds with the first validation issue when the body does not match the DTO', async () => {
			const { body } = await request(app)
				.post('/rest/validation/body')
				.send({ email: 123 })
				.expect(400);

			expect(body).toMatchObject({ code: 'invalid_type', path: ['email'] });
		});

		it('parses the body with abortEarly so that parsing stops at the first issue', async () => {
			const safeParse = vi.spyOn(ValidationBodyDto, 'safeParse');

			await request(app).post('/rest/validation/body').send({ email: 'a@b.com' }).expect(200);

			expect(safeParse).toHaveBeenCalledWith(
				{ email: 'a@b.com' },
				expect.objectContaining({ abortEarly: true }),
			);
			safeParse.mockRestore();
		});
	});

	describe('Body-based keyed rate limiting', () => {
		class TestBodyDto extends Z.class({
			email: z.string().max(20),
		}) {}

		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Post('/body-keyed', {
				skipAuth: true,
				keyedRateLimit: createBodyKeyedRateLimiter<TestBodyDto>({
					limit: 3,
					windowMs: 60_000,
					field: 'email',
				}),
			})
			bodyKeyed(@Body _body: TestBodyDto) {
				return { ok: true };
			}
		}

		beforeAll(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		test.each([null, undefined, [''], {}])(
			'should not rate limit when keyed value is %s',
			async (identifier) => {
				for (let i = 0; i < 5; i++) {
					await request(app).post('/rest/test/body-keyed').send({ email: identifier }).expect(400);
				}
			},
		);

		it('should apply keyed rate limiting based on request body field', async () => {
			const email = 'test@example.com';

			for (let i = 0; i < 3; i++) {
				await request(app).post('/rest/test/body-keyed').send({ email }).expect(200);
			}

			await request(app).post('/rest/test/body-keyed').send({ email }).expect(429);

			await request(app)
				.post('/rest/test/body-keyed')
				.send({ email: 'other@example.com' })
				.expect(200);
		});

		it('should not rate limit when the value does not match the schema', async () => {
			const tooLongEmail = 'a'.repeat(21);

			for (let i = 0; i < 4; i++) {
				await request(app).post('/rest/test/body-keyed').send({ email: tooLongEmail }).expect(400);
			}
		});

		it('should not rate limit when no body is sent', async () => {
			for (let i = 0; i < 5; i++) {
				await request(app).post('/rest/test/body-keyed').expect(400);
			}
		});

		it('should not rate limit when the field is missing from body', async () => {
			for (let i = 0; i < 5; i++) {
				await request(app).post('/rest/test/body-keyed').send({}).expect(400);
			}

			for (let i = 0; i < 5; i++) {
				await request(app).post('/rest/test/body-keyed').send({ other: 'value' }).expect(400);
			}
		});

		it('should not rate limit when numeric value fails string schema validation', async () => {
			for (let i = 0; i < 5; i++) {
				await request(app).post('/rest/test/body-keyed').send({ email: 123 }).expect(400);
			}
		});

		it('should rate limit empty string if it passes schema validation', async () => {
			const emptyEmail = '';

			for (let i = 0; i < 3; i++) {
				await request(app).post('/rest/test/body-keyed').send({ email: emptyEmail }).expect(200);
			}

			await request(app).post('/rest/test/body-keyed').send({ email: emptyEmail }).expect(429);
		});

		it('should maintain separate rate limit counters for different identifiers', async () => {
			const email1 = 'user1@example.com';
			const email2 = 'user2@example.com';
			const email3 = 'user3@example.com';

			// Each email should have its own counter
			await request(app).post('/rest/test/body-keyed').send({ email: email1 }).expect(200); // email1: 1
			await request(app).post('/rest/test/body-keyed').send({ email: email2 }).expect(200); // email2: 1
			await request(app).post('/rest/test/body-keyed').send({ email: email1 }).expect(200); // email1: 2
			await request(app).post('/rest/test/body-keyed').send({ email: email3 }).expect(200); // email3: 1
			await request(app).post('/rest/test/body-keyed').send({ email: email1 }).expect(200); // email1: 3

			// email1 should be rate limited now
			await request(app).post('/rest/test/body-keyed').send({ email: email1 }).expect(429);

			// But email2 and email3 should still work
			await request(app).post('/rest/test/body-keyed').send({ email: email2 }).expect(200); // email2: 2
			await request(app).post('/rest/test/body-keyed').send({ email: email3 }).expect(200); // email3: 2
		});
	});

	describe('Body-based keyed rate limiting with numeric field', () => {
		class TestNumericDto extends Z.class({
			userId: z.number(),
		}) {}

		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Post('/numeric-keyed', {
				skipAuth: true,
				keyedRateLimit: createBodyKeyedRateLimiter<TestNumericDto>({
					limit: 3,
					windowMs: 60_000,
					field: 'userId',
				}),
			})
			numericKeyed(@Body _body: TestNumericDto) {
				return { ok: true };
			}
		}

		beforeAll(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should apply keyed rate limiting based on numeric field', async () => {
			const userId = 12345;

			for (let i = 0; i < 3; i++) {
				await request(app).post('/rest/test/numeric-keyed').send({ userId }).expect(200);
			}

			await request(app).post('/rest/test/numeric-keyed').send({ userId }).expect(429);

			// Different numeric ID should work
			await request(app).post('/rest/test/numeric-keyed').send({ userId: 67890 }).expect(200);
		});

		it('should not rate limit when string value fails numeric schema validation', async () => {
			for (let i = 0; i < 5; i++) {
				await request(app)
					.post('/rest/test/numeric-keyed')
					.send({ userId: 'not-a-number' })
					.expect(400);
			}
		});
	});

	describe('User-based keyed rate limiting', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Post('/user-keyed', {
				keyedRateLimit: createUserKeyedRateLimiter({
					limit: 3,
					windowMs: 60_000,
				}),
			})
			bodyKeyed(@Body _body: { email: string }) {
				return { ok: true };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (req, _res, next) => {
				req.user = { id: 'user-1' };
				next();
			});
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should apply keyed rate limiting based on user id', async () => {
			for (let i = 0; i < 3; i++) {
				await request(app).post('/rest/test/user-keyed').send({}).expect(200);
			}

			await request(app).post('/rest/test/user-keyed').send({}).expect(429);

			authMiddleware.mockImplementation(async (req, _res, next) => {
				req.user = { id: 'user-2' };
				next();
			});

			await request(app).post('/rest/test/user-keyed').send({}).expect(200);
		});
	});

	describe('Authorization', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/no-auth', { skipAuth: true })
			noAuth() {
				return { ok: true };
			}

			@Get('/auth')
			auth() {
				return { ok: true };
			}
		}

		it('should not require auth if configured to skip', async () => {
			await request(app).get('/rest/test/no-auth').expect(200);
			expect(authMiddleware).not.toHaveBeenCalled();
		});

		it('should require auth by default', async () => {
			authMiddleware.mockImplementation(async (_req, res) => {
				res.status(401).send();
			});
			await request(app).get('/rest/test/auth').expect(401);
			expect(authMiddleware).toHaveBeenCalled();
		});
	});

	describe('@EnabledWhen', () => {
		let enabled = false;

		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/conditional')
			@EnabledWhen(() => enabled)
			conditional() {
				return { ok: true };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should answer 404 before auth when the condition is false', async () => {
			enabled = false;

			await request(app).get('/rest/test/conditional').expect(404);

			expect(authMiddleware).not.toHaveBeenCalled();
		});

		it('should run the route when the condition is true', async () => {
			enabled = true;

			await request(app)
				.get('/rest/test/conditional')
				.expect(200, { data: { ok: true } });
		});
	});

	describe('License checks', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/with-sharing')
			@Licensed('feat:sharing')
			sharing() {
				return { ok: true };
			}
		}

		const member = { id: 'user-1', email: 'member@example.com', role: { slug: 'global:member' } };

		beforeEach(() => {
			authMiddleware.mockImplementation(async (req, _res, next) => {
				req.user = member;
				next();
			});
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should disallow when feature is missing', async () => {
			license.isLicensed.calledWith('feat:sharing').mockReturnValue(false);
			await request(app).get('/rest/test/with-sharing').expect(403);
			expect(license.isLicensed).toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
				user: member,
				method: 'GET',
				endpoint: '/rest/test/with-sharing',
				reason: 'licence',
				statusCode: 403,
			});
		});

		it('should not report an anonymous request that the licence gate refuses', async () => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			license.isLicensed.calledWith('feat:sharing').mockReturnValue(false);

			await request(app).get('/rest/test/with-sharing').expect(403);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'auth-request-rejected',
				expect.anything(),
			);
		});

		it('should allow when feature is available', async () => {
			license.isLicensed.calledWith('feat:sharing').mockReturnValue(true);
			await request(app).get('/rest/test/with-sharing').expect(200);
			expect(license.isLicensed).toHaveBeenCalled();
			expect(eventService.emit).not.toHaveBeenCalledWith(
				'auth-request-rejected',
				expect.anything(),
			);
		});
	});

	describe('Scope checks', () => {
		const member = { id: 'user-1', email: 'member@example.com', role: { slug: 'global:member' } };

		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/scoped/:workflowId')
			@GlobalScope('workflow:read')
			scoped() {
				return { ok: true };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (req, _res, next) => {
				req.user = member;
				next();
			});
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should report a request the scope check refuses, by its route pattern', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(false);

			await request(app).get('/rest/test/scoped/wf-1').expect(403);

			expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
				user: member,
				method: 'GET',
				endpoint: '/rest/test/scoped/:workflowId',
				reason: 'scope',
				statusCode: 403,
			});
		});

		it('should not report a request the scope check allows', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);

			await request(app).get('/rest/test/scoped/wf-1').expect(200);

			expect(eventService.emit).not.toHaveBeenCalledWith(
				'auth-request-rejected',
				expect.anything(),
			);
		});
	});

	describe('Args', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/args/:id')
			args(req: express.Request, res: express.Response, @Param('id') id: string) {
				res.setHeader('Testing', 'true');
				return { url: req.url, id };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should pass in correct args to the route handler', async () => {
			const { headers, body } = await request(app).get('/rest/test/args/1234').expect(200);
			expect(headers.testing).toBe('true');
			expect(body.data).toEqual({ url: '/args/1234', id: '1234' });
		});
	});

	describe('Template routes', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/template/forbidden', { usesTemplates: true })
			forbidden() {
				throw new ForbiddenError('Nope');
			}

			@Get('/template/unexpected', { usesTemplates: true })
			unexpected() {
				throw new Error('Something broke');
			}

			@Get('/template/rendered', { usesTemplates: true })
			rendered(_req: express.Request, res: express.Response) {
				res.send('<html lang="en"></html>');
			}
		}

		beforeEach(() => {
			Container.set(ErrorReporter, mock<ErrorReporter>());
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should answer with the status of the thrown response error, not 500', async () => {
			const { body } = await request(app).get('/rest/test/template/forbidden').expect(403);
			expect(body).toEqual({ code: 403, message: 'Nope' });
		});

		it('should answer 500 for an unexpected error and report it', async () => {
			const { body } = await request(app).get('/rest/test/template/unexpected').expect(500);
			expect(body).toEqual({ code: 0, message: 'Something broke' });
			expect(Container.get(ErrorReporter).error).toHaveBeenCalled();
		});

		it('should leave a successful response untouched', async () => {
			const { text } = await request(app).get('/rest/test/template/rendered').expect(200);
			expect(text).toBe('<html lang="en"></html>');
		});
	});

	describe('Root-level controllers', () => {
		@RootLevelController('/public')
		// @ts-expect-error tsc complains about unused class
		class PublicController {
			@Get('/info')
			info() {
				return { ok: true };
			}
		}

		@RootLevelController()
		// @ts-expect-error tsc complains about unused class
		class RootController {
			@Get('/ping')
			ping() {
				return { ok: true };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should mount controller without rest prefix', async () => {
			const { body } = await request(app).get('/public/info').expect(200);
			expect(body.data).toEqual({ ok: true });
			await request(app).get('/rest/public/info').expect(404);
		});

		it('should mount default controller at root path', async () => {
			const { body } = await request(app).get('/ping').expect(200);
			expect(body.data).toEqual({ ok: true });
		});
	});

	describe('Static routers', () => {
		@RootLevelController('/bots.v2')
		// @ts-expect-error tsc complains about unused class
		class StaticRouterController {
			static routers: StaticRouterMetadata[] = [
				{ path: '/', router: express.Router(), skipAuth: true, allowBots: true },
			];
		}

		it('should let bots through on every path under a static router with allowBots', () => {
			const patterns = AbstractServer.botAllowedPaths.map((pattern) => new RegExp(`^${pattern}$`));
			const allowed = (path: string) => patterns.some((pattern) => pattern.test(path));

			expect(allowed('/bots.v2')).toBe(true);
			expect(allowed('/bots.v2/Groups')).toBe(true);
			expect(allowed('/bots.v2/Groups/1')).toBe(true);
			expect(allowed('/botsXv2/Groups')).toBe(false);
			expect(allowed('/bots.v2x')).toBe(false);
		});
	});

	describe('Root paths', () => {
		@RootLevelController('/root-paths')
		// @ts-expect-error tsc complains about unused class
		class RootPathsController {
			static routers: StaticRouterMetadata[] = [
				{ path: '/static', router: express.Router(), skipAuth: true },
			];

			@Get('/:id', { skipAuth: true })
			read() {
				return { ok: true };
			}
		}

		it('returns the paths of the root-level controllers on the surface', () => {
			const rootPaths = new ControllerRegistry(
				license,
				authService,
				globalConfig,
				metadata,
				lastActiveAtService,
				new RateLimitService(),
				eventService,
			).activate(mock<express.Application>());

			expect(rootPaths.filter((path) => path.startsWith('/root-paths'))).toEqual([
				'/root-paths/static',
				'/root-paths/:id',
			]);
			expect(rootPaths).toEqual(expect.arrayContaining(['/public/info', '/ping']));
			// Every entry is a root path, so REST and apps controllers are left out.
			expect(rootPaths.filter((path) => /^\/(rest|apps-only)\b|^[^/]/.test(path))).toEqual([]);
		});
	});

	describe('internal API invocation event', () => {
		@RestController('/test')
		// @ts-expect-error tsc complains about unused class
		class TestController {
			@Get('/:widgetId')
			widget(_req: express.Request, _res: express.Response, @Param('widgetId') widgetId: string) {
				return { widgetId };
			}

			@Get('/open/:widgetId', { skipAuth: true })
			open(_req: express.Request, _res: express.Response, @Param('widgetId') widgetId: string) {
				return { widgetId };
			}
		}

		beforeEach(() => {
			authMiddleware.mockImplementation(async (req, _res, next) => {
				req.user = { id: 'user-1' };
				next();
			});
			lastActiveAtService.middleware.mockImplementation(async (_req, _res, next) => next());
		});

		it('should emit the route and client of an editor call', async () => {
			await request(app)
				.get('/rest/test/widget-1')
				.set(N8N_CLIENT_HEADER, N8N_CLIENT_EDITOR_UI)
				.expect(200);

			await vi.waitFor(() => {
				expect(eventService.emit).toHaveBeenCalledWith('internal-api-invoked', {
					route: 'GET /rest/test/{widgetId}',
					client: 'editor_ui',
				});
			});
		});

		it.each([
			{ description: 'without the client header', headers: {} },
			{ description: 'from another n8n client', headers: { [N8N_CLIENT_HEADER]: 'n8n-cli' } },
		])('should count a call $description as other', async ({ headers }) => {
			await request(app).get('/rest/test/widget-1').set(headers).expect(200);

			await vi.waitFor(() => {
				expect(eventService.emit).toHaveBeenCalledWith(
					'internal-api-invoked',
					expect.objectContaining({ client: 'other' }),
				);
			});
		});

		it('should name calls with different ids by one route template', async () => {
			await request(app).get('/rest/test/widget-1').expect(200);
			await request(app).get('/rest/test/widget-2').expect(200);

			await vi.waitFor(() => {
				expect(eventService.emit).toHaveBeenCalledTimes(2);
			});
			expect(eventService.emit).toHaveBeenNthCalledWith(
				1,
				'internal-api-invoked',
				expect.objectContaining({ route: 'GET /rest/test/{widgetId}' }),
			);
			expect(eventService.emit).toHaveBeenNthCalledWith(
				2,
				'internal-api-invoked',
				expect.objectContaining({ route: 'GET /rest/test/{widgetId}' }),
			);
		});

		it('should not emit for a call without an authenticated user', async () => {
			authMiddleware.mockImplementation(async (_req, _res, next) => next());

			await request(app).get('/rest/test/widget-1').expect(200);

			expect(eventService.emit).not.toHaveBeenCalled();
		});

		it('should not emit for a route that skips auth', async () => {
			await request(app).get('/rest/test/open/widget-1').expect(200);

			expect(eventService.emit).not.toHaveBeenCalled();
		});
	});
});
