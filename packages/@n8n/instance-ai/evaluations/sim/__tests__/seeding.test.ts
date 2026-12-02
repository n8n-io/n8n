import { mock } from 'vitest-mock-extended';

import { fillDates, seed } from '../seeding';
import type { SimAdminClient, SimService } from '../sim-admin-client';

describe('seed', () => {
	const service = (slug: string) => ({ slug, hosts: [] }) as unknown as SimService;

	it('seeds the service that owns an id first, and rewrites an id it did not keep in the data of the others', async () => {
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({});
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

		const seeded = await seed(admin, [service('google-sheets'), service('stripe')], worlds, [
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

	it('leaves an id as written when its service keeps it', async () => {
		const admin = mock<SimAdminClient>();
		admin.refsByService.mockResolvedValue({});
		const refs: Record<string, Record<string, string>> = { stripe: { 'customer:acme': 'cus_A' } };
		admin.seedWorld.mockImplementation(async (_tenant, slug) => refs[slug] ?? {});
		const worlds = {
			'google-sheets': { entities: [{ ref: 'table:usage', rows: [['cus_A', 120]] }] },
			stripe: { entities: [{ ref: 'customer:acme', id: 'cus_A' }] },
		};

		await seed(admin, [service('google-sheets'), service('stripe')], worlds, [
			{ text: 'cus_A', ref: 'customer:acme' },
		]);

		expect(admin.seedWorld.mock.calls[1][2]).toEqual(worlds['google-sheets']);
	});
});

describe('fillDates', () => {
	const now = Date.parse('2026-12-02T10:00:00.000Z');

	it('fills a relative date and a relative time, and leaves other text as written', () => {
		expect(fillDates('due {{date:+2d}}, sent {{date:-1d}}', now)).toBe(
			'due 2026-12-04, sent 2026-12-01',
		);
		expect(fillDates('{{datetime:-3h}}', now)).toBe('2026-12-02T07:00:00.000Z');
		expect(fillDates('2026-07-10 {{D2}}', now)).toBe('2026-07-10 {{D2}}');
		expect(fillDates('{{date:+2d|DD/MM}} {{datetime:+1h|HH:mm}}', now)).toBe('04/12 11:00');
	});
});
