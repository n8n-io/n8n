// Must run before importing any controller/DTO module — see zod-extend.ts
import './zod-extend';

// Side-effect import: populates ControllerRegistryMetadata with every @PublicApiController before
// resolvePublicApiRoutes()
import '../controllers';

import type { RouteConfig } from '@asteasolutions/zod-to-openapi';
import type { ApiKeyScopeRequirement, BinaryResponse, ResponseDtoClass } from '@n8n/decorators';
import { UnexpectedError } from '@n8n/errors';
import { z } from 'zod';

import { honorsIdempotencyKey } from '@/idempotency/idempotency-request';
import type { ResolvedPublicApiRoute } from '@/public-api/public-api-route-resolver';
import {
	isRequestBodyRequired,
	resolvePublicApiRoutes,
	scopeRequirementToString,
	scopesInRequirement,
	toOpenApiPathTemplate,
} from '@/public-api/public-api-route-resolver';

const IDEMPOTENCY_KEY_PARAMETER = {
	$ref: '../../../../shared/spec/parameters/idempotencyKey.yml',
};

// Query fields backed by shared hand-written parameter files instead of being generated
const SHARED_PAGINATION_PARAMS: Record<string, { $ref: string }> = {
	limit: { $ref: '../../../../shared/spec/parameters/limit.yml' },
	cursor: { $ref: '../../../../shared/spec/parameters/cursor.yml' },
	offset: { $ref: '../../../../shared/spec/parameters/offset.yml' },
};

// Status codes an `@ApiErrorResponse` can declare backed by hand-written schemas
export const ERROR_RESPONSE_REFS = {
	400: { $ref: '../../../../shared/spec/responses/badRequest.yml' },
	401: { $ref: '../../../../shared/spec/responses/unauthorized.yml' },
	402: { $ref: '../../../../shared/spec/responses/paymentRequired.yml' },
	403: { $ref: '../../../../shared/spec/responses/forbidden.yml' },
	404: { $ref: '../../../../shared/spec/responses/notFound.yml' },
	409: { $ref: '../../../../shared/spec/responses/conflict.yml' },
	413: { $ref: '../../../../shared/spec/responses/contentTooLarge.yml' },
	415: { $ref: '../../../../shared/spec/responses/unsupportedMediaType.yml' },
	422: { $ref: '../../../../shared/spec/responses/unprocessableEntity.yml' },
	423: { $ref: '../../../../shared/spec/responses/locked.yml' },
	429: { $ref: '../../../../shared/spec/responses/tooManyRequests.yml' },
	500: { $ref: '../../../../shared/spec/responses/internalServerError.yml' },
	503: { $ref: '../../../../shared/spec/responses/serviceUnavailable.yml' },
} as const satisfies Record<number, { $ref: string }>;

type DocumentedErrorStatus = keyof typeof ERROR_RESPONSE_REFS;

function isDocumentedErrorStatus(status: number): status is DocumentedErrorStatus {
	return status in ERROR_RESPONSE_REFS;
}

/**
 * The wording each file in `ERROR_RESPONSE_REFS` carries, for the one case that cannot `$ref` it.
 * `error-response-descriptions.test.ts` asserts the two stay in step.
 */
export const ERROR_RESPONSE_DESCRIPTIONS: Record<DocumentedErrorStatus, string> = {
	400: 'The request is invalid or provides malformed data.',
	401: 'Unauthorized',
	402: 'Payment required',
	403: 'Forbidden',
	404: 'The specified resource was not found.',
	409: 'Conflict',
	413: 'Content too large.',
	415: 'Unsupported media type.',
	422: 'Unprocessable Entity',
	423: 'The resource is locked by another operation.',
	429: 'Too many requests.',
	500: 'Internal server error.',
	503: 'The requested service is temporarily unavailable.',
};

/** A `ResponseDtoClass` narrowed to the two fields the generator actually reads off it. */
export type NamedResponseDto = ResponseDtoClass & { schema: z.ZodTypeAny; name: string };

function hasNamedSchema(dto: unknown): dto is NamedResponseDto {
	if (dto === null || (typeof dto !== 'object' && typeof dto !== 'function')) {
		return false;
	}
	return 'schema' in dto && 'name' in dto && typeof dto.name === 'string';
}

/**
 * Lets the generator swap a DTO's inline schema for a registry-registered one, so a schema shared
 * across operations is emitted once and `$ref`d rather than duplicated inline.
 */
export type SchemaResolver = (dto: NamedResponseDto, schema: z.ZodTypeAny) => z.ZodTypeAny;

const inlineResolver: SchemaResolver = (_dto, schema) => schema;

/**
 * Response DTOs referenced by more than one decorator route are hoisted into a shared, `$ref`d component
 * instead of inlining at each use site. A single-use schema stays inline.
 */
export function getSharedResponseSchemas(): Map<NamedResponseDto, z.ZodTypeAny> {
	const seen = new Set<NamedResponseDto>();
	const shared = new Map<NamedResponseDto, z.ZodTypeAny>();

	for (const route of resolvePublicApiRoutes()) {
		if (!route.responseDto || !hasNamedSchema(route.responseDto)) {
			continue;
		}

		const dto = route.responseDto;

		if (seen.has(dto) && !shared.has(dto)) {
			// Second sighting: it's reused, so hoist it.
			shared.set(dto, dto.schema);
		} else {
			// First sighting: remember the class.
			seen.add(dto);
		}
	}

	return shared;
}

/**
 * Splits a query DTO's shape into: fields zod-to-openapi can introspect directly (passed through
 * as `request.query`), and known pagination fields that fall back to the shared parameter $refs
 * above. Returns `undefined` for either half when there's nothing to contribute, so the caller can
 * omit the key entirely rather than emit an empty object/array.
 */
function buildQueryConfig(route: ResolvedPublicApiRoute): {
	parameters?: RouteConfig['parameters'];
	requestQuery?: z.AnyZodObject;
} {
	if (!route.requestQueryDto) return {};

	const shape = route.requestQueryDto.schema.shape as Record<string, z.ZodTypeAny>;
	const generatedShape: Record<string, z.ZodTypeAny> = {};
	const parameters: NonNullable<RouteConfig['parameters']> = [];

	for (const [key, fieldSchema] of Object.entries(shape)) {
		const sharedParam = SHARED_PAGINATION_PARAMS[key];
		if (sharedParam) {
			parameters.push(sharedParam);
			continue;
		}
		generatedShape[key] = fieldSchema;
	}

	return {
		parameters: parameters.length ? parameters : undefined,
		requestQuery: Object.keys(generatedShape).length ? z.object(generatedShape) : undefined,
	};
}

/**
 * Builds the zod object for the route's path parameters (one per `@Param('name')`), which
 * zod-to-openapi turns into `in: path` parameters.
 */
function buildPathParams(route: ResolvedPublicApiRoute): z.AnyZodObject | undefined {
	const shape: Record<string, z.ZodTypeAny> = {};
	for (const arg of route.args) {
		if (arg.type === 'param') shape[arg.key] = arg.schema ?? z.string();
	}
	return Object.keys(shape).length ? z.object(shape) : undefined;
}

function buildRequestBody(
	route: ResolvedPublicApiRoute,
): NonNullable<RouteConfig['request']>['body'] {
	if (!route.requestBodyDto || !route.requestBodyHandler) {
		return undefined;
	}

	const required = route.requestBodyRequired ?? isRequestBodyRequired(route.requestBodyDto);
	const handler = route.requestBodyHandler;

	return {
		...(required ? { required: true } : {}),
		content: {
			[handler.mediaType]: {
				schema: route.requestBodyDto.schema,
			},
		},
	};
}

/** Documents a success body the controller method writes itself, with its declared headers. */
export function buildBinarySuccessResponse({ mediaType, description, headers }: BinaryResponse) {
	const responseHeaders: Record<
		string,
		{ description: string; required: true; schema: { type: 'string' } }
	> = {};

	for (const [name, header] of Object.entries(headers ?? {})) {
		responseHeaders[name] = {
			description: header.description,
			required: true,
			schema: { type: 'string' },
		};
	}

	return {
		description: description ?? 'Operation successful.',
		headers: Object.keys(responseHeaders).length ? responseHeaders : undefined,
		content: {
			[mediaType]: { schema: { type: 'string' as const, format: 'binary' } },
		},
	};
}

/** Documents a JSON success body from the route's response DTO, or a bare success when it has none. */
export function buildJsonSuccessResponse(
	responseDto: ResponseDtoClass | undefined,
	resolveSchema: SchemaResolver,
) {
	const hasResponseContent = responseDto && hasNamedSchema(responseDto);

	return {
		description: 'Operation successful.',
		content: hasResponseContent
			? {
					'application/json': {
						schema: resolveSchema(responseDto, responseDto.schema),
					},
				}
			: undefined,
	};
}

/**
 * Response set is derived from what `PublicApiControllerRegistry` actually does at runtime, not
 * invented: the success status is the one `@ApiResponse` declares (and the same one the registry
 * sends), auth always 401s, rate limiting can return 429, `@ApiKeyScope` always 403s on mismatch,
 * and a body/query DTO always 400s on failed `.safeParse()`. Anything else - like a 404 from a
 * business-rule lookup that isn't visible in decorator metadata - has to be declared explicitly
 * via `@ApiErrorResponse`.
 * A binary `@ApiResponse` documents its media type, description and headers instead of a JSON DTO.
 */
function buildResponses(
	route: ResolvedPublicApiRoute,
	resolveSchema: SchemaResolver,
): RouteConfig['responses'] {
	const responses: RouteConfig['responses'] = {
		[route.successStatus]: route.binaryResponse
			? buildBinarySuccessResponse(route.binaryResponse)
			: buildJsonSuccessResponse(route.responseDto, resolveSchema),
	};

	// If the route has a request body or query, we add an HTTP 400 as a possible response
	// Every @PublicApiController decorated route has an HTTP 401 response for missing or invalid API key
	// If the route has an @ApiKeyScope decorator, we add an HTTP 403 as a possible response
	if (route.requestBodyDto ?? route.requestQueryDto) {
		responses[400] = ERROR_RESPONSE_REFS[400];
	}
	if (route.requestBodyDto && route.requestBodyHandler) {
		const handler = route.requestBodyHandler;
		for (const status of handler.errorStatuses) {
			if (!isDocumentedErrorStatus(status)) {
				throw new UnexpectedError(
					`Request-body media type ${handler.mediaType} declares undocumented error status ` +
						`${status} - add a shared response file and register it in ERROR_RESPONSE_REFS.`,
				);
			}
			responses[status] = ERROR_RESPONSE_REFS[status];
		}
	}
	responses[401] = ERROR_RESPONSE_REFS[401];
	responses[429] = ERROR_RESPONSE_REFS[429];
	if (route.apiKeyScope) {
		responses[403] = ERROR_RESPONSE_REFS[403];
	}

	for (const { status, dto, description } of route.errorResponses ?? []) {
		if (!isDocumentedErrorStatus(status)) {
			throw new UnexpectedError(
				`@ApiErrorResponse(${status}) on ${route.controllerName}.${route.handlerName} has no ` +
					'matching shared response file in ERROR_RESPONSE_REFS - add one to shared/spec/responses/ ' +
					'and register it there.',
			);
		}

		const ref = ERROR_RESPONSE_REFS[status];

		// A `$ref` cannot carry siblings, so either extra means writing the description out here
		// instead of pointing at the shared file that would have supplied it.
		if (dto && hasNamedSchema(dto)) {
			responses[status] = {
				description: description ?? ERROR_RESPONSE_DESCRIPTIONS[status],
				content: { 'application/json': { schema: dto.schema } },
			};
		} else if (description) {
			responses[status] = { description };
		} else {
			responses[status] = ref;
		}
	}

	if (honorsIdempotencyKey(route.method, route.path)) {
		responses[400] ??= ERROR_RESPONSE_REFS[400];
		responses[409] ??= ERROR_RESPONSE_REFS[409];
		responses[422] ??= ERROR_RESPONSE_REFS[422];
	}

	return responses;
}

function describeRequiredApiKeyScope(requirement: ApiKeyScopeRequirement): string {
	const scopeList = scopesInRequirement(requirement)
		.map((scope) => `\`${scope}\``)
		.join(', ');

	if (typeof requirement === 'string') {
		return `Requires the ${scopeList} API key scope.`;
	}

	if ('anyOf' in requirement) {
		return `Requires one of these API key scopes: ${scopeList}.`;
	}

	return `Requires all of these API key scopes: ${scopeList}.`;
}

function buildOperationDescription(route: ResolvedPublicApiRoute): string | undefined {
	const description = route.description?.trim();

	// GitBook does not render `x-required-scope`. OpenAPI 3.0 cannot scope an `apiKey` requirement.
	// So we add a human-readable description of the required scope(s) to the operation's description.
	const requiredScopeSuffix = route.apiKeyScope
		? describeRequiredApiKeyScope(route.apiKeyScope)
		: undefined;

	const descriptionComponents = [description, requiredScopeSuffix].filter(
		(component): component is string => Boolean(component),
	);

	if (descriptionComponents.length === 0) {
		return undefined;
	}

	return descriptionComponents.join('\n\n');
}

export interface GeneratedDecoratorOperation {
	/** Where to write the generated fragment, relative to the `v1` directory. */
	outputPath: string;
	pathKey: string;
	method: RouteConfig['method'];
	config: RouteConfig;
}

/**
 * Builds one `RouteConfig` per route discovered on a `@PublicApiController` class.
 * A new `@PublicApiController` shows up here automatically.
 *
 * Output path convention: `handlers/<first-path-segment>/spec/paths/<handlerName>.generated.yml`
 */
export function getDecoratorGeneratedOperations(
	resolveSchema: SchemaResolver = inlineResolver,
): GeneratedDecoratorOperation[] {
	const publicApiRoutes = resolvePublicApiRoutes().filter((route) => !route.hiddenFromSpec);

	return publicApiRoutes.map((route) => {
		const pathKey = toOpenApiPathTemplate(route.path);
		const { parameters: queryParameters, requestQuery } = buildQueryConfig(route);
		const parameters: NonNullable<RouteConfig['parameters']> = queryParameters ?? [];
		if (honorsIdempotencyKey(route.method, route.path)) {
			parameters.push(IDEMPOTENCY_KEY_PARAMETER);
		}
		const requestParams = buildPathParams(route);
		const requestBody = buildRequestBody(route);
		const resource = route.path.split('/').find(Boolean) ?? 'root';
		const description = buildOperationDescription(route);

		const config: RouteConfig = {
			method: route.method,
			path: pathKey,
			operationId: route.handlerName,
			...(route.tags?.length ? { tags: route.tags } : {}),
			...(route.summary ? { summary: route.summary } : {}),
			...(description ? { description } : {}),
			...(route.apiKeyScope
				? { 'x-required-scope': scopeRequirementToString(route.apiKeyScope) }
				: {}),
			...(route.deprecated ? { deprecated: true } : {}),
			...(parameters.length ? { parameters } : {}),
			...((requestParams ?? requestQuery ?? requestBody)
				? {
						request: {
							...(requestParams ? { params: requestParams } : {}),
							...(requestQuery ? { query: requestQuery } : {}),
							...(requestBody ? { body: requestBody } : {}),
						},
					}
				: {}),
			responses: buildResponses(route, resolveSchema),
		};

		return {
			outputPath: `handlers/${resource}/spec/paths/${route.handlerName}.generated.yml`,
			pathKey,
			method: route.method,
			config,
		};
	});
}
