import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
	buildManifest,
	extractDeprecations,
	extractEnvVars,
	parseConsts,
} from './env-vars-manifest.mjs';

test('extracts name, jsdoc, type, default, schema and deprecation from @Env properties', () => {
	const source = `
		/** Runner settings. */
		@Config
		export class TaskRunnersConfig {
			/** Port the broker listens on. */
			@Env('N8N_RUNNERS_BROKER_PORT')
			port: number = 5679;

			/**
			 * Runner mode.
			 * @deprecated Use external.
			 */
			@Env('N8N_RUNNERS_MODE', runnerModeSchema)
			mode: TaskRunnerMode = 'internal';

			/** @deprecated */
			@Env('N8N_RUNNERS_OLD')
			old: boolean = false;

			@Nested
			other: OtherConfig;

			notAnEnv = 1;
		}
	`;
	const base = { class: 'TaskRunnersConfig', classDescription: 'Runner settings.', file: 'x.ts' };
	assert.deepEqual(extractEnvVars(source, 'x.ts'), [
		{
			...base,
			name: 'N8N_RUNNERS_BROKER_PORT',
			description: 'Port the broker listens on.',
			deprecated: undefined,
			type: 'number',
			default: '5679',
			schema: undefined,
			property: 'port',
		},
		{
			...base,
			name: 'N8N_RUNNERS_MODE',
			description: 'Runner mode.',
			deprecated: 'Use external.',
			type: 'TaskRunnerMode',
			default: "'internal'",
			schema: 'runnerModeSchema',
			property: 'mode',
		},
		{
			...base,
			name: 'N8N_RUNNERS_OLD',
			description: undefined,
			deprecated: 'Deprecated.',
			type: 'boolean',
			default: 'false',
			schema: undefined,
			property: 'old',
		},
	]);
});

test('resolves names from consts in the same file and the same directory', () => {
	const sibling = `
		export const PREFIXES_ENV_VAR = 'N8N_PREFIXES';
		export const ENV_VARS = { enabled: 'N8N_ENABLED' } as const;
	`;
	const siblings = () => parseConsts(sibling);
	const source = `
		const LOCAL = 'N8N_LOCAL';
		class C {
			@Env(PREFIXES_ENV_VAR) a: string;
			@Env(ENV_VARS.enabled) b: boolean;
			@Env(LOCAL) c: string;
			@Env(UNKNOWN) d: string;
			@Env(ENV_VARS.missing) e: string;
		}
	`;
	const unresolved = [];
	const vars = extractEnvVars(source, 'c.ts', { siblings, unresolved });
	assert.deepEqual(
		vars.map((v) => v.name),
		['N8N_PREFIXES', 'N8N_ENABLED', 'N8N_LOCAL'],
	);
	assert.deepEqual(unresolved, ['c.ts: @Env(UNKNOWN)', 'c.ts: @Env(ENV_VARS.missing)']);
});

test('keeps every deprecation notice with its condition and resolves message consts', () => {
	const source = `
		const SAFE = 'Remove it.';
		const list = [
			{ envVar: 'A', message: 'Use B instead.' },
			{ envVar: 'C', message: SAFE, checkValue: (v) => v === 'x' },
			{ envVar: 'C', message: \`Now the default. \${SAFE}\`, checkValue: (v) => v === 'y' },
			{ envVar: 'D', message: someCall() },
		];
	`;
	const unresolved = [];
	assert.deepEqual(
		[...extractDeprecations(source, unresolved)],
		[
			['A', [{ message: 'Use B instead.', condition: null }]],
			[
				'C',
				[
					{ message: 'Remove it.', condition: "(v) => v === 'x'" },
					{ message: 'Now the default. Remove it.', condition: "(v) => v === 'y'" },
				],
			],
		],
	);
	assert.deepEqual(unresolved, [
		'packages/cli/src/deprecation/deprecation.service.ts: message for D',
	]);
});

test('real manifest resolves every name and message and joins deprecation notices', () => {
	const { manifest, unresolved } = buildManifest();
	assert.deepEqual(unresolved, [], 'the scan could not resolve these; fix the script or the code');
	assert.match(manifest.n8nVersion, /^\d+\.\d+\.\d+/);
	assert.equal(manifest.schemaVersion, 1);
	assert.equal(manifest.complete, true);
	assert.deepEqual(manifest.unresolved, []);
	assert.ok(manifest.vars.length > 500, `only ${manifest.vars.length} vars found`);
	assert.equal(manifest.count, manifest.vars.length);
	assert.ok(
		manifest.vars.every((v) => /^[A-Z][A-Z0-9_]*$/.test(v.name)),
		'non-env-looking name',
	);

	const names = new Set(manifest.vars.map((v) => v.name));
	assert.equal(manifest.uniqueCount, names.size);
	assert.ok(names.has('N8N_OTEL_TRACES_CUSTOM_ATTRIBUTE_PREFIXES'), 'bare const name not resolved');

	const mode = manifest.vars.find((v) => v.name === 'N8N_RUNNERS_MODE');
	assert.ok(mode?.description);
	assert.ok(
		mode?.deprecationNotices?.every((n) => n.message && n.condition),
		'value-level notice must keep its condition',
	);
	const allNotices = manifest.vars.flatMap((v) => v.deprecationNotices ?? []);
	assert.ok(allNotices.length > 0, 'no deprecation notices joined');
	assert.ok(
		allNotices.every((n) => !n.message.includes('${') && n.message !== 'SAFE_TO_REMOVE'),
		'message consts not resolved',
	);
});
