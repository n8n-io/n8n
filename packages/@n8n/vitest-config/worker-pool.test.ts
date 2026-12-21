import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVitestConfig as frontend } from './frontend.js';
import { createVitestConfig as backend } from './node.js';

describe.each([
	['frontend', frontend],
	['backend', backend],
] as const)('%s workers', (_, createConfig) => {
	afterEach(() => vi.unstubAllEnvs());

	it('leaves half the CPUs for the other package in CI', () => {
		vi.stubEnv('CI', 'true');
		expect(createConfig().test).toMatchObject({ pool: 'forks', maxWorkers: '50%' });
	});

	it('keeps the local Vitest default', () => {
		vi.stubEnv('CI', 'false');
		expect(createConfig().test?.maxWorkers).toBeUndefined();
	});
});
