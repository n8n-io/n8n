import { parseLockedDependencies } from '../app-shield-provider';

function files(lockfile: unknown) {
	return new Map([['package-lock.json', Buffer.from(JSON.stringify(lockfile))]]);
}

describe('parseLockedDependencies', () => {
	it('reads direct, hoisted, nested, scoped and dev packages', () => {
		const dependencies = parseLockedDependencies(
			files({
				lockfileVersion: 3,
				packages: {
					'': {
						name: 'app',
						dependencies: { lodash: '4.17.20' },
						devDependencies: { vite: '6.0.0' },
					},
					'node_modules/lodash': { version: '4.17.20' },
					'node_modules/vite': { version: '6.0.0', dev: true },
					'node_modules/rollup': { version: '4.0.0', dev: true },
					'node_modules/@vue/shared': { version: '3.5.0' },
					'node_modules/vite/node_modules/esbuild': { version: '0.24.0', dev: true },
				},
			}),
		);

		expect(dependencies).toEqual([
			{
				name: 'lodash',
				version: '4.17.20',
				dev: false,
				direct: true,
				lockPath: 'node_modules/lodash',
			},
			{ name: 'vite', version: '6.0.0', dev: true, direct: true, lockPath: 'node_modules/vite' },
			{
				name: 'rollup',
				version: '4.0.0',
				dev: true,
				direct: false,
				lockPath: 'node_modules/rollup',
			},
			{
				name: '@vue/shared',
				version: '3.5.0',
				dev: false,
				direct: false,
				lockPath: 'node_modules/@vue/shared',
			},
			{
				name: 'esbuild',
				version: '0.24.0',
				dev: true,
				direct: false,
				lockPath: 'node_modules/vite/node_modules/esbuild',
			},
		]);
	});

	it('skips linked packages and entries without a version', () => {
		const dependencies = parseLockedDependencies(
			files({
				packages: {
					'node_modules/local': { link: true, version: '1.0.0' },
					'node_modules/broken': {},
				},
			}),
		);

		expect(dependencies).toEqual([]);
	});

	it('returns no packages for a missing or invalid lockfile', () => {
		expect(parseLockedDependencies(new Map())).toEqual([]);
		expect(parseLockedDependencies(new Map([['package-lock.json', Buffer.from('{')]]))).toEqual([]);
	});
});
