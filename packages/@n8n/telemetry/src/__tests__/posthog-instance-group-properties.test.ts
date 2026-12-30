import { posthogInstanceGroupPropertiesSchema } from '../posthog-instance-group-properties';

describe('posthogInstanceGroupPropertiesSchema', () => {
	it('accepts all canonical properties', () => {
		const result = posthogInstanceGroupPropertiesSchema.safeParse({
			n8n_host: 'acme.app.n8n.cloud',
			n8n_deployment_type: 'cloud',
			version_cli: '2.3.1',
			instance_created_at: '2026-12-16T10:00:00.000Z',
			license_plan_name: 'Enterprise',
		});

		expect(result.success).toBe(true);
	});

	it('accepts a subset of properties', () => {
		expect(posthogInstanceGroupPropertiesSchema.safeParse({ version_cli: '2.3.1' }).success).toBe(
			true,
		);
		expect(posthogInstanceGroupPropertiesSchema.safeParse({}).success).toBe(true);
	});

	it.each(['plan_name', 'instance.deploymentType', 'instance.license.planName', 'host'])(
		'drops the non-canonical key %s',
		(key) => {
			const result = posthogInstanceGroupPropertiesSchema.parse({
				version_cli: '2.3.1',
				[key]: 'x',
			});

			expect(result).toEqual({ version_cli: '2.3.1' });
		},
	);

	it('rejects a value of the wrong type', () => {
		const result = posthogInstanceGroupPropertiesSchema.safeParse({ version_cli: 2 });

		expect(result.success).toBe(false);
	});

	it('rejects a creation date that is not ISO 8601', () => {
		const result = posthogInstanceGroupPropertiesSchema.safeParse({
			instance_created_at: '16/12/2026',
		});

		expect(result.success).toBe(false);
	});
});
