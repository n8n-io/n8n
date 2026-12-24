import type { AuthenticatedRequest, Scope } from '@n8n/db';
import { ControllerRegistryMetadata, type Controller } from '@n8n/decorators';
import { Container } from '@n8n/di';
import { mock } from 'vitest-mock-extended';

import { LicenseController } from '../license.controller';
import type { LicenseService } from '../license.service';

describe('LicenseController route access scopes', () => {
	const metadata = Container.get(ControllerRegistryMetadata).getControllerMetadata(
		LicenseController as Controller,
	);

	it('gates registerCommunityEdition behind license:manage', () => {
		expect(metadata.routes.get('registerCommunityEdition')?.accessScope).toEqual({
			scope: 'license:manage',
			globalOnly: true,
		});
	});

	it.each(['requestEnterpriseTrial', 'activateLicense', 'renewLicense'])(
		'%s is gated behind license:manage',
		(handler) => {
			expect(metadata.routes.get(handler)?.accessScope).toEqual({
				scope: 'license:manage',
				globalOnly: true,
			});
		},
	);
});

describe('LicenseController.getLicenseData', () => {
	it.each([
		{
			label: 'user with license:manage',
			scopes: [mock<Scope>({ slug: 'license:manage' })],
			includeRenewalError: true,
		},
		{ label: 'user without license:manage', scopes: [], includeRenewalError: false },
	])(
		'passes includeRenewalError=$includeRenewalError for $label',
		async ({ scopes, includeRenewalError }) => {
			const licenseService = mock<LicenseService>();
			const controller = new LicenseController(licenseService, mock(), mock());
			const req = mock<AuthenticatedRequest>({
				user: mock({ role: mock({ scopes }) }),
			});

			await controller.getLicenseData(req);

			expect(licenseService.getLicenseData).toHaveBeenCalledWith({ includeRenewalError });
		},
	);
});
