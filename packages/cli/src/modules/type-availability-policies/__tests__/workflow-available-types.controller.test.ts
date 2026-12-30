import { LICENSE_FEATURES } from '@n8n/constants';
import type { Project } from '@n8n/db';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Request, Response } from 'express';
import { mock } from 'vitest-mock-extended';

import type { OwnershipService } from '@/services/ownership.service';

import { WorkflowAvailableTypesController } from '../workflow-available-types.controller';
import type { TypeAvailabilityPolicyService } from '../type-availability-policy.service';

/**
 * Gated on the workflow, not the project, so a user the workflow is shared with can read the
 * policy of a home project they have no role in.
 */
describe('WorkflowAvailableTypesController route access scopes', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		WorkflowAvailableTypesController as Controller,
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
	const controller = new WorkflowAvailableTypesController(service, ownershipService);
	const entries = [{ name: 'n8n-nodes-base.code', available: true }];

	beforeEach(() => {
		vi.clearAllMocks();
		ownershipService.getWorkflowProjectCached.mockResolvedValue(mock<Project>({ id: 'home-1' }));
		service.availabilityFor.mockResolvedValue(entries);
	});

	it('reads the node types of the home project of the workflow', async () => {
		const result = await controller.getAvailableTypes(
			mock<Request>(),
			mock<Response>(),
			'workflow-1',
		);

		expect(ownershipService.getWorkflowProjectCached).toHaveBeenCalledWith('workflow-1');
		expect(service.availabilityFor).toHaveBeenCalledWith('node-types', 'home-1');
		expect(result).toBe(entries);
	});

	it('reads the credential types of the home project of the workflow', async () => {
		await controller.getAvailableCredentialTypes(mock<Request>(), mock<Response>(), 'workflow-1');

		expect(service.availabilityFor).toHaveBeenCalledWith('credential-types', 'home-1');
	});
});
