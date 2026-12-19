import { LICENSE_FEATURES } from '@n8n/constants';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Request, Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AvailableTypesController } from '../available-types.controller';
import type { TypeAvailabilityPolicyService } from '../type-availability-policy.service';

/**
 * Reading effective availability requires only project membership, so this route is gated by
 * `project:read` — not the `nodeTypePolicy:manage` scope that authoring the policy takes.
 */
describe('AvailableTypesController route access scopes', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		AvailableTypesController as never,
	);
	const routeCases = Array.from(metadata.routes.entries()).map(([handlerName, route]) => ({
		handlerName,
		route,
	}));

	it('registers at least one route', () => {
		expect(routeCases.length).toBeGreaterThan(0);
	});

	it.each(routeCases)(
		'$handlerName is gated by a project-scoped project:read check',
		({ route }) => {
			expect(route.accessScope).toBeDefined();
			expect(route.accessScope?.globalOnly).toBe(false);
			expect(route.accessScope?.scope).toBe('project:read');
		},
	);

	it('is gated by the type availability policies license feature', () => {
		for (const { route } of routeCases) {
			expect(route.licenseFeature).toBe(LICENSE_FEATURES.TYPE_AVAILABILITY_POLICIES);
		}
	});
});

describe('AvailableTypesController.getAvailableTypes', () => {
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new AvailableTypesController(service);

	it('returns the availability of the project', async () => {
		const entries = [{ name: 'n8n-nodes-base.slack', available: true }];
		service.availabilityFor.mockResolvedValue(entries);

		const result = await controller.getAvailableTypes(
			mock<Request>(),
			mock<Response>(),
			'project-1',
		);

		expect(service.availabilityFor).toHaveBeenCalledWith('node-types', 'project-1');
		expect(result).toBe(entries);
	});
});
