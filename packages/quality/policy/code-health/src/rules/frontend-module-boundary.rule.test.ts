import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createDefaultRunner } from '../index.js';
import { FrontendModuleBoundaryRule } from './frontend-module-boundary.rule.js';

describe('FrontendModuleBoundaryRule', () => {
	let rootDir: string;
	let rule: FrontendModuleBoundaryRule;

	beforeEach(() => {
		rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'code-health-frontend-module-'));
		rule = new FrontendModuleBoundaryRule();
	});

	afterEach(() => {
		fs.rmSync(rootDir, { recursive: true, force: true });
	});

	function writeManifest(dir: string, manifest: Record<string, unknown>): void {
		const full = path.join(rootDir, dir);
		fs.mkdirSync(full, { recursive: true });
		fs.writeFileSync(path.join(full, 'package.json'), JSON.stringify(manifest, null, 2));
	}

	it.each(['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'])(
		'reports another module in %s',
		async (section) => {
			writeManifest('packages/modules/otel/frontend', {
				name: '@n8n/frontend-module-otel',
				[section]: { vue: 'catalog:frontend', '@n8n/frontend-module-roles': 'workspace:*' },
			});

			const violations = await rule.analyze({ rootDir });

			expect(violations).toHaveLength(1);
			expect(violations[0]).toMatchObject({
				file: path.join(rootDir, 'packages/modules/otel/frontend/package.json'),
				line: 5,
				message: `@n8n/frontend-module-otel lists @n8n/frontend-module-roles in ${section}. A frontend module must not depend on another frontend module.`,
			});
		},
	);

	it('reports the editor shell', async () => {
		writeManifest('packages/modules/otel/frontend', {
			name: '@n8n/frontend-module-otel',
			devDependencies: { 'n8n-editor-ui': 'workspace:*' },
		});

		const violations = await rule.analyze({ rootDir });

		expect(violations.map((v) => v.message)).toEqual([
			'@n8n/frontend-module-otel lists n8n-editor-ui in devDependencies. A frontend module must not depend on the editor shell.',
		]);
	});

	it.each([
		['workspace:@n8n/frontend-module-roles@*', '@n8n/frontend-module-roles'],
		['npm:@n8n/frontend-module-roles@^0.1.0', '@n8n/frontend-module-roles'],
		['npm:@n8n/frontend-module-roles', '@n8n/frontend-module-roles'],
		['workspace:n8n-editor-ui@*', 'n8n-editor-ui'],
		['workspace:../../roles/frontend', '@n8n/frontend-module-roles'],
		['link:../../roles/frontend', '@n8n/frontend-module-roles'],
		['file:../../../frontend/editor-ui', 'n8n-editor-ui'],
	])('reports the alias %s', async (version, target) => {
		writeManifest('packages/modules/roles/frontend', { name: '@n8n/frontend-module-roles' });
		writeManifest('packages/frontend/editor-ui', { name: 'n8n-editor-ui' });
		writeManifest('packages/modules/otel/frontend', {
			name: '@n8n/frontend-module-otel',
			dependencies: { 'other-name': version },
		});

		const violations = await rule.analyze({ rootDir });

		expect(violations).toHaveLength(1);
		expect(violations[0].line).toBe(4);
		expect(violations[0].message).toContain(`lists ${target} as other-name in dependencies.`);
	});

	it('names the fix', async () => {
		writeManifest('packages/modules/otel/frontend', {
			name: '@n8n/frontend-module-otel',
			dependencies: { '@n8n/frontend-module-roles': 'workspace:*' },
		});

		const [{ suggestion }] = await rule.analyze({ rootDir });

		expect(suggestion).toContain('@n8n/stores');
		expect(suggestion).toContain('@n8n/composables');
		expect(suggestion).toContain('@n8n/frontend-module-sdk');
		expect(suggestion).toContain('packages/@n8n/module-cli/frontend-module-guide.md');
	});

	it('checks a module in a `.ee` directory', async () => {
		writeManifest('packages/modules/log-streaming.ee/frontend', {
			name: '@n8n/frontend-module-log-streaming',
			dependencies: { '@n8n/frontend-module-roles': 'workspace:*' },
		});

		expect(await rule.analyze({ rootDir })).toHaveLength(1);
	});

	it('allows the SDK and the platform packages', async () => {
		writeManifest('packages/modules/otel/frontend', {
			name: '@n8n/frontend-module-otel',
			dependencies: {
				'@n8n/frontend-module-sdk': 'workspace:*',
				'@n8n/stores': 'workspace:*',
				sdk: 'workspace:@n8n/frontend-module-sdk@*',
				zod3: 'npm:zod@^3.0.0',
				missing: 'link:../missing',
			},
		});

		expect(await rule.analyze({ rootDir })).toEqual([]);
	});

	it.each(['packages/frontend/editor-ui', 'packages/modules/otel/backend'])(
		'ignores %s, which is not a frontend module',
		async (dir) => {
			writeManifest(dir, {
				name: 'not-a-frontend-module',
				devDependencies: { '@n8n/frontend-module-otel': 'workspace:*' },
			});

			expect(await rule.analyze({ rootDir })).toEqual([]);
		},
	);

	it('is on in the default runner', () => {
		expect(createDefaultRunner().getEnabledRules()).toContain('frontend-module-boundary');
	});
});
