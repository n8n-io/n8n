import type {
	CreateCredentialTypePolicyDocumentDto,
	ReplaceAttachmentsDto,
	UpdateCredentialTypePolicyDocumentDto,
	CredentialTypePolicyEffectiveWriteResultPublicDto,
	PutCredentialTypeInstancePolicyDto,
	PutCredentialTypeProjectPolicyDto,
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
import { CREDENTIAL_TYPES_KIND } from '@/modules/type-availability-policies/constants';
import type { EffectivePolicy } from '@/modules/type-availability-policies/type-availability-policy.service';
import { TypeAvailabilityPolicyService } from '@/modules/type-availability-policies/type-availability-policy.service';

import { CredentialTypePoliciesPublicController } from '../credential-type-policies.public.controller';

/**
 * Every public route must carry the same guards as the internal controllers it mirrors: the
 * node type policies license feature (shared with credential type policies), the
 * `credentialTypePolicy:manage` API-key scope, and a `credentialTypePolicy:manage` RBAC check
 * that is global-only everywhere except on the two project-scoped routes.
 */
describe('CredentialTypePoliciesPublicController route metadata', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		CredentialTypePoliciesPublicController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));
	const projectHandlers = new Set([
		'getCredentialTypeProjectPolicy',
		'putCredentialTypeProjectPolicy',
	]);

	it('registers every route of the internal instance and project controllers', () => {
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual(
			[
				'createCredentialTypePolicyDocument',
				'deleteCredentialTypePolicyDocument',
				'getCredentialTypeInstancePolicy',
				'getCredentialTypePolicyAttachments',
				'getCredentialTypePolicyDocument',
				'getCredentialTypeProjectPolicy',
				'listCredentialTypePolicyDocuments',
				'putCredentialTypeInstancePolicy',
				'putCredentialTypeProjectPolicy',
				'replaceCredentialTypePolicyAttachments',
				'updateCredentialTypePolicyDocument',
			].sort(),
		);
	});

	it.each(routeCases)(
		'$handlerName requires the credentialTypePolicy:manage API key scope',
		({ route }) => {
			expect(route.apiKeyScope).toBe('credentialTypePolicy:manage');
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by a credentialTypePolicy:manage RBAC check',
		({ route }) => {
			expect(route.accessScope?.scope).toBe('credentialTypePolicy:manage');
		},
	);

	it.each(routeCases)(
		'$handlerName is global-only unless it addresses a project',
		({ handlerName, route }) => {
			expect(route.accessScope?.globalOnly).toBe(!projectHandlers.has(handlerName));
		},
	);

	it.each(routeCases)(
		'$handlerName is gated by the node type policies license feature',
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

describe('CredentialTypePoliciesPublicController with the module disabled', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const controller = new CredentialTypePoliciesPublicController(moduleRegistry);
	const req = mock<AuthenticatedRequest>();
	const res = mock<Response>();

	beforeEach(() => {
		moduleRegistry.isActive.mockReturnValue(false);
	});

	it('answers 503 before touching the service', async () => {
		await expect(controller.getCredentialTypeInstancePolicy()).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getCredentialTypeProjectPolicy(req, res, 'project-id')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(controller.getCredentialTypePolicyDocument(req, res, 'policy-id')).rejects.toThrow(
			ServiceUnavailableError,
		);
		await expect(
			controller.getCredentialTypePolicyAttachments(req, res, 'scope-id'),
		).rejects.toThrow(ServiceUnavailableError);
		await expect(
			controller.deleteCredentialTypePolicyDocument(req, res, 'policy-id'),
		).rejects.toThrow(ServiceUnavailableError);

		expect(moduleRegistry.isActive).toHaveBeenCalledWith('type-availability-policies');
	});
});

describe('CredentialTypePoliciesPublicController handler bodies', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new CredentialTypePoliciesPublicController(moduleRegistry);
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
		kind: CREDENTIAL_TYPES_KIND,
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

	it('getCredentialTypePolicyAttachments reads the credential type scope with extends rules', async () => {
		const result = {
			attachments: [
				{
					policyId: 'policy-id',
					rules: [
						{
							id: 'r1',
							action: 'deny' as const,
							selector: { kind: 'extends' as const, value: 'oAuth2Api' },
						},
					],
					priority: 5,
					isFloor: true,
				},
			],
			version: 3,
		};
		service.getAttachments.mockResolvedValue(result);

		expect(await controller.getCredentialTypePolicyAttachments(req, res, 'scope-id')).toEqual(
			result,
		);
		expect(service.getAttachments).toHaveBeenCalledWith(CREDENTIAL_TYPES_KIND, 'scope-id');
	});

	it('getCredentialTypeInstancePolicy reads the null-project scope and maps the response', async () => {
		service.getEffectivePolicyWithWarnings.mockResolvedValue(effectiveRead);

		const result = await controller.getCredentialTypeInstancePolicy();

		expect(service.getEffectivePolicyWithWarnings).toHaveBeenCalledWith(
			CREDENTIAL_TYPES_KIND,
			null,
		);
		expect(result).toEqual({
			scopeId: effectivePolicy.scopeId,
			rules: effectivePolicy.rules,
			defaultAction: effectivePolicy.defaultAction,
			version: effectivePolicy.version,
			warnings: effectiveRead.warnings,
		});
	});

	it('getCredentialTypeProjectPolicy reads the given project scope and maps the response', async () => {
		service.getEffectivePolicyWithWarnings.mockResolvedValue({
			...effectiveRead,
			projectId: 'project-id',
		});

		const result = await controller.getCredentialTypeProjectPolicy(req, res, 'project-id');

		expect(service.getEffectivePolicyWithWarnings).toHaveBeenCalledWith(
			CREDENTIAL_TYPES_KIND,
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

	it('putCredentialTypeInstancePolicy forwards rules, defaultAction, version, and the caller id, and maps the result', async () => {
		service.setEffectivePolicy.mockResolvedValue(effectiveWrite);
		const dto = { rules, defaultAction: 'deny', version: 3 } as PutCredentialTypeInstancePolicyDto;

		const result: CredentialTypePolicyEffectiveWriteResultPublicDto =
			await controller.putCredentialTypeInstancePolicy(req, res, dto);

		expect(service.setEffectivePolicy).toHaveBeenCalledWith(
			CREDENTIAL_TYPES_KIND,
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

	it('putCredentialTypeProjectPolicy forwards the project id, rules, defaultAction, version, and the caller id, and maps the result', async () => {
		service.setEffectivePolicy.mockResolvedValue(effectiveWrite);
		const dto = { rules, defaultAction: 'deny', version: 3 } as PutCredentialTypeProjectPolicyDto;

		const result = await controller.putCredentialTypeProjectPolicy(req, res, 'project-id', dto);

		expect(service.setEffectivePolicy).toHaveBeenCalledWith(
			CREDENTIAL_TYPES_KIND,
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

describe('CredentialTypePoliciesPublicController operation context on policy writes', () => {
	const moduleRegistry = mock<ModuleRegistry>();
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new CredentialTypePoliciesPublicController(moduleRegistry);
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
			route: 'putCredentialTypeInstancePolicy',
			call: async (req) =>
				await controller.putCredentialTypeInstancePolicy(
					req,
					res,
					{} as PutCredentialTypeInstancePolicyDto,
				),
			arrange: () => service.setEffectivePolicy.mockRejectedValue(stop),
			ctxPassed: () => service.setEffectivePolicy.mock.calls[0][5],
		},
		{
			route: 'putCredentialTypeProjectPolicy',
			call: async (req) =>
				await controller.putCredentialTypeProjectPolicy(
					req,
					res,
					'project-id',
					{} as PutCredentialTypeProjectPolicyDto,
				),
			arrange: () => service.setEffectivePolicy.mockRejectedValue(stop),
			ctxPassed: () => service.setEffectivePolicy.mock.calls[0][5],
		},
		{
			route: 'createCredentialTypePolicyDocument',
			call: async (req) =>
				await controller.createCredentialTypePolicyDocument(
					req,
					res,
					{} as CreateCredentialTypePolicyDocumentDto,
				),
			arrange: () => service.createPolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.createPolicyDocument.mock.calls[0][3],
		},
		{
			route: 'updateCredentialTypePolicyDocument',
			call: async (req) =>
				await controller.updateCredentialTypePolicyDocument(
					req,
					res,
					'policy-id',
					{} as UpdateCredentialTypePolicyDocumentDto,
				),
			arrange: () => service.updatePolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.updatePolicyDocument.mock.calls[0][5],
		},
		{
			route: 'deleteCredentialTypePolicyDocument',
			call: async (req) =>
				await controller.deleteCredentialTypePolicyDocument(req, res, 'policy-id'),
			arrange: () => service.deletePolicyDocument.mockRejectedValue(stop),
			ctxPassed: () => service.deletePolicyDocument.mock.calls[0][3],
		},
		{
			route: 'replaceCredentialTypePolicyAttachments',
			call: async (req) =>
				await controller.replaceCredentialTypePolicyAttachments(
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
