import { ModuleRegistry } from '@n8n/backend-common';
import { type Controller, ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { isRecord } from '@n8n/utils/is-record';
import { snakeCase } from 'change-case';
import { z } from 'zod';

import { License } from '@/license';
import {
	hasPublicApiAccess,
	hasPublicApiUserQuota,
} from '@/public-api/public-api-controller.registry';
import {
	isRequestBodyRequired,
	resolvePublicApiRoutes,
	type ResolvedPublicApiRoute,
} from '@/public-api/public-api-route-resolver';
import { parseRequestInput } from '@/utils/parse-request-input';
import '@/public-api/v1/controllers';

import { controllerModules } from './controller-modules';
import { manifest } from './manifest';
import { type Operation, OperationError, permits } from '../operation';

function bindInput(route: ResolvedPublicApiRoute) {
	const paramsSchema: Record<string, z.ZodType> = {};
	const shape: Record<string, z.ZodType> = {};
	for (const arg of route.args) {
		if (arg.type === 'param') paramsSchema[arg.key] = arg.schema ?? z.string();
	}
	const keys = Object.keys(paramsSchema);
	const pathParams = z.strictObject(paramsSchema);
	if (keys.length) shape.params = pathParams;
	if (route.requestQueryDto) {
		const dto = route.requestQueryDto;
		shape.query = dto.safeParse({}).success ? dto.schema.optional() : dto.schema;
	}
	const body = route.requestBodyDto;
	const required = body && (route.requestBodyRequired ?? isRequestBodyRequired(body));
	if (body) shape.body = required ? body.schema : body.schema.optional();

	// OpenAPI metadata can describe a different wire type (e.g. numeric IDs are strings).
	const schema = z.toJSONSchema(z.strictObject(shape), {
		io: 'input',
		metadata: z.registry(),
		// Some DTO unions include non-JSON values such as Date. The DTO still validates the input.
		unrepresentable: 'any',
	});
	const rawParams = z.strictObject(Object.fromEntries(keys.map((key) => [key, z.string().min(1)])));
	function parse(input: unknown) {
		if (!isRecord(input) || Object.keys(input).some((key) => !Object.hasOwn(shape, key))) {
			throw new OperationError('Invalid operation arguments');
		}
		const parsed = rawParams.safeParse(input.params === undefined ? {} : input.params);
		if (!parsed.success) throw new OperationError('Invalid parameters');
		const params = parsed.data;
		// The access check needs exactly the raw strings from the declared path parameters.
		const values = pathParams.safeParse(params);
		if (!values.success) throw new OperationError('Invalid parameters');
		const args = () => {
			if (required && input.body === undefined) throw new OperationError('Missing body');
			return route.args.map((arg) => {
				if (arg.type === 'param') return values.data[arg.key];
				const value = input[arg.type];
				const output = parseRequestInput(arg.dto, value === undefined ? {} : value);
				if (!output.success) throw new OperationError(`Invalid ${arg.type}`);
				return output.data;
			});
		};
		return { params, args };
	}
	return { schema, parse };
}

export function publicActions(): Operation[] {
	const registry = Container.get(ControllerRegistryMetadata);
	const actions: Operation[] = [];
	const routes = resolvePublicApiRoutes();
	for (const route of routes) {
		const { handlerName, controllerClass, apiKeyScope } = route;
		if (!Object.hasOwn(manifest, handlerName) || !apiKeyScope) continue;
		const controller = registry.getControllerMetadata(controllerClass);
		const metadata = controller.routes.get(handlerName);
		if (
			!metadata ||
			controller.middlewares.length ||
			metadata.middlewares?.length ||
			metadata.router ||
			route.hiddenFromSpec ||
			route.deprecated ||
			route.binaryResponse ||
			(route.requestBodyMedia && route.requestBodyMedia.mediaType !== 'application/json') ||
			// These handlers write to the HTTP response.
			handlerName === 'runAgent' ||
			handlerName === 'pullSourceControl' ||
			routes.some((other) => other !== route && other.handlerName === handlerName)
		) {
			continue;
		}

		const entry = manifest[handlerName];
		const { schema, parse } = bindInput(route);
		const { enabledWhen, licenseFeature, requiresUserQuota, accessScope } = metadata;
		const moduleName = controllerModules.get(controllerClass);
		const enabled = () =>
			(!moduleName || Container.get(ModuleRegistry).isActive(moduleName)) &&
			(!enabledWhen || enabledWhen()) &&
			(!licenseFeature || Container.get(License).isLicensed(licenseFeature)) &&
			(!requiresUserQuota || hasPublicApiUserQuota());
		actions.push({
			...entry,
			name: entry.name ?? snakeCase(handlerName),
			description: route.description ?? route.summary ?? handlerName,
			scope: apiKeyScope,
			schema,
			enabled,
			invoke: async (call, input) => {
				if (!permits(call, apiKeyScope) || !enabled()) {
					throw new OperationError('Operation not available.');
				}
				const { user, ctx, scopes, signal } = call;
				const { params, args } = parse(input);
				if (accessScope && !(await hasPublicApiAccess(user, accessScope, params))) {
					throw new OperationError('Forbidden');
				}
				signal.throwIfAborted();
				const parsedArgs = args();
				const request = {
					user,
					ctx,
					tokenGrant: { apiKeyScopes: scopes },
					publicApiClient: 'other',
					headers: {},
				};
				const handler = Container.get(controllerClass) as Controller;
				const result = await handler[handlerName](request, undefined, ...parsedArgs);
				return route.responseDto?.parse(result) ?? null;
			},
		});
	}
	return actions;
}
