import {
	ApiDescription,
	ApiErrorResponse,
	ApiHidden,
	ApiKeyScope,
	ApiResponse,
	ApiSummary,
	ApiTags,
	Body,
	ControllerRegistryMetadata,
	Deprecated,
	Get,
	Param,
	Post,
	Query,
} from '@n8n/decorators';
import type { Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { UnexpectedError } from '@n8n/errors';
import { z } from 'zod';

import {
	markPublicApiController,
	OptionalWidgetBodyDto,
	WidgetArrayResponseDto,
	WidgetBodyDto,
	WidgetPaginationQueryDto,
	WidgetQueryDto,
	WidgetResponseDto,
} from '@/public-api/__tests__/public-api-controller-test-utils';

import { getDecoratorGeneratedOperations, getSharedResponseSchemas } from '../decorator-routes';

describe('getDecoratorGeneratedOperations', () => {
	beforeEach(() => {
		Container.set(ControllerRegistryMetadata, new ControllerRegistryMetadata());
	});

	it('includes tags when @ApiTags is present', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiTags(['Widgets', 'Beta'])
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.tags).toEqual(['Beta', 'Widgets']);
	});

	it('includes the summary when @ApiSummary is present', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiSummary('List widgets')
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.summary).toBe('List widgets');
	});

	it('includes the description when @ApiDescription is present', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiDescription('Returns a list of widgets.')
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.description).toBe('Returns a list of widgets.');
	});

	it('documents the required scope when @ApiKeyScope is present', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiKeyScope('workflow:read')
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config['x-required-scope']).toBe('workflow:read');
	});

	it('appends the required API key scope to the description', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiDescription('Returns a list of widgets.')
			@ApiKeyScope('workflow:read')
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.description).toBe(
			'Returns a list of widgets.\n\nRequires the `workflow:read` API key scope.',
		);
	});

	it('uses only the scope sentence as the description when @ApiDescription is absent', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiKeyScope('workflow:read')
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.description).toBe('Requires the `workflow:read` API key scope.');
	});

	it('states that one of the scopes is enough for an anyOf requirement', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiKeyScope({ anyOf: ['workflow:read', 'workflow:list'] })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.description).toBe(
			'Requires one of these API key scopes: `workflow:read`, `workflow:list`.',
		);
	});

	it('states that every scope is needed for an allOf requirement', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiKeyScope({ allOf: ['workflow:read', 'workflow:list'] })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.description).toBe(
			'Requires all of these API key scopes: `workflow:read`, `workflow:list`.',
		);
	});

	it('marks the operation deprecated when @Deprecated is present', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@Deprecated({ since: new Date('2026-07-23T00:00:00Z') })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.deprecated).toBe(true);
	});

	it('includes shared pagination parameters when the query DTO declares them', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method(@Query _query: WidgetPaginationQueryDto) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.parameters).toEqual([
			{ $ref: '../../../../shared/spec/parameters/limit.yml' },
		]);
	});

	it('includes request params, query, and body together when a route declares all three', () => {
		class WidgetsPublicController {
			@Post('/:id')
			@ApiResponse(201)
			method(@Param('id') _id: string, @Body _body: WidgetBodyDto, @Query _query: WidgetQueryDto) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		const params = operation.config.request?.params as z.AnyZodObject | undefined;
		expect(params?.shape).toHaveProperty('id');
		expect(operation.config.request?.query).toBeDefined();
		expect(operation.config.request?.body).toEqual({
			required: true,
			content: { 'application/json': { schema: WidgetBodyDto.schema } },
		});
	});

	it('publishes a @Param schema in place of the default bare string', () => {
		const widgetId = z
			.string()
			.regex(/^\d+$/)
			.openapi({ type: 'integer', minimum: 1, description: 'The ID of the widget.' });

		class WidgetsPublicController {
			@Get('/:widgetId')
			@ApiResponse(200)
			method(@Param('widgetId', widgetId) _widgetId: string) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		const params = operation.config.request?.params as z.AnyZodObject | undefined;
		expect(params?.shape.widgetId).toBe(widgetId);
	});

	it('falls back to a bare string for a @Param that declares no schema', () => {
		class WidgetsPublicController {
			@Get('/:widgetId')
			@ApiResponse(200)
			method(@Param('widgetId') _widgetId: string) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		const params = operation.config.request?.params as z.AnyZodObject | undefined;
		expect(params?.shape.widgetId).toBeInstanceOf(z.ZodString);
	});

	it('bare route: omits every optional field, but always adds success, auth, and rate-limit responses', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.tags).toBeUndefined();
		expect(operation.config.summary).toBeUndefined();
		expect(operation.config.description).toBeUndefined();
		expect(operation.config['x-required-scope']).toBeUndefined();
		expect(operation.config.parameters).toBeUndefined();
		expect(operation.config.request).toBeUndefined();
		expect(operation.config.deprecated).toBeUndefined();
		expect(operation.config.responses[415]).toBeUndefined();
		expect(operation.config.responses[200]).toEqual({ description: 'Operation successful.' });
		expect(operation.config.responses[401]).toEqual({
			$ref: '../../../../shared/spec/responses/unauthorized.yml',
		});
		expect(operation.config.responses[429]).toEqual({
			$ref: '../../../../shared/spec/responses/tooManyRequests.yml',
		});
		expect(Object.keys(operation.config).filter((key) => key.startsWith('x-'))).toEqual([]);
	});

	it('documents a bare-array response DTO as an array schema, not an object envelope', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200, WidgetArrayResponseDto)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		const response = operation.config.responses[200] as {
			content: { 'application/json': { schema: z.ZodTypeAny } };
		};
		const schema = response.content['application/json'].schema;
		expect(schema).toBeInstanceOf(z.ZodArray);
		expect(schema).toBe(WidgetArrayResponseDto.schema);
	});

	it('throws for an @ApiErrorResponse status with no shared response file mapped', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(418)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		expect(() => getDecoratorGeneratedOperations()).toThrow(UnexpectedError);
		expect(() => getDecoratorGeneratedOperations()).toThrow(/ApiErrorResponse\(418\)/);
	});

	it('leaves the request body optional when every field is optional', () => {
		class WidgetsPublicController {
			@Post('/')
			@ApiResponse(200)
			method(_req: unknown, _res: unknown, @Body _body: OptionalWidgetBodyDto) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.request?.body?.required).toBeUndefined();
	});

	it('documents a 415 for a route that takes a request body', () => {
		class WidgetsPublicController {
			@Post('/')
			@ApiResponse(200)
			method(_req: unknown, _res: unknown, @Body _body: WidgetBodyDto) {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[415]).toEqual({
			$ref: '../../../../shared/spec/responses/unsupportedMediaType.yml',
		});
	});

	it('documents a multipart body under its own content key, with 413, 415, and 500 responses', () => {
		class WidgetsPublicController {
			@Post('/')
			@ApiResponse(200)
			method(
				_req: unknown,
				_res: unknown,
				@Body({ mediaType: 'multipart/form-data', uploadLimits: () => ({}) }) body: WidgetBodyDto,
			) {
				return body;
			}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.request?.body?.content).toEqual({
			'multipart/form-data': { schema: WidgetBodyDto.schema },
		});
		expect(operation.config.responses[413]).toEqual({
			$ref: '../../../../shared/spec/responses/contentTooLarge.yml',
		});
		expect(operation.config.responses[415]).toEqual({
			$ref: '../../../../shared/spec/responses/unsupportedMediaType.yml',
		});
		// Multer's parsing errors can themselves 500 (an unmasked parse failure, or
		// LIMIT_UNEXPECTED_FILE) - see multipart.request-body.ts's `toPublicApiError`.
		expect(operation.config.responses[500]).toEqual({
			$ref: '../../../../shared/spec/responses/internalServerError.yml',
		});
	});

	it('refs the shared response file for an error status declared without a body DTO', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(409)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[409]).toEqual({
			$ref: '../../../../shared/spec/responses/conflict.yml',
		});
	});

	it('refs the shared locked response file for a declared 423', () => {
		class WidgetsPublicController {
			@Post('/')
			@ApiResponse(200)
			@ApiErrorResponse(423)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[423]).toEqual({
			$ref: '../../../../shared/spec/responses/locked.yml',
		});
	});

	it('inlines the body schema for an error status declared with a body DTO', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(409, { dto: WidgetResponseDto })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[409]).toEqual({
			description: 'Conflict',
			content: { 'application/json': { schema: WidgetResponseDto.schema } },
		});
	});

	it('uses the description given to @ApiErrorResponse over the shared default', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(409, {
				dto: WidgetResponseDto,
				description: 'Conflict, e.g. an open review blocks publication.',
			})
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		const response = operation.config.responses[409] as { description: string };
		expect(response.description).toBe('Conflict, e.g. an open review blocks publication.');
	});

	it('emits the given description with no $ref when no body DTO is given', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(404, { description: 'No widget with that ID.' })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[404]).toEqual({ description: 'No widget with that ID.' });
	});

	it('keeps an error body schema inline even when two routes share the DTO', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			@ApiErrorResponse(409, { dto: WidgetResponseDto })
			list() {}

			@Post('/')
			@ApiResponse(201)
			@ApiErrorResponse(409, { dto: WidgetResponseDto })
			create() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		expect(getSharedResponseSchemas().has(WidgetResponseDto)).toBe(false);
	});

	it('documents a binary success response', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200, {
				mediaType: 'application/gzip',
				description: 'An archive.',
				headers: {
					'X-Example': { description: 'A header.' },
				},
			})
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[200]).toEqual({
			description: 'An archive.',
			headers: {
				'X-Example': {
					description: 'A header.',
					required: true,
					schema: { type: 'string' },
				},
			},
			content: {
				'application/gzip': {
					schema: { type: 'string', format: 'binary' },
				},
			},
		});
	});

	it('defaults the binary response description to "Operation successful." and omits headers when none are declared', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200, { mediaType: 'application/gzip' })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.responses[200]).toEqual({
			description: 'Operation successful.',
			content: {
				'application/gzip': {
					schema: { type: 'string', format: 'binary' },
				},
			},
		});
	});

	it('does not include a binary route in getSharedResponseSchemas', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200, { mediaType: 'application/gzip' })
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		expect(getSharedResponseSchemas().size).toBe(0);
	});

	it('leaves out a route marked @ApiHidden', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200)
			list() {}

			@Post('/')
			@ApiResponse(201)
			@ApiHidden()
			create() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const operations = getDecoratorGeneratedOperations();

		expect(
			operations.map(({ method, pathKey, config }) => ({
				method,
				pathKey,
				operationId: config.operationId,
			})),
		).toEqual([{ method: 'get', pathKey: '/widgets', operationId: 'list' }]);
	});

	it('does not hoist a response DTO that only a hidden route reuses', () => {
		class WidgetsPublicController {
			@Get('/')
			@ApiResponse(200, WidgetResponseDto)
			list() {}

			@Post('/')
			@ApiResponse(201, WidgetResponseDto)
			@ApiHidden()
			create() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		expect(getSharedResponseSchemas().size).toBe(0);
	});

	it('documents Idempotency-Key on a non-idempotent POST', () => {
		class WidgetsPublicController {
			@Post('/')
			@ApiResponse(201)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();
		const parameters = operation.config.parameters ?? [];

		expect(parameters).toEqual(
			expect.arrayContaining([
				{
					$ref: '../../../../shared/spec/parameters/idempotencyKey.yml',
				},
			]),
		);
		expect(operation.config.responses[409]).toEqual({
			$ref: '../../../../shared/spec/responses/conflict.yml',
		});
		expect(operation.config.responses[422]).toEqual({
			$ref: '../../../../shared/spec/responses/unprocessableEntity.yml',
		});
	});

	it('omits Idempotency-Key on an idempotent POST', () => {
		class WidgetsPublicController {
			@Post('/:widgetId/activate')
			@ApiResponse(200)
			method() {}
		}
		markPublicApiController(WidgetsPublicController as Controller, '/widgets');

		const [operation] = getDecoratorGeneratedOperations();

		expect(operation.config.parameters).toBeUndefined();
		expect(operation.config.responses[409]).toBeUndefined();
		expect(operation.config.responses[422]).toBeUndefined();
	});
});
