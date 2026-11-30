import { mock } from 'vitest-mock-extended';

import type { SimAdminClient, SimService } from '../sim-admin-client';
import { seed, setParameter } from '../sim-runner';

describe('seed', () => {
	const service = (slug: string) => ({ slug, hosts: [] }) as unknown as SimService;

	it('seeds the service that owns an id first, and rewrites that id in the data of the others', async () => {
		const admin = mock<SimAdminClient>();
		const refs: Record<string, Record<string, string>> = {
			stripe: { 'customer:acme': 'cus_9fK2' },
			'google-sheets': { 'table:usage': 'sheet-1' },
		};
		admin.seedWorld.mockImplementation(async (_tenant, slug) => refs[slug]);
		const worlds = {
			'google-sheets': {
				entities: [
					{
						ref: 'table:usage',
						rows: [
							['cus_A', 120],
							['cus_AB', 7],
						],
					},
				],
			},
			stripe: { entities: [{ ref: 'customer:acme', name: 'Acme' }] },
		};

		const seeded = await seed({ admin }, [service('google-sheets'), service('stripe')], worlds, [
			{ text: 'cus_A', ref: 'customer:acme' },
		]);

		expect(seeded.errors).toEqual([]);
		expect(admin.seedWorld.mock.calls.map((call) => call[1])).toEqual(['stripe', 'google-sheets']);
		// The whole id only: `cus_AB` is another record.
		expect(admin.seedWorld.mock.calls[1][2]).toEqual({
			entities: [
				{
					ref: 'table:usage',
					rows: [
						['cus_9fK2', 120],
						['cus_AB', 7],
					],
				},
			],
		});
	});
});

describe('setParameter', () => {
	it('sets a field inside a list, and a resource locator by its mode', () => {
		const parameters = {
			options: { fields: ['YOUR_API_KEY', 'name'] },
			channelId: { __rl: true, mode: 'list', value: '' },
		};

		expect(setParameter(parameters, 'options.fields.0', 'key-1', 'id')).toBe(true);
		expect(setParameter(parameters, 'channelId', 'C01', 'id')).toBe(true);

		expect(parameters.options.fields).toEqual(['key-1', 'name']);
		expect(parameters.channelId).toEqual({ __rl: true, mode: 'id', value: 'C01' });
	});

	it('reports a path the parameters do not have', () => {
		expect(setParameter({ options: 'none' }, 'options.fields.0', 'key-1', 'id')).toBe(false);
	});
});
