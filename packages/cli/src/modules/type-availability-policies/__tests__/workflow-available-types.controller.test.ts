import { LICENSE_FEATURES } from '@n8n/constants';
import type { Project } from '@n8n/db';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Request, Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { CredentialTypes } from '@/credential-types';
import type { NodeTypes } from '@/node-types';
import type { OwnershipService } from '@/services/ownership.service';

import { WorkflowAvailableTypesController } from '../workflow-available-types.controller';
import type { TypeAvailabilityPolicyService } from '../type-availability-policy.service';

/**
 * Gated on the workflow, not the project, so a user the workflow is shared with can read the
 * policy of a home project they have no role in.
 */
describe('WorkflowAvailableTypesController route access scopes', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		WorkflowAvailableTypesController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('registers both routes', () => {
		expect(routeCases.map(({ handlerName }) => handlerName).sort()).toEqual([
			'getAvailableCredentialTypes',
			'getAvailableTypes',
		]);
	});

	it.each(routeCases)(
		'$handlerName is gated by a project-scoped workflow:read check',
		({ route }) => {
			expect(route.accessScope?.globalOnly).toBe(false);
			expect(route.accessScope?.scope).toBe('workflow:read');
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
		},
	);
});

describe('WorkflowAvailableTypesController', () => {
	const service = mock<TypeAvailabilityPolicyService>();
	const ownershipService = mock<OwnershipService>();
	const nodeTypes = mock<NodeTypes>();
	const credentialTypes = mock<CredentialTypes>();
	const controller = new WorkflowAvailableTypesController(
		service,
		ownershipService,
		nodeTypes,
		credentialTypes,
	);

	beforeEach(() => {
		vi.clearAllMocks();
		ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: 'home-1' }));
		service.evaluateComposedTypes.mockResolvedValue([]);
	});

	it('evaluates the node types against the home project of the workflow', async () => {
		nodeTypes.getKnownTypes.mockReturnValue({
			'n8n-nodes-base.code': { className: 'Code', sourcePath: '' },
		});

		await controller.getAvailableTypes(mock<Request>(), mock<Response>(), 'workflow-1');

		expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('workflow-1');
		expect(service.evaluateComposedTypes).toHaveBeenCalledWith('node-types', 'home-1', [
			'n8n-nodes-base.code',
		]);
	});

	it('evaluates the credential types against the home project of the workflow', async () => {
		credentialTypes.getKnownTypes.mockReturnValue({
			postgres: { className: 'Postgres', sourcePath: '' },
		});

		await controller.getAvailableCredentialTypes(mock<Request>(), mock<Response>(), 'workflow-1');

		expect(service.evaluateComposedTypes).toHaveBeenCalledWith('credential-types', 'home-1', [
			'postgres',
		]);
	});
});
