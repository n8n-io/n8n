import { LICENSE_FEATURES } from '@n8n/constants';
import { ControllerRegistryMetadata } from '@n8n/decorators';
import { Container } from '@n8n/di';
import type { Request, Response } from 'express';
import { mock } from 'vitest-mock-extended';

import { AvailableCredentialTypesController } from '../available-credential-types.controller';
import type { TypeAvailabilityPolicyService } from '../type-availability-policy.service';

/**
 * Reading effective availability requires only project membership, so this route is gated by
 * `project:read` — not the `credentialTypePolicy:manage` scope that authoring the policy takes.
 */
describe('AvailableCredentialTypesController route access scopes', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		AvailableCredentialTypesController as never,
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

describe('AvailableCredentialTypesController.getAvailableCredentialTypes', () => {
	const service = mock<TypeAvailabilityPolicyService>();
	const controller = new AvailableCredentialTypesController(service);

	it('returns the availability of the project', async () => {
		const entries = [{ name: 'slackApi', available: true }];
		service.availabilityFor.mockResolvedValue(entries);

		const result = await controller.getAvailableCredentialTypes(
			mock<Request>(),
			mock<Response>(),
			'project-1',
		);

		expect(service.availabilityFor).toHaveBeenCalledWith('credential-types', 'project-1');
		expect(result).toBe(entries);
	});
});
