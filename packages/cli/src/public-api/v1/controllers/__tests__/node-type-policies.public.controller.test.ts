import type {
	CreatePolicyDocumentDto,
	ReplaceAttachmentsDto,
	UpdatePolicyDocumentDto,
	PolicyEffectiveWriteResultPublicDto,
	PutInstancePolicyDto,
	PutProjectPolicyDto,
} from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import { LICENSE_FEATURES } from '@n8n/constants';
import type { AuthenticatedRequest, OperationContext, User } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { SecurityContext } from '@n8n/permissions';
import type { Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { ServiceUnavailableError } from '@n8n/errors';
import { NODE_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import type { EffectivePolicy } from '@/modules/type-availability-policies/type-availability-policy.service';
import { TypeAvailabilityPolicyService } from '@/modules/type-availability-policies/type-availability-policy.service';

import { NodeTypePoliciesPublicController } from '../node-type-policies.public.controller';

/**
 * Every public route must carry the same guards as the internal controllers it mirrors: the
 * type availability policies license feature, the `nodeTypePolicy:manage` API-key scope, and a
 * `nodeTypePolicy:manage` RBAC check that is global-only everywhere except on the two
 * project-scoped routes.
 */
describe('NodeTypePoliciesPublicController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		NodeTypePoliciesPublicController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));
	const projectHandlers = new Set(['getNodeTypeProjectPolicy', 'putNodeTypeProjectPolicy']);

	it('registers every route of the internal instance and project controllers', () => {
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual(
			[
				'createNodeTypePolicyDocument',
				'deleteNodeTypePolicyDocument',
				'getNodeTypeInstancePolicy',
				'getNodeTypePolicyAttachments',
				'getNodeTypePolicyDocument',
				'getNodeTypeProjectPolicy',
				'listNodeTypePolicyDocuments',
				'putNodeTypeInstancePolicy',
				'putNodeTypeProjectPolicy',
				'replaceNodeTypePolicyAttachments',
				'updateNodeTypePolicyDocument',
			].sort(),
		);
	});

	it.each(routeCases)(
		'$handlerName requires the nodeTypePolicy:manage API key scope',
		({ route }) => {
			expect(route.apiKeyScope).toBe('nodeTypePolicy:manage');
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by a nodeTypePolicy:manage RBAC check',
		({ route }) => {
			expect(route.accessScope?.scope).toBe('nodeTypePolicy:manage');
		},
	);

	it.each(routeCases)(
		'$handlerName is global-only unless it addresses a project',
		({ handlerName, route }) => {
			expect(route.accessScope?.globalOnly).toBe(!projectHandlers.has(handlerName));
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by the type availability policies license feature',
		({ route }) => {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
		},
	);

	it.each(routeCases)(
		'$handlerName documents a success status and the 503 for an inactive module',
		({ route }) => {
			expect(route.successStatus).toBeDefined();
			expect(route.errorResponses?.some((response) => response.status === 503)).toBe(true);
		},
	);

	it.each(routeCases)('$handlerName declares a response DTO unless it answers 204', ({ route }) => {
		if (route.successStatus === 204) {
			expect(route.responseDto).toBeUndefined();
		} else {
			expect(route.responseDto).toBeDefined();
		}
	});
});

describe('NodeTypePoliciesPublicController with the module disabled', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const controller = new NodeTypePoliciesPublicController(moduleRegistry);
	const req = mock<AuthenticatedRequest>();
	const res = mock<Response>();

	beforeEach(() => {
		moduleRegistry.isActive.mockReturnValue(false);
	});

	it('answers 503 before touching the service', async () => {
		await expect(controller.getNodeTypeInstancePolicy()).rejects.toThrow(ServiceUnavailableError);
		await expect(controller.getNodeTypeProjectPolicy(req, res, 'project-id')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getNodeTypePolicyDocument(req, res, 'policy-id')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getNodeTypePolicyAttachments(req, res, 'scope-id')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.deleteNodeTypePolicyDocument(req, res, 'policy-id')).rejects.toThrow(
			ServiceUnavailableError,
		);

		expect(moduleRegistry.isActive).toHaveBeenCalledWith('type-availability-policies');
	});
});

describe('NodeTypePoliciesPublicController handler bodies', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new NodeTypePoliciesPublicController(moduleRegistry);
	const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-id' }) });
	const res = mock<Response>();

	beforeEach(() => {
		moduleRegistry.isActive.mockReturnValue(true);
		Container.set(TypeAvailabilityPolicyService, service);
	});

	afterEach(() => {
		Container.reset();
	});

	const rules = [
		{ id: 'r1', action: 'deny' as const, selector: { kind: 'name' as const, value: 'a.b' } },
	];

	const effectivePolicy: EffectivePolicy = {
		scopeId: 'scope-id',
		kind: NODE_TYPES_KIND,
		projectId: null,
		defaultAction: 'allow',
		version: 3,
		rules,
		attachments: [],
	};

	const effectiveRead = {
		...effectivePolicy,
		warnings: [{ kind: 'blockedByInstance' as const, ruleId: 'r1' }],
	};

	const effectiveWrite = {
		scopeId: 'scope-id',
		defaultAction: 'deny' as const,
		version: 4,
		rules,
		warnings: [{ kind: 'shadowed' as const, ruleId: 'r2', shadowedByRuleId: 'r1' }],
		policy: effectivePolicy,
	};

	it('fails loudly instead of returning an extends rule, which no node type write accepts', async () => {
		service.getEffectivePolicyWithWarnings.mockResolvedValue({
			...effectiveRead,
			rules: [{ id: 'r1', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } }],
		});

		await expect(controller.getNodeTypeInstancePolicy()).rejects.toThrow(
			'A node type policy holds an extends rule',
		);
	});

	it('getNodeTypePolicyAttachments reads the node type scope and maps the response', async () => {
		const result = {
			attachments: [{ policyId: 'policy-id', rules, priority: 5, isFloor: true }],
			version: 3,
		};
		service.getAttachments.mockResolvedValue(result);

		expect(await controller.getNodeTypePolicyAttachments(req, res, 'scope-id')).toEqual(result);
		expect(service.getAttachments).toHaveBeenCalledWith(NODE_TYPES_KIND, 'scope-id');
	});

	it('getNodeTypePolicyAttachments rejects an extends rule', async () => {
		service.getAttachments.mockResolvedValue({
			attachments: [
				{
					policyId: 'policy-id',
					rules: [{ id: 'r1', action: 'deny', selector: { kind: 'extends', value: 'oAuth2Api' } }],
					priority: 0,
					isFloor: false,
				},
			],
			version: 3,
		});

		await expect(controller.getNodeTypePolicyAttachments(req, res, 'scope-id')).rejects.toThrow(
			'A node type policy holds an extends rule',
		);
	});

	it('getNodeTypeInstancePolicy reads the null-project scope and maps the response', async () => {
		service.getEffectivePolicyWithWarnings.mockResolvedValue(effectiveRead);

		const result = await controller.getNodeTypeInstancePolicy();

		expect(service.getEffectivePolicyWithWarnings).toHaveBeenCalledWith(NODE_TYPES_KIND, null);
		expect(result).toEqual({
			scopeId: effectivePolicy.scopeId,
			rules: effectivePolicy.rules,
			defaultAction: effectivePolicy.defaultAction,
			version: effectivePolicy.version,
			warnings: effectiveRead.warnings,
		});
	});

	it('getNodeTypeProjectPolicy reads the given project scope and maps the response', async () => {
		service.getEffectivePolicyWithWarnings.mockResolvedValue({
			...effectiveRead,
			projectId: 'project-id',
		});

		const result = await controller.getNodeTypeProjectPolicy(req, res, 'project-id');

		expect(service.getEffectivePolicyWithWarnings).toHaveBeenCalledWith(
			NODE_TYPES_KIND,
			'project-id',
		);
		expect(result).toEqual({
			scopeId: effectivePolicy.scopeId,
			rules: effectivePolicy.rules,
			defaultAction: effectivePolicy.defaultAction,
			version: effectivePolicy.version,
			warnings: effectiveRead.warnings,
		});
	});

	it('putNodeTypeInstancePolicy forwards rules, defaultAction, version, and the caller id, and maps the result', async () => {
		service.setEffectivePolicy.mockResolvedValue(effectiveWrite);
		const dto = { rules, defaultAction: 'deny', version: 3 } as PutInstancePolicyDto;

		const result: PolicyEffectiveWriteResultPublicDto = await controller.putNodeTypeInstancePolicy(
			req,
			res,
			dto,
		);

		expect(service.setEffectivePolicy).toHaveBeenCalledWith(
			NODE_TYPES_KIND,
			null,
			{ rules: dto.rules, defaultAction: dto.defaultAction },
			dto.version,
			'user-id',
			req.ctx,
		);
		expect(result).toEqual({
			scopeId: effectiveWrite.scopeId,
			rules: effectiveWrite.rules,
			defaultAction: effectiveWrite.defaultAction,
			version: effectiveWrite.version,
			warnings: effectiveWrite.warnings,
		});
	});

	it('putNodeTypeProjectPolicy forwards the project id, rules, defaultAction, version, and the caller id, and maps the result', async () => {
		service.setEffectivePolicy.mockResolvedValue(effectiveWrite);
		const dto = { rules, defaultAction: 'deny', version: 3 } as PutProjectPolicyDto;

		const result = await controller.putNodeTypeProjectPolicy(req, res, 'project-id', dto);

		expect(service.setEffectivePolicy).toHaveBeenCalledWith(
			NODE_TYPES_KIND,
			'project-id',
			{ rules: dto.rules, defaultAction: dto.defaultAction },
			dto.version,
			'user-id',
			req.ctx,
		);
		expect(result).toEqual({
			scopeId: effectiveWrite.scopeId,
			rules: effectiveWrite.rules,
			defaultAction: effectiveWrite.defaultAction,
			version: effectiveWrite.version,
			warnings: effectiveWrite.warnings,
		});
	});
});

describe('NodeTypePoliciesPublicController operation context on policy writes', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new NodeTypePoliciesPublicController(moduleRegistry);
	const res = mock<Response>();
	const stop = new Error('Stopping for test');

	beforeEach(() => {
		vi.clearAllMocks();
		moduleRegistry.isActive.mockReturnValue(true);
		Container.set(TypeAvailabilityPolicyService, service);
	});

	afterEach(() => {
		Container.reset();
	});

	type Route = {
		route: string;
		call: (req: AuthenticatedRequest) => Promise<unknown>;
		arrange: () => void;
		ctxPassed: () => OperationContext | undefined;
	};

	const routes: Route[] = [
		{
			route: 'putNodeTypeInstancePolicy',
			call: async (req) =>
				await controller.putNodeTypeInstancePolicy(req, res, {} as PutInstancePolicyDto),
			arrange: () => service.setEffectivePolicy.mockRejectedValue(stop),
			ctxPassed: () => service.setEffectivePolicy.mock.calls[0][5],
		},
		{
			route: 'putNodeTypeProjectPolicy',
			call: async (req) =>
				await controller.putNodeTypeProjectPolicy(
					req,
					res,
					'project-id',
					{} as PutProjectPolicyDto,
				),
			arrange: () => service.setEffectivePolicy.mockRejectedValue(stop),
			ctxPassed: () => service.setEffectivePolicy.mock.calls[0][5],
		},
		{
			route: 'createNodeTypePolicyDocument',
			call: async (req) =>
				await controller.createNodeTypePolicyDocument(req, res, {} as CreatePolicyDocumentDto),
			arrange: () => service.createPolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.createPolicyDocument.mock.calls[0][3],
		},
		{
			route: 'updateNodeTypePolicyDocument',
			call: async (req) =>
				await controller.updateNodeTypePolicyDocument(
					req,
					res,
					'policy-id',
					{} as UpdatePolicyDocumentDto,
				),
			arrange: () => service.updatePolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.updatePolicyDocument.mock.calls[0][5],
		},
		{
			route: 'deleteNodeTypePolicyDocument',
			call: async (req) => await controller.deleteNodeTypePolicyDocument(req, res, 'policy-id'),
			arrange: () => service.deletePolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.deletePolicyDocument.mock.calls[0][3],
		},
		{
			route: 'replaceNodeTypePolicyAttachments',
			call: async (req) =>
				await controller.replaceNodeTypePolicyAttachments(
					req,
					res,
					'scope-id',
					{} as ReplaceAttachmentsDto,
				),
			arrange: () => service.replaceAttachments.mockRejectedValue(stop),
			ctxPassed: () => service.replaceAttachments.mock.calls[0][5],
		},
	];

	const callRoute = async ({ call }: Route, ctx?: OperationContext) => {
		const req = mock<AuthenticatedRequest>({ user: mock<User>({ id: 'user-id' }), ctx });
		await call(req).catch((e: unknown) => {
			if (e !== stop) throw e;
		});
		return req;
	};

	it.each(routes)('$route passes the request operation context to the service', async (route) => {
		route.arrange();
		const req = await callRoute(route, { security: mock<SecurityContext>() });

		expect(req.ctx).toBeDefined();
		expect(route.ctxPassed()).toBe(req.ctx);
	});

	it.each(routes)('$route passes no operation context when the request has none', async (route) => {
		route.arrange();

		await callRoute(route, undefined);

		expect(route.ctxPassed()).toBeUndefined();
	});
});
