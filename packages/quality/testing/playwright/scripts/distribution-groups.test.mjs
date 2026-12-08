import { describe, expect, it } from 'vitest';

import { buildDistributionSpecs, filterDistributionSpecs } from './distribution-groups.mjs';

describe('buildDistributionSpecs', () => {
	it('normalizes and sorts discovered specs by path', () => {
		expect(
			buildDistributionSpecs({
				specs: [
					{
						path: 'tests/e2e/b.spec.ts',
						capabilities: ['proxy', 'email'],
						services: ['vault', 'gitea'],
						fixturePools: ['pool-b', 'pool-a'],
					},
					{
						path: 'tests/e2e/a.spec.ts',
						capabilities: [],
						services: [],
						fixturePools: ['pool-a'],
					},
				],
			}),
		).toEqual([
			{
				path: 'tests/e2e/a.spec.ts',
				capabilities: [],
				services: [],
				fixturePools: ['pool-a'],
			},
			{
				path: 'tests/e2e/b.spec.ts',
				capabilities: ['email', 'proxy'],
				services: ['gitea', 'vault'],
				fixturePools: ['pool-a', 'pool-b'],
			},
		]);
	});

	it.each([
		[null, 'Playwright returned invalid spec data'],
		[{}, 'Playwright returned invalid spec data'],
		[{ specs: [null] }, 'Playwright returned an invalid spec entry'],
		[{ specs: [{}] }, 'Playwright returned an invalid spec entry'],
		[
			{ specs: [{ path: 'a.spec.ts', capabilities: [42], services: [], fixturePools: ['p'] }] },
			'Playwright returned an invalid spec entry',
		],
		[
			{ specs: [{ path: 'a.spec.ts', capabilities: [], services: [42], fixturePools: ['p'] }] },
			'Playwright returned an invalid spec entry',
		],
		[
			{ specs: [{ path: 'a.spec.ts', capabilities: [], services: [], fixturePools: [] }] },
			'Playwright returned an invalid spec entry',
		],
		[
			{ specs: [{ path: 'a.spec.ts', capabilities: [], services: [], fixturePools: [42] }] },
			'Playwright returned an invalid spec entry',
		],
	])('rejects invalid reporter data: %j', (report, message) => {
		expect(() => buildDistributionSpecs(report)).toThrow(message);
	});
});

describe('filterDistributionSpecs', () => {
	it('removes specs omitted by project filtering and quarantine', () => {
		expect(
			filterDistributionSpecs(
				['runnable.spec.ts', 'licensed.spec.ts', 'quarantined.spec.ts'],
				['runnable.spec.ts', 'quarantined.spec.ts'],
				new Set(['quarantined.spec.ts']),
			),
		).toEqual(['runnable.spec.ts']);
	});
});
