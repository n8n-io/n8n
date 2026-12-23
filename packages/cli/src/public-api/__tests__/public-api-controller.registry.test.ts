import { ListTagsQueryDto, publicApiUploadedFileSchema, Z } from '@n8n/api-types';
import { LicenseState, type Logger } from '@n8n/backend-common';
import type { EventService } from '@n8n/backend-services';
import type { AuthStrategyRegistry } from '@n8n/backend-services/auth';
import { UNLIMITED_LICENSE_QUOTA } from '@n8n/constants';
import type { AuthenticatedRequest, User } from '@n8n/db';
import {
	ApiHidden,
	ApiKeyScope,
	ApiResponse,
	Body,
	ControllerRegistryMetadata,
	Deprecated,
	EnabledWhen,
	Get,
	Middleware,
	Param,
	Post,
	ProjectScope,
	Query,
	RequiresUserQuota,
	StreamJsonResponse,
} from '@n8n/decorators';
import type { Controller, MultipartUploadLimits } from '@n8n/decorators';
import { Container, Service } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import cookieParser from 'cookie-parser';
import express from 'express';
import { Readable } from 'node:stream';
import request from 'supertest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import { NotFoundError } from '@n8n/errors';
import { userHasScopes } from '@/permissions.ee/check-access';
import {
	markPublicApiController,
	OptionalWidgetBodyDto,
	WidgetBodyDto,
} from '@/public-api/__tests__/public-api-controller-test-utils';
import type { IdempotencyKeyService } from '@/public-api/idempotency-key.service';
import { PublicApiControllerRegistry } from '@/public-api/public-api-controller.registry';
import type { PublicApiRateLimitService } from '@/public-api/public-api-rate-limit.service';
import type { LastActiveAtService } from '@/services/last-active-at.service';

vi.mock('@/permissions.ee/check-access', () => ({ userHasScopes: vi.fn() }));

describe('PublicApiControllerRegistry', () => {
	const authStrategyRegistry = mock<AuthStrategyRegistry>();
	const lastActiveAtService = mock<LastActiveAtService>();
	const eventService = mock<EventService>();
	const idempotencyKeyService = mock<IdempotencyKeyService>();
	const logger = mock<Logger>();
	const authenticatedUser = mock<User>({ id: 'user-1', kind: 'person' });

	function activate(): express.Express {
		const app = express();
		app.use(express.json());
		// mirrors the app-wide cookie parser, which the session cookie strategy reads
		app.use(cookieParser());
		// mirrors the app-wide bodyParser, which defaults an absent body to `{}`
		app.use((req, _res, next) => {
			req.body ??= {};
			next();
		});
		const router = express.Router({ mergeParams: true });
		new PublicApiControllerRegistry(
			Container.get(ControllerRegistryMetadata),
			authStrategyRegistry,
			lastActiveAtService,
			eventService,
			mock<PublicApiRateLimitService>({ createRouteLimiters: () => [] }),
			idempotencyKeyService,
			logger,
		).activate(router, 'v1');
		// mirrors the production mount, `apiController.use('/api/v1', ..., controllerRouter)`
		app.use('/api/v1', router);
		return app;
	}

	beforeEach(() => {
		vi.resetAllMocks();
		logger.scoped.mockReturnThis();
		// mirrors the real strategies, which set `req.user` on success
		authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
			req.user = authenticatedUser;
			return { authenticated: true };
		});
		lastActiveAtService.updateLastActiveIfStale.mockResolvedValue(undefined);
		Container.set(ControllerRegistryMetadata, new ControllerRegistryMetadata());
	});

	it('answers 405 for a known path that no controller serves with the method', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const app = activate();

		await request(app).put('/api/v1/widgets').expect(405, { message: 'PUT method not allowed' });
		await request(app).get('/api/v1/widgets').expect(200, { ok: true });
	});

	it('answers 405 for a nested path with an ID that no controller serves with the method', async () => {
		@Service()
		class PartsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(PartsPublicController as Controller, '/widgets/:widgetId/parts');

		const app = activate();

		await request(app)
			.put('/api/v1/widgets/w-1/parts')
			.expect(405, { message: 'PUT method not allowed' });
		await request(app).get('/api/v1/widgets/w-1/parts').expect(200, { ok: true });
	});

	it('lists every method the path serves in the Allow header of its 405 response', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			list() {
				return { ok: true };
			}

			@Post('/')
			@ApiResponse(201)
			create() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate()).put('/api/v1/widgets').expect(405).expect('Allow', 'GET, POST');
	});

	it('lists the methods of every route template that matches the URL in Allow', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/:widgetId/:versionId')
			@ApiResponse(200)
			version() {
				return { ok: true };
			}

			@Post('/:widgetId/archive')
			@ApiResponse(200)
			archive() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate())
			.put('/api/v1/widgets/w-1/archive')
			.expect(405)
			.expect('Allow', 'GET, POST');
	});

	it('rejects HEAD with 405 without running the GET handler, and omits HEAD from Allow', async () => {
		const handler = vi.fn(() => ({ ok: true }));

		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return handler();
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate()).head('/api/v1/widgets').expect(405).expect('Allow', 'GET');
		await request(activate()).head('/api/v1/WIDGETS').expect(405).expect('Allow', 'GET');
		expect(handler).not.toHaveBeenCalled();
	});

	it('emits the Deprecation header for a route marked @Deprecated', async () => {
		const since = new Date('2026-07-23T00:00:00Z');

		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@Deprecated({ since })
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const response = await request(activate()).get('/api/v1/widgets').expect(200);

		expect(response.headers.deprecation).toBe(`@${Math.floor(since.getTime() / 1000)}`);
	});

	it('emits the Deprecation header even when authentication fails', async () => {
		const since = new Date('2026-07-23T00:00:00Z');
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@Deprecated({ since })
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const response = await request(activate()).get('/api/v1/widgets').expect(401);

		expect(response.headers.deprecation).toBe(`@${Math.floor(since.getTime() / 1000)}`);
	});

	it('sets WWW-Authenticate on the 401 from the collected challenges, comma-separated', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		authStrategyRegistry.authenticate.mockResolvedValue({
			authenticated: false,
			challenges: ['Bearer resource_metadata="https://n8n.test/.well-known/x"', 'Basic'],
		});

		const response = await request(activate())
			.get('/api/v1/widgets')
			.expect(401, { message: 'Unauthorized' });

		expect(response.headers['www-authenticate']).toBe(
			'Bearer resource_metadata="https://n8n.test/.well-known/x", Basic',
		);
	});

	it('sends the 401 without WWW-Authenticate when no strategy offered a challenge', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		const response = await request(activate())
			.get('/api/v1/widgets')
			.expect(401, { message: 'Unauthorized' });

		expect(response.headers['www-authenticate']).toBeUndefined();
		// A request that carried no credential is anonymous, so nothing was rejected.
		expect(eventService.emit).not.toHaveBeenCalledWith('auth-request-rejected', expect.anything());
	});

	it('reports a 401 for an API key the strategies refused, by the route pattern', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/:widgetId')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		await request(activate())
			.get('/api/v1/widgets/12')
			.set('x-n8n-api-key', 'not-a-key')
			.expect(401, { message: 'Unauthorized' });

		expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
			method: 'GET',
			endpoint: '/v1/widgets/:widgetId',
			reason: 'api_key_invalid',
			statusCode: 401,
		});
	});

	it('reports a 401 for a bearer token the strategies refused as an invalid session', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		await request(activate())
			.get('/api/v1/widgets')
			.set('Authorization', 'Bearer not-a-token')
			.expect(401, { message: 'Unauthorized' });

		expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
			method: 'GET',
			endpoint: '/v1/widgets',
			reason: 'session_invalid',
			statusCode: 401,
		});
	});

	it('reports a 401 for a session cookie the strategies refused as an invalid session', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		await request(activate())
			.get('/api/v1/widgets')
			.set('Cookie', 'n8n-auth=not-a-jwt')
			.expect(401, { message: 'Unauthorized' });

		expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
			method: 'GET',
			endpoint: '/v1/widgets',
			reason: 'session_invalid',
			statusCode: 401,
		});
	});

	it('omits the Deprecation header when @Deprecated is absent', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const response = await request(activate()).get('/api/v1/widgets').expect(200);

		expect(response.headers.deprecation).toBeUndefined();
	});

	it('emits public-api-invoked with the full event body for an authenticated call', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/:widgetId')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate())
			.get('/api/v1/widgets/w-1')
			.set({ 'x-n8n-client': 'editor-ui', 'user-agent': 'n8n-cli/1.0' })
			.expect(200);

		// wait for the event to be emitted, since it happens after the response is sent
		await vi.waitFor(() =>
			expect(eventService.emit).toHaveBeenCalledWith('public-api-invoked', {
				userId: 'user-1',
				userKind: 'person',
				route: 'GET /widgets/{widgetId}',
				result: '2xx',
				apiVersion: 'v1',
				userAgent: 'n8n-cli/1.0',
				client: 'editor_ui',
			}),
		);
	});

	it.each(['service', 'person'] as const)(
		'emits public-api-invoked with the kind of a %s caller',
		async (kind) => {
			authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
				req.user = mock<User>({ id: 'user-1', kind });
				return { authenticated: true };
			});

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				method() {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			await request(activate()).get('/api/v1/widgets').expect(200);

			// wait for the event to be emitted, since it happens after the response is sent
			await vi.waitFor(() =>
				expect(eventService.emit).toHaveBeenCalledWith(
					'public-api-invoked',
					expect.objectContaining({ userId: 'user-1', userKind: kind }),
				),
			);
		},
	);

	it('serves an authenticated call that names no user and emits no public-api-invoked', async () => {
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: true });

		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate()).get('/api/v1/widgets').expect(200);

		expect(
			eventService.emit.mock.calls.filter(([event]) => event === 'public-api-invoked'),
		).toHaveLength(0);
	});

	it('names a route by its template, so two ids share one route name', async () => {
		@Service()
		class WidgetsPublicController {
			@Get('/:widgetId')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const app = activate();
		await request(app).get('/api/v1/widgets/w-1').expect(200);
		await request(app).get('/api/v1/widgets/w-2').expect(200);

		const routeMatcher = expect.objectContaining({ route: 'GET /widgets/{widgetId}' });
		await vi.waitFor(() =>
			expect(
				eventService.emit.mock.calls.filter(([event]) => event === 'public-api-invoked'),
			).toEqual([
				['public-api-invoked', routeMatcher],
				['public-api-invoked', routeMatcher],
			]),
		);
	});

	it('does not emit public-api-invoked for a call that fails authentication', async () => {
		authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });

		@Service()
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {
				return { ok: true };
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		await request(activate()).get('/api/v1/widgets').expect(401);

		expect(
			eventService.emit.mock.calls.filter(([event]) => event === 'public-api-invoked'),
		).toHaveLength(0);
	});

	describe('success response without a DTO', () => {
		it('sends an empty body without a content-type when the handler returns nothing', async () => {
			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(201)
				create() {}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).post('/api/v1/widgets').expect(201);

			expect(response.text).toBe('');
			expect(response.headers['content-type']).toBeUndefined();
		});
	});

	describe('streamed JSON response', () => {
		class StreamedWidgetDto extends Z.class({
			name: z.string(),
			data: z.custom<Record<string, unknown>>(
				(value) => typeof value === 'object' && value !== null,
			),
		}) {}

		it('sends the DTO output as chunked JSON and replaces a circular reference', async () => {
			const data: Record<string, unknown> = { rows: [1, 2] };
			data.self = data;

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, StreamedWidgetDto)
				@StreamJsonResponse()
				list() {
					return { name: 'widget', data, internal: 'secret' };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(200);

			expect(response.text).toBe(
				'{"name":"widget","data":{"rows":[1,2],"self":"[Circular Reference]"}}',
			);
			expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
			expect(response.headers['transfer-encoding']).toBe('chunked');
		});
	});

	describe('validation failures', () => {
		class WidgetValidationDto extends Z.class({
			name: z.string(),
			active: z.undefined({ error: 'is read-only' }).optional(),
		}) {}

		it('returns the formatted message as a 400', async () => {
			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(200)
				create(_req: express.Request, _res: express.Response, @Body _body: WidgetValidationDto) {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.send({ name: 'w', active: false })
				.expect(400);

			expect(response.body.message).toBe('request/body/active is read-only');
		});

		it('rejects a negative query limit with a 400', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				list(_req: express.Request, _res: express.Response, @Query _query: ListTagsQueryDto) {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets?limit=-1').expect(400);

			expect(response.body.message).toBe(
				'request/query/limit Param `limit` must be a non-negative integer',
			);
		});
	});

	describe('path parameter validation', () => {
		const widgetIdSchema = z.string().regex(/^(?!0+$)\d+$/, 'must be a positive integer');

		function registerValidatedRoute() {
			@Service()
			class WidgetsPublicController {
				@Get('/:widgetId')
				@ApiResponse(200)
				get(
					_req: express.Request,
					_res: express.Response,
					@Param('widgetId', widgetIdSchema) widgetId: string,
				) {
					return { widgetId };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		}

		it('rejects a value that fails its schema with a 400 naming the parameter', async () => {
			registerValidatedRoute();

			const response = await request(activate()).get('/api/v1/widgets/abc').expect(400);

			expect(response.body.message).toBe('request/params/widgetId must be a positive integer');
		});

		it('hands a passing value to the handler as a string', async () => {
			registerValidatedRoute();

			const response = await request(activate()).get('/api/v1/widgets/12').expect(200);

			expect(response.body).toEqual({ widgetId: '12' });
		});

		it('hands the raw value through when the @Param declares no schema', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/:widgetId')
				@ApiResponse(200)
				get(_req: express.Request, _res: express.Response, @Param('widgetId') widgetId: string) {
					return { widgetId };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets/abc').expect(200);

			expect(response.body).toEqual({ widgetId: 'abc' });
		});
	});

	describe('path parameter validation order', () => {
		const widgetIdSchema = z.string().regex(/^(?!0+$)\d+$/, 'must be a positive integer');

		function registerScopedRoute() {
			@Service()
			class ScopedWidgetsPublicController {
				@Get('/:widgetId')
				@ProjectScope('workflow:read')
				@ApiResponse(200)
				get(
					_req: express.Request,
					_res: express.Response,
					@Param('widgetId', widgetIdSchema) widgetId: string,
				) {
					return { widgetId };
				}
			}
			markPublicApiController(ScopedWidgetsPublicController as Controller, '/widgets');
		}

		it('rejects a malformed parameter with 400 before the scope check looks it up', async () => {
			// A scope check resolves access by looking the id up, and reports an id it cannot find as
			// a 404. Validation runs first, so the status does not depend on the caller's access.
			vi.mocked(userHasScopes).mockRejectedValue(new NotFoundError('Widget not found'));
			registerScopedRoute();

			const response = await request(activate()).get('/api/v1/widgets/abc').expect(400);

			expect(response.body.message).toBe('request/params/widgetId must be a positive integer');
			expect(userHasScopes).not.toHaveBeenCalled();
		});

		it('runs the scope check once the parameter is valid', async () => {
			vi.mocked(userHasScopes).mockRejectedValue(new NotFoundError('Widget not found'));
			registerScopedRoute();

			await request(activate()).get('/api/v1/widgets/12').expect(404);

			expect(userHasScopes).toHaveBeenCalled();
		});

		it('refuses a valid parameter when the scope check denies access', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(false);
			registerScopedRoute();

			await request(activate()).get('/api/v1/widgets/12').expect(403);

			expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
				user: authenticatedUser,
				method: 'GET',
				endpoint: '/v1/widgets/:widgetId',
				reason: 'scope',
				statusCode: 403,
			});
		});

		it('names the login of a service account when the scope check denies access', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(false);
			authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
				req.user = authenticatedUser;
				req.ctx = {
					security: mock<SecurityContext>({
						subIdentityId: 'token-1',
						subjectClaim: { sourceId: 'source-1', issuer: 'https://idp.example', subject: 'bot' },
					}),
				};
				return { authenticated: true };
			});
			registerScopedRoute();

			await request(activate()).get('/api/v1/widgets/12').expect(403);

			expect(eventService.emit).toHaveBeenCalledWith(
				'auth-request-rejected',
				expect.objectContaining({
					reason: 'scope',
					statusCode: 403,
					loginId: 'token-1',
					loginSourceId: 'source-1',
				}),
			);
		});

		it('leaves the login out of the event when the request has no security context', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(false);
			registerScopedRoute();

			await request(activate()).get('/api/v1/widgets/12').expect(403);

			const rejected = eventService.emit.mock.calls.find(
				([name]) => name === 'auth-request-rejected',
			);
			expect(rejected).toBeDefined();
			expect(rejected?.[1]).not.toHaveProperty('loginId');
			expect(rejected?.[1]).not.toHaveProperty('loginSourceId');
		});

		it('hands the parsed value to the handler when the scope check passes', async () => {
			vi.mocked(userHasScopes).mockResolvedValue(true);
			registerScopedRoute();

			const response = await request(activate()).get('/api/v1/widgets/12').expect(200);

			expect(response.body).toEqual({ widgetId: '12' });
		});

		it('keeps 401 ahead of parameter validation for an unauthenticated caller', async () => {
			authStrategyRegistry.authenticate.mockResolvedValue({ authenticated: false, challenges: [] });
			registerScopedRoute();

			await request(activate()).get('/api/v1/widgets/abc').expect(401);
		});
	});

	describe('request media type', () => {
		const namesNoMediaType: Array<[string, string | undefined]> = [
			['a request with no Content-Type', undefined],
			['a request with an empty Content-Type', ''],
			['a request with a whitespace Content-Type', ' '],
		];

		function postWithContentType(header: string | undefined, path: string) {
			const pending = request(activate()).post(`/api/v1/widgets/${path}`);

			return header === undefined ? pending : pending.set('Content-Type', header);
		}

		class PackageBodyDto extends Z.class(
			{ package: publicApiUploadedFileSchema, conflictPolicy: z.string() },
			{ strict: true },
		) {}

		function registerWidgetsController() {
			@Service()
			class WidgetsPublicController {
				@Post('/required')
				@ApiResponse(200)
				required(_req: unknown, _res: unknown, @Body body: WidgetBodyDto) {
					return body;
				}

				@Post('/optional')
				@ApiResponse(200)
				optional(_req: unknown, _res: unknown, @Body body: OptionalWidgetBodyDto) {
					return body;
				}

				@Post('/required-optional')
				@ApiResponse(200)
				requiredOptional(
					_req: unknown,
					_res: unknown,
					@Body({ required: true }) body: OptionalWidgetBodyDto,
				) {
					return body;
				}

				@Post('/upload')
				@ApiResponse(200)
				upload(
					_req: unknown,
					_res: unknown,
					@Body({ mediaType: 'multipart/form-data', uploadLimits: () => ({}) })
					body: PackageBodyDto,
				) {
					return { conflictPolicy: body.conflictPolicy, size: body.package.size };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		}

		beforeEach(() => {
			registerWidgetsController();
		});

		it('accepts application/json', async () => {
			await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', 'application/json')
				.send({ name: 'a' })
				.expect(200);
		});

		it('parses the body with abortEarly so that parsing stops at the first issue', async () => {
			const safeParse = vi.spyOn(WidgetBodyDto, 'safeParse');

			await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', 'application/json')
				.send({ name: 'a' })
				.expect(200);

			expect(safeParse).toHaveBeenCalledWith(
				{ name: 'a' },
				expect.objectContaining({ abortEarly: true }),
			);
			safeParse.mockRestore();
		});

		it('accepts application/json with parameters', async () => {
			await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', 'application/json; charset=utf-8')
				.send({ name: 'a' })
				.expect(200);
		});

		it.each([
			['application/x-www-form-urlencoded', 'application/x-www-form-urlencoded'],
			['application/xml', 'application/xml'],
			['text/plain', 'text/plain'],
			['application/octet-stream', 'application/octet-stream'],
			['text/PlAiN; charset=UTF-8', 'text/plain; charset=utf-8'],
			['multipart/form-data; boundary=XYZ', 'multipart/form-data'],
		])('rejects %s with 415', async (sent, reported) => {
			const response = await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', sent)
				.send('a')
				.expect(415);

			expect(response.body.message).toBe(`unsupported media type ${reported}`);
		});

		it('rejects a non-JSON media type when no body follows', async () => {
			const response = await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', 'application/x-www-form-urlencoded')
				.expect(415);

			expect(response.body.message).toBe(
				'unsupported media type application/x-www-form-urlencoded',
			);
		});

		it.each(namesNoMediaType)(
			'accepts %s when every body field is optional',
			async (_label, header) => {
				await postWithContentType(header, 'optional').expect(200);
			},
		);

		it.each(namesNoMediaType)('rejects %s when the body is required', async (_label, header) => {
			const response = await postWithContentType(header, 'required').expect(415);

			expect(response.body.message).toBe('unsupported media type undefined');
		});

		it.each(namesNoMediaType)(
			'rejects %s when @Body({ required: true }) overrides an otherwise-optional DTO',
			async (_label, header) => {
				const response = await postWithContentType(header, 'required-optional').expect(415);

				expect(response.body.message).toBe('unsupported media type undefined');
			},
		);

		it('accepts application/json with an empty object when @Body({ required: true }) is set', async () => {
			await request(activate())
				.post('/api/v1/widgets/required-optional')
				.set('Content-Type', 'application/json')
				.send({})
				.expect(200);
		});

		it('accepts application/json carrying an unrelated parameter', async () => {
			await request(activate())
				.post('/api/v1/widgets/required')
				.set('Content-Type', 'application/json; Foo=BAR')
				.send({ name: 'a' })
				.expect(200);
		});

		describe('multipart request bodies', () => {
			it('parses a multipart body, merging the uploaded file with text fields', async () => {
				const response = await request(activate())
					.post('/api/v1/widgets/upload')
					.field('conflictPolicy', 'new-version')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(200);

				expect(response.body).toEqual({ conflictPolicy: 'new-version', size: 5 });
			});

			it('rejects a JSON body with 415 for a multipart-only route', async () => {
				const response = await request(activate())
					.post('/api/v1/widgets/upload')
					.set('Content-Type', 'application/json')
					.send({ conflictPolicy: 'new-version' })
					.expect(415);

				expect(response.body.message).toBe('unsupported media type application/json');
			});

			it('rejects a request missing the required file with 400', async () => {
				const response = await request(activate())
					.post('/api/v1/widgets/upload')
					.field('conflictPolicy', 'new-version')
					.expect(400);

				expect(response.body.message).toBe("request/body must have required property 'package'");
			});

			it('rejects an unknown form field with 400', async () => {
				const response = await request(activate())
					.post('/api/v1/widgets/upload')
					.field('conflictPolicy', 'new-version')
					.field('evil', 'x')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(400);

				expect(response.body.message).toBe('Unexpected form field "evil"');
			});

			function registerUploadLimitedRoute(uploadLimits: () => MultipartUploadLimits) {
				@Service()
				class WidgetsUploadLimitedPublicController {
					@Post('/upload-limited')
					@ApiResponse(200)
					method(
						_req: unknown,
						_res: unknown,
						@Body({ mediaType: 'multipart/form-data', uploadLimits }) body: PackageBodyDto,
					) {
						return { conflictPolicy: body.conflictPolicy, size: body.package.size };
					}
				}
				markPublicApiController(WidgetsUploadLimitedPublicController as Controller, '/widgets');
			}

			it('rejects an oversized file with 413', async () => {
				registerUploadLimitedRoute(() => ({ fileSize: 2 }));

				const response = await request(activate())
					.post('/api/v1/widgets/upload-limited')
					.field('conflictPolicy', 'new-version')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(413);

				expect(response.body.message).toBe('File too large');
			});

			it('keeps 401 ahead of multipart parsing for an unauthenticated caller', async () => {
				authStrategyRegistry.authenticate.mockResolvedValue({
					authenticated: false,
					challenges: [],
				});
				registerUploadLimitedRoute(() => ({ fileSize: 2 }));

				// The file is bigger than the configured limit; a 413 here would mean the body was
				// parsed before authentication ran.
				await request(activate())
					.post('/api/v1/widgets/upload-limited')
					.field('conflictPolicy', 'new-version')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(401);
			});

			it('keeps the scope check ahead of multipart parsing', async () => {
				authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
					req.user = authenticatedUser;
					req.tokenGrant = {
						scopes: [],
						apiKeyScopes: [],
						apiKeyId: 'key-1',
						subject: authenticatedUser,
					};
					return { authenticated: true };
				});

				@Service()
				class WidgetsUploadScopedPublicController {
					@Post('/upload-scoped')
					@ApiResponse(200)
					@ApiKeyScope('workflow:import')
					method(
						_req: unknown,
						_res: unknown,
						@Body({ mediaType: 'multipart/form-data', uploadLimits: () => ({ fileSize: 2 }) })
						body: PackageBodyDto,
					) {
						return body;
					}
				}
				markPublicApiController(WidgetsUploadScopedPublicController as Controller, '/widgets');

				// Same oversized file as above: a 413 here would mean the body was parsed before the
				// scope check ran.
				const response = await request(activate())
					.post('/api/v1/widgets/upload-scoped')
					.field('conflictPolicy', 'new-version')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(403);

				expect(response.body).toEqual({ message: 'Forbidden' });
				expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
					user: authenticatedUser,
					apiKeyId: 'key-1',
					method: 'POST',
					endpoint: '/v1/widgets/upload-scoped',
					reason: 'scope',
					statusCode: 403,
				});
			});

			it('hands the parsed body to a controller middleware, not only to the handler', async () => {
				const middlewareSaw: unknown[] = [];

				@Service()
				class WidgetsUploadMiddlewarePublicController {
					@Middleware()
					capture(req: express.Request, _res: express.Response, next: express.NextFunction) {
						middlewareSaw.push(req.body);
						next();
					}

					@Post('/upload-middleware')
					@ApiResponse(200)
					method(
						_req: unknown,
						_res: unknown,
						@Body({ mediaType: 'multipart/form-data', uploadLimits: () => ({}) })
						body: PackageBodyDto,
					) {
						return { ok: true, size: body.package.size };
					}
				}
				markPublicApiController(WidgetsUploadMiddlewarePublicController as Controller, '/widgets');

				await request(activate())
					.post('/api/v1/widgets/upload-middleware')
					.field('conflictPolicy', 'new-version')
					.attach('package', Buffer.from('hello'), 'export.n8np')
					.expect(200);

				expect(middlewareSaw).toHaveLength(1);
				expect(middlewareSaw[0]).toMatchObject({ conflictPolicy: 'new-version' });
			});
		});
	});

	describe('@RequiresUserQuota', () => {
		const licenseState = mock<LicenseState>();

		beforeEach(() => {
			Container.set(LicenseState, licenseState);
		});

		function registerGatedRoute() {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				@RequiresUserQuota()
				method() {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		}

		it('runs the handler when the instance is within its users quota', async () => {
			licenseState.getMaxUsers.mockReturnValue(UNLIMITED_LICENSE_QUOTA);
			registerGatedRoute();

			const response = await request(activate()).get('/api/v1/widgets').expect(200);

			expect(response.body).toEqual({ ok: true });
		});

		it('returns 403 with the legacy license message when over quota, without running the handler', async () => {
			licenseState.getMaxUsers.mockReturnValue(5);
			const handler = vi.fn(() => ({ ok: true }));

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				@RequiresUserQuota()
				method() {
					return handler();
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(403);

			expect(response.body).toEqual({
				message: '/users path can only be used with a valid license. See https://n8n.io/pricing/',
			});
			expect(handler).not.toHaveBeenCalled();
			expect(eventService.emit).toHaveBeenCalledWith('auth-request-rejected', {
				user: authenticatedUser,
				method: 'GET',
				endpoint: '/v1/widgets',
				reason: 'quota',
				statusCode: 403,
			});
		});

		it('leaves a route without the decorator unaffected when over quota', async () => {
			licenseState.getMaxUsers.mockReturnValue(5);

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				method() {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(200);

			expect(response.body).toEqual({ ok: true });
		});

		it('returns the scope Forbidden response when both @ApiKeyScope and @RequiresUserQuota fail', async () => {
			licenseState.getMaxUsers.mockReturnValue(5);
			authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
				req.user = authenticatedUser;
				req.tokenGrant = {
					scopes: [],
					apiKeyScopes: ['workflow:read'],
					subject: authenticatedUser,
				};
				return { authenticated: true };
			});

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				@ApiKeyScope('workflow:create')
				@RequiresUserQuota()
				method() {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(403);

			expect(response.body).toEqual({ message: 'Forbidden' });
		});
	});

	describe('@EnabledWhen', () => {
		function registerConditionalRoute(
			isEnabled: () => boolean,
			handler = vi.fn(() => ({ ok: true })),
		) {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				@ApiKeyScope('workflow:create')
				@EnabledWhen(isEnabled)
				method() {
					return handler();
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');
		}

		it('answers 404 like an unknown path, before auth and the handler, when the condition is false', async () => {
			const handler = vi.fn(() => ({ ok: true }));
			registerConditionalRoute(() => false, handler);

			await request(activate()).get('/api/v1/widgets').expect(404, { message: 'not found' });

			expect(authStrategyRegistry.authenticate).not.toHaveBeenCalled();
			expect(handler).not.toHaveBeenCalled();
		});

		it('reads the condition on each request', async () => {
			let enabled = false;
			registerConditionalRoute(() => enabled);
			authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
				req.user = authenticatedUser;
				req.tokenGrant = {
					scopes: [],
					apiKeyScopes: ['workflow:create'],
					subject: authenticatedUser,
				};
				return { authenticated: true };
			});
			const app = activate();

			await request(app).get('/api/v1/widgets').expect(404);
			enabled = true;
			await request(app).get('/api/v1/widgets').expect(200, { ok: true });
		});
	});

	describe('@ApiHidden', () => {
		it('serves a route marked @ApiHidden and still checks its API key scope', async () => {
			const grantApiKeyScopes = (
				apiKeyScopes: NonNullable<AuthenticatedRequest['tokenGrant']>['apiKeyScopes'],
			) =>
				authStrategyRegistry.authenticate.mockImplementation(async (req: AuthenticatedRequest) => {
					req.user = authenticatedUser;
					req.tokenGrant = {
						scopes: [],
						apiKeyScopes,
						subject: authenticatedUser,
					};
					return { authenticated: true };
				});

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200)
				@ApiKeyScope('workflow:create')
				@ApiHidden()
				method() {
					return { ok: true };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');
			const app = activate();

			grantApiKeyScopes(['workflow:create']);
			await request(app).get('/api/v1/widgets').expect(200, { ok: true });

			grantApiKeyScopes(['workflow:read']);
			await request(app).get('/api/v1/widgets').expect(403, { message: 'Forbidden' });
		});
	});

	describe('binary response bodies', () => {
		// supertest buffers only text and JSON bodies by default
		const readBinaryBody = (
			res: request.Response,
			callback: (error: Error | null, body: Buffer) => void,
		) => {
			const chunks: Buffer[] = [];
			res.on('data', (chunk: Buffer) => chunks.push(chunk));
			res.on('end', () => callback(null, Buffer.concat(chunks)));
		};

		it('sends the body the method returns, with the declared status, media type and headers', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(202, {
					mediaType: 'application/gzip',
					headers: { 'X-Example': { description: 'Example header.' } },
				})
				async method() {
					return { body: Buffer.from([1, 2, 3]), headers: { 'X-Example': '1' } };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.get('/api/v1/widgets')
				.buffer(true)
				.parse(readBinaryBody)
				.expect(202);

			expect(response.headers['content-type']).toBe('application/gzip');
			expect(response.headers['x-example']).toBe('1');
			expect(response.body).toEqual(Buffer.from([1, 2, 3]));
		});

		it('streams a returned stream', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				async method() {
					return { body: Readable.from([Buffer.from('ab'), Buffer.from('cd')]) };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.get('/api/v1/widgets')
				.buffer(true)
				.parse(readBinaryBody)
				.expect(200);

			expect(response.body.toString()).toBe('abcd');
		});

		it('matches a declared header name case-insensitively', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, {
					mediaType: 'application/gzip',
					headers: { 'X-Example': { description: 'Example header.' } },
				})
				async method() {
					return { body: Buffer.from('x'), headers: { 'x-example': '1' } };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.get('/api/v1/widgets')
				.buffer(true)
				.parse(readBinaryBody)
				.expect(200);

			expect(response.headers['x-example']).toBe('1');
		});

		it('keeps the declared media type when a result header tries to replace it', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				async method() {
					return { body: Buffer.from('x'), headers: { 'Content-Type': 'text/plain' } };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.get('/api/v1/widgets')
				.buffer(true)
				.parse(readBinaryBody)
				.expect(200);

			expect(response.headers['content-type']).toBe('application/gzip');
		});

		it('fails with 500 when the method returns no binary body', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				async method() {}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(500);

			expect(response.headers['content-type']).toMatch(/application\/json/);
			expect(response.body.message).toBe('Internal server error');
		});

		it('fails with 500 when a declared header is missing from the result', async () => {
			@Service()
			class WidgetsBinaryHeaderPublicController {
				@Get('/')
				@ApiResponse(200, {
					mediaType: 'application/gzip',
					headers: { 'X-Required': { description: 'Must be set.' } },
				})
				async method() {
					return { body: Buffer.from('x') };
				}
			}
			markPublicApiController(WidgetsBinaryHeaderPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(500);

			expect(response.headers['content-type']).toMatch(/application\/json/);
			expect(response.body.message).toBe('Internal server error');
		});

		it('sends a clean JSON error when the method throws before the body starts', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				async method() {
					throw new NotFoundError('missing');
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(404);

			expect(response.headers['content-type']).toMatch(/application\/json/);
			expect(response.body.message).toBe('missing');
		});

		it('sends a clean JSON error when a stream fails before its first chunk', async () => {
			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, {
					mediaType: 'application/gzip',
					headers: { 'X-Example': { description: 'Example header.' } },
				})
				async method() {
					const failing = new Readable({
						read() {
							this.destroy(new NotFoundError('missing'));
						},
					});
					return { body: failing, headers: { 'X-Example': '1' } };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(404);

			expect(response.headers['content-type']).toMatch(/application\/json/);
			expect(response.headers['x-example']).toBeUndefined();
			expect(response.body.message).toBe('missing');
		});

		it('keeps headers set before the method on an error response', async () => {
			const since = new Date('2026-07-23T00:00:00Z');

			@Service()
			class WidgetsPublicController {
				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				@Deprecated({ since })
				async method() {
					throw new NotFoundError('missing');
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(404);

			expect(response.headers.deprecation).toBe(`@${Math.floor(since.getTime() / 1000)}`);
		});

		it('keeps a Content-Type set by earlier middleware on an error response', async () => {
			@Service()
			class WidgetsBinaryMiddlewarePublicController {
				@Middleware()
				label(_req: express.Request, res: express.Response, next: express.NextFunction) {
					res.setHeader('Content-Type', 'text/plain');
					next();
				}

				@Get('/')
				@ApiResponse(200, { mediaType: 'application/gzip' })
				async method() {
					throw new NotFoundError('missing');
				}
			}
			markPublicApiController(WidgetsBinaryMiddlewarePublicController as Controller, '/widgets');

			const response = await request(activate()).get('/api/v1/widgets').expect(404);

			expect(response.headers['content-type']).toMatch(/text\/plain/);
		});
	});

	describe('idempotency', () => {
		it('replays a stored response and does not run the handler', async () => {
			let calls = 0;
			idempotencyKeyService.claim.mockResolvedValue({
				outcome: 'replay',
				responseStatus: 200,
				responseBody: { id: 'cached' },
			});

			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(200)
				method() {
					calls += 1;
					return { id: 'new' };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(200);

			expect(response.body).toEqual({ id: 'cached' });
			expect(calls).toBe(0);
			expect(idempotencyKeyService.complete).not.toHaveBeenCalled();
		});

		it('stores a successful response and returns it', async () => {
			idempotencyKeyService.claim.mockResolvedValue({ outcome: 'claimed', id: 'row-1' });

			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(201)
				method() {
					return { id: 'new' };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(201);

			expect(response.body).toEqual({ id: 'new' });
			expect(idempotencyKeyService.complete).toHaveBeenCalledWith('row-1', 201, { id: 'new' });
			expect(idempotencyKeyService.release).not.toHaveBeenCalled();
		});

		it('stores an empty 201 and sends no body', async () => {
			idempotencyKeyService.claim.mockResolvedValue({ outcome: 'claimed', id: 'row-1' });

			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(201)
				method() {}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(201);

			expect(response.text).toBe('');
			expect(idempotencyKeyService.complete).toHaveBeenCalledWith('row-1', 201, null);
		});

		it('does not claim a key when controller middleware rejects the request', async () => {
			@Service()
			class WidgetsPublicController {
				@Middleware()
				reject(_req: express.Request, res: express.Response) {
					res.status(400).json({ message: 'nope' });
				}

				@Post('/')
				@ApiResponse(200)
				method() {
					return { id: 'new' };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(400);

			expect(response.body).toEqual({ message: 'nope' });
			expect(idempotencyKeyService.claim).not.toHaveBeenCalled();
		});

		it('releases the key when the handler fails', async () => {
			idempotencyKeyService.claim.mockResolvedValue({ outcome: 'claimed', id: 'row-1' });

			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(200)
				method() {
					throw new NotFoundError('missing');
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(404);

			expect(idempotencyKeyService.release).toHaveBeenCalledWith('row-1');
			expect(idempotencyKeyService.complete).not.toHaveBeenCalled();
		});

		it('releases the key when storing the response fails', async () => {
			idempotencyKeyService.claim.mockResolvedValue({ outcome: 'claimed', id: 'row-1' });
			idempotencyKeyService.complete.mockRejectedValue(new Error('db down'));

			@Service()
			class WidgetsPublicController {
				@Post('/')
				@ApiResponse(201)
				method() {
					return { id: 'new' };
				}
			}
			markPublicApiController(WidgetsPublicController as Controller, '/widgets');

			const response = await request(activate())
				.post('/api/v1/widgets')
				.set('Idempotency-Key', 'abc')
				.send({ name: 'A' })
				.expect(201);

			expect(response.body).toEqual({ id: 'new' });
			expect(idempotencyKeyService.release).toHaveBeenCalledWith('row-1');
		});
	});
});
