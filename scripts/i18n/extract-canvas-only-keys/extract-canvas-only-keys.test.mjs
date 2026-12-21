import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { DESIGN_SYSTEM_CATALOG_PATH, loadDesignSystemCatalog } from './design-system-keys.mjs';
import { extractCanvasOnlyKeys } from './extract-canvas-only-keys.lib.mjs';
import { run } from './extract-canvas-only-keys.mjs';

const EDITOR = 'packages/frontend/editor-ui';
const APP = `${EDITOR}/src/App.vue`;

const temporaryDirectories = [];

afterEach(() => {
	for (const directory of temporaryDirectories.splice(0)) {
		rmSync(directory, { recursive: true, force: true });
	}
});

function createFixture(files) {
	const root = mkdtempSync(join(tmpdir(), 'extract-canvas-only-keys-'));
	temporaryDirectories.push(root);
	const allFiles = {
		[`${EDITOR}/package.json`]: JSON.stringify({ name: 'n8n-editor-ui' }),
		...files,
	};
	for (const [filePath, content] of Object.entries(allFiles)) {
		const fullPath = join(root, filePath);
		mkdirSync(dirname(fullPath), { recursive: true });
		writeFileSync(fullPath, content);
	}
	return root;
}

function config(overrides = {}) {
	return {
		entries: [APP],
		packageRoots: ['packages/frontend/@n8n/*', EDITOR, 'packages/modules/*/frontend'],
		doNotFollowImports: [],
		skip: [],
		modals: {},
		extraModals: [],
		...overrides,
	};
}

function extract(files, catalog, overrides) {
	const root = createFixture(files);
	return extractCanvasOnlyKeys({ root, catalog, config: config(overrides) });
}

const vue = ({ script = '', template = '' }) =>
	`<script setup lang="ts">\n${script}\n</script>\n\n<template>\n${template}\n</template>\n`;

describe('output', () => {
	it('keeps only the used keys, with their English values, in the order of the input', () => {
		const catalog = { 'b.key': 'B', 'unused.key': 'Unused', 'a.key': 'A' };
		const { keys } = extract(
			{ [APP]: vue({ script: "i18n.baseText('a.key');\ni18n.baseText('b.key');" }) },
			catalog,
		);

		assert.deepEqual(Object.entries(keys), [
			['b.key', 'B'],
			['a.key', 'A'],
		]);
	});

	it('gives the same result for a relative root', () => {
		const catalog = { 'alias.key': '1' };
		const root = createFixture({
			[APP]: vue({ script: "import { alias } from '@/utils/alias';" }),
			[`${EDITOR}/src/utils/alias.ts`]: "export const alias = 'alias.key';",
		});

		const { keys } = extractCanvasOnlyKeys({
			root: relative(process.cwd(), root),
			catalog,
			config: config(),
		});

		assert.deepEqual(Object.keys(keys), ['alias.key']);
	});

	it('throws when an entry point does not exist', () => {
		assert.throws(
			() => extract({}, {}, { entries: [`${EDITOR}/src/Missing.vue`] }),
			/Missing\.vue/,
		);
	});
});

describe('reading imported files', () => {
	it('follows relative, alias, index, package and dynamic imports', () => {
		const catalog = {
			'relative.key': '1',
			'alias.key': '2',
			'index.key': '3',
			'package.key': '4',
			'dynamic.key': '5',
			'async.key': '6',
			'reexport.key': '7',
		};
		const { keys } = extract(
			{
				[APP]: vue({
					script: [
						"import Relative from './Relative.vue';",
						"import { alias } from '@/utils/alias';",
						"import { index } from './folder';",
						"import { useStore } from '@n8n/stores/store';",
						"const lazy = () => import('./Lazy.vue');",
						"const Async = defineAsyncComponent(async () => await import('./Async.vue'));",
						"export * from './reexported';",
					].join('\n'),
				}),
				[`${EDITOR}/src/Relative.vue`]: vue({ template: "{{ i18n.baseText('relative.key') }}" }),
				[`${EDITOR}/src/utils/alias.ts`]: "export const alias = 'alias.key';",
				[`${EDITOR}/src/folder/index.ts`]: "export const index = 'index.key';",
				'packages/frontend/@n8n/stores/package.json': JSON.stringify({ name: '@n8n/stores' }),
				'packages/frontend/@n8n/stores/src/store.ts': "export const s = 'package.key';",
				[`${EDITOR}/src/Lazy.vue`]: vue({ script: "const k = 'dynamic.key';" }),
				[`${EDITOR}/src/Async.vue`]: vue({ script: "const k = 'async.key';" }),
				[`${EDITOR}/src/reexported.ts`]: "export const k = 'reexport.key';",
			},
			catalog,
		);

		assert.deepEqual(Object.keys(keys), Object.keys(catalog));
	});

	it('does not follow type imports, test files or packages outside the package roots', () => {
		const catalog = { 'type.key': '1', 'test.key': '2', 'external.key': '3' };
		const { keys } = extract(
			{
				[APP]: vue({
					script: [
						"import type { T } from './types';",
						"import { helper } from './helper.test';",
						"import { x } from 'n8n-workflow';",
					].join('\n'),
				}),
				[`${EDITOR}/src/types.ts`]: "export type T = 'type.key';",
				[`${EDITOR}/src/helper.test.ts`]: "export const helper = 'test.key';",
				'packages/workflow/src/index.ts': "export const x = 'external.key';",
			},
			catalog,
		);

		assert.deepEqual(keys, {});
	});
});

describe('key collection', () => {
	it('finds keys in script code, bound attributes, plain attributes and interpolations', () => {
		const catalog = { 'script.key': '1', 'bound.key': '2', 'plain.key': '3', 'mustache.key': '4' };
		const { keys } = extract(
			{
				[APP]: vue({
					script: "const label = 'script.key';",
					template: [
						'<N8nButton :label="i18n.baseText(\'bound.key\')" />',
						'<i18n-t keypath="plain.key" />',
						"<span>{{ i18n.baseText('mustache.key') }}</span>",
					].join('\n'),
				}),
			},
			catalog,
		);

		assert.deepEqual(Object.keys(keys), Object.keys(catalog));
	});

	it('ignores keys in comments, and keeps reading after an apostrophe in template text', () => {
		const catalog = {
			'line.comment': '1',
			'block.comment': '2',
			'html.comment': '3',
			'after.text': '4',
		};
		const { keys } = extract(
			{
				[APP]: vue({
					script: "// i18n.baseText('line.comment')\n/* 'block.comment' */",
					template: [
						"<!-- {{ i18n.baseText('html.comment') }} -->",
						"<p>Don't stop here</p>",
						"<p>{{ i18n.baseText('after.text') }}</p>",
					].join('\n'),
				}),
			},
			catalog,
		);

		assert.deepEqual(Object.keys(keys), ['after.text']);
	});
});

describe('skip list and files without their imports', () => {
	it('does not read a skipped file or the files that only it imports', () => {
		const catalog = { 'sidebar.key': '1', 'sidebar.child.key': '2', 'canvas.key': '3' };
		const { keys } = extract(
			{
				[APP]: vue({
					script: "import Sidebar from './Sidebar.vue';\nimport Canvas from './Canvas.vue';",
				}),
				[`${EDITOR}/src/Sidebar.vue`]: vue({
					script: "import Child from './SidebarChild.vue';\nconst k = 'sidebar.key';",
				}),
				[`${EDITOR}/src/SidebarChild.vue`]: vue({ script: "const k = 'sidebar.child.key';" }),
				[`${EDITOR}/src/Canvas.vue`]: vue({ script: "const k = 'canvas.key';" }),
			},
			catalog,
			{ skip: [{ path: `${EDITOR}/src/Sidebar.vue`, reason: 'Hidden in canvas-only mode' }] },
		);

		assert.deepEqual(Object.keys(keys), ['canvas.key']);
	});

	it('reads the keys of a doNotFollowImports file but not the files it imports', () => {
		const catalog = { 'route.title': '1', 'page.key': '2' };
		const { keys } = extract(
			{
				[APP]: vue({ script: "import { router } from './router';" }),
				[`${EDITOR}/src/router.ts`]: "import Page from './Page.vue';\nconst title = 'route.title';",
				[`${EDITOR}/src/Page.vue`]: vue({ script: "const k = 'page.key';" }),
			},
			catalog,
			{ doNotFollowImports: ['**/router.ts'] },
		);

		assert.deepEqual(Object.keys(keys), ['route.title']);
	});

	it('does not read the files in a skipped folder', () => {
		const catalog = { 'agent.key': '1', 'agent.child.key': '2', 'canvas.key': '3' };
		const { keys, warnings } = extract(
			{
				[APP]: vue({
					script: "import Agent from './agents/Agent.vue';\nimport Canvas from './Canvas.vue';",
				}),
				[`${EDITOR}/src/agents/Agent.vue`]: vue({
					script: "import Child from './parts/Child.vue';\nconst k = 'agent.key';",
				}),
				[`${EDITOR}/src/agents/parts/Child.vue`]: vue({ script: "const k = 'agent.child.key';" }),
				[`${EDITOR}/src/Canvas.vue`]: vue({ script: "const k = 'canvas.key';" }),
			},
			catalog,
			{ skip: [{ path: `${EDITOR}/src/agents/**/*`, reason: 'Not in this product' }] },
		);

		assert.deepEqual(Object.keys(keys), ['canvas.key']);
		assert.deepEqual(warnings, []);
	});

	for (const [form, path] of [
		['a folder path', `${EDITOR}/src/agents`],
		['a pattern that ends with **', `${EDITOR}/src/agents/**`],
	]) {
		it(`skips a folder given as ${form}`, () => {
			const catalog = { 'agent.key': '1', 'agent.child.key': '2', 'canvas.key': '3' };
			const { keys, warnings } = extract(
				{
					[APP]: vue({
						script: "import Agent from './agents/Agent.vue';\nimport Canvas from './Canvas.vue';",
					}),
					[`${EDITOR}/src/agents/Agent.vue`]: vue({
						script: "import Child from './parts/Child.vue';\nconst k = 'agent.key';",
					}),
					[`${EDITOR}/src/agents/parts/Child.vue`]: vue({ script: "const k = 'agent.child.key';" }),
					[`${EDITOR}/src/Canvas.vue`]: vue({ script: "const k = 'canvas.key';" }),
				},
				catalog,
				{ skip: [{ path, reason: 'Not in this product' }] },
			);

			assert.deepEqual(Object.keys(keys), ['canvas.key']);
			assert.deepEqual(warnings, []);
		});
	}

	it('warns about a skip pattern that matches no file', () => {
		const { warnings } = extract(
			{ [APP]: vue({}) },
			{},
			{
				skip: [{ path: `${EDITOR}/src/gone/**/*`, reason: 'Removed' }],
			},
		);

		assert.deepEqual(warnings, [`${EDITOR}/src/gone/**/*: skip path does not exist`]);
	});

	it('warns about a skip path that does not exist', () => {
		const { warnings } = extract(
			{ [APP]: vue({}) },
			{},
			{
				skip: [{ path: `${EDITOR}/src/Gone.vue`, reason: 'Renamed' }],
			},
		);

		assert.deepEqual(warnings, [`${EDITOR}/src/Gone.vue: skip path does not exist`]);
	});
});

describe('dynamic keys', () => {
	it('adds each key that starts with the fixed prefix of a template literal', () => {
		const catalog = { 'generic.workflow': '1', 'generic.credential': '2', 'other.key': '3' };
		const { keys, warnings } = extract(
			{ [APP]: vue({ script: 'i18n.baseText(`generic.${entityType}`);' }) },
			catalog,
		);

		assert.deepEqual(Object.keys(keys), ['generic.workflow', 'generic.credential']);
		assert.deepEqual(warnings, []);
	});

	it('warns with the file and line when a key cannot be matched', () => {
		const { keys, warnings } = extract(
			{
				[APP]: vue({
					script: 'const a = 1;\ni18n.baseText(variableKey);\ni18n.baseText(`${prefix}.title`);',
				}),
			},
			{ 'some.title': '1' },
		);

		assert.deepEqual(keys, {});
		assert.deepEqual(warnings, [
			`${APP}:3: cannot resolve the key of baseText(variableKey)`,
			`${APP}:4: cannot resolve the key of baseText(\`\${prefix}.title\`)`,
		]);
	});

	it('does not warn about a labelKey, which can belong to the design-system catalog', () => {
		const { warnings } = extract(
			{ [APP]: vue({ script: "const item = { labelKey: 'iconPicker.title' };" }) },
			{},
		);

		assert.deepEqual(warnings, []);
	});

	it('resolves a ternary with a key in each branch, and ignores the declaration of baseText', () => {
		const catalog = { 'state.on': 'On', 'state.off': 'Off' };
		const { keys, warnings } = extract(
			{
				[APP]: vue({
					script: [
						"i18n.baseText(isOn ? 'state.on' : 'state.off');",
						"i18n.baseText(isOn ? 'state.on' : 'state.gone');",
						'function baseText(key: BaseTextKey, options?: Options) {}',
					].join('\n'),
				}),
			},
			catalog,
		);

		assert.deepEqual(Object.keys(keys), ['state.on', 'state.off']);
		assert.deepEqual(warnings, [`${APP}:3: key "state.gone" is not in the input`]);
	});

	it('resolves ternary branches that are template literals or follow a condition with quotes', () => {
		const catalog = {
			'readOnlyEnv.title': 'A',
			'readOnly.title': 'B',
			'cta.connect': 'C',
			'cta.build': 'D',
			'nested.one': 'E',
			'nested.two': 'F',
			'nested.three': 'G',
		};
		const { keys, warnings } = extract(
			{
				[APP]: vue({
					script: [
						"i18n.baseText(isReadOnly.value ? `readOnlyEnv.${context}` : 'readOnly.title');",
						"i18n.baseText(stage === 'connect' ? 'cta.connect' : 'cta.build');",
						"i18n.baseText(a?.b ? 'nested.one' : c ?? d ? 'nested.two' : 'nested.three');",
						"i18n.baseText(scope ? LABELS[scope] : 'cta.build');",
					].join('\n'),
				}),
			},
			catalog,
		);

		assert.deepEqual(Object.keys(keys), Object.keys(catalog));
		assert.deepEqual(warnings, [
			`${APP}:5: cannot resolve the key of baseText(scope ? LABELS[scope] : 'cta.build')`,
		]);
	});

	it('warns about a key that the code uses but the input does not contain', () => {
		const { warnings } = extract(
			{
				[APP]: vue({
					template: '<i18n-t keypath="no.such.key" />',
					script: "i18n.baseText('gone.key');",
				}),
			},
			{},
		);

		assert.deepEqual(warnings, [
			`${APP}:2: key "gone.key" is not in the input`,
			`${APP}:6: key "no.such.key" is not in the input`,
		]);
	});
});

describe('modals', () => {
	const modalFiles = {
		[`${EDITOR}/src/constants.ts`]: [
			"export const ABOUT_MODAL_KEY = 'about';",
			"export const DIRECT_MODAL_KEY = 'direct';",
			"export const LAZY_MODAL_KEY = 'lazy';",
			"export const UNOPENED_MODAL_KEY = 'unopened';",
			"export const MODULE_MODAL_KEY = 'module';",
			"export const EXPERIMENT_MODAL_KEY = 'experiment';",
		].join('\n'),
		[`${EDITOR}/src/experiments/nudge/modals.ts`]: [
			'export const NUDGE_MODALS: ModalDefinition[] = [',
			"\t{ key: EXPERIMENT_MODAL_KEY, component: async () => await import('./NudgeModal.vue') },",
			'];',
		].join('\n'),
		[`${EDITOR}/src/experiments/nudge/NudgeModal.vue`]: vue({
			script: "const k = 'experiment.title';",
		}),
		[`${EDITOR}/src/Modals.vue`]: vue({
			script: [
				"import DirectModal from './DirectModal.vue';",
				"import { lazyModalLoaders } from './lazyModals';",
				'const AboutModal = defineAsyncComponent(lazyModalLoaders[ABOUT_MODAL_KEY]);',
				'const LazyModal = defineAsyncComponent(lazyModalLoaders[LAZY_MODAL_KEY]);',
				'const UnopenedModal = defineAsyncComponent(lazyModalLoaders[UNOPENED_MODAL_KEY]);',
			].join('\n'),
			template: [
				'<ModalRoot :name="ABOUT_MODAL_KEY"><AboutModal /></ModalRoot>',
				'<ModalRoot :name="DIRECT_MODAL_KEY">',
				'  <template #default="{ data }"><DirectModal :data="data" /></template>',
				'</ModalRoot>',
				'<ModalRoot :name="LAZY_MODAL_KEY"><LazyModal /></ModalRoot>',
				'<ModalRoot :name="UNOPENED_MODAL_KEY"><UnopenedModal /></ModalRoot>',
			].join('\n'),
		}),
		[`${EDITOR}/src/lazyModals.ts`]: [
			"const loadLazy = async () => await import('./LazyModal.vue');",
			'export const lazyModalLoaders = {',
			"\t[ABOUT_MODAL_KEY]: async () => await import('./AboutModal.vue'),",
			'\t[LAZY_MODAL_KEY]: loadLazy,',
			"\t[UNOPENED_MODAL_KEY]: async () =>\n\t\tawait import('./UnopenedModal.vue'),",
			'};',
		].join('\n'),
		[`${EDITOR}/src/AboutModal.vue`]: vue({ script: "const k = 'about.title';" }),
		[`${EDITOR}/src/DirectModal.vue`]: vue({ script: "const k = 'direct.title';" }),
		[`${EDITOR}/src/LazyModal.vue`]: vue({ script: "const k = 'lazy.title';" }),
		[`${EDITOR}/src/UnopenedModal.vue`]: vue({ script: "const k = 'unopened.title';" }),
		'packages/modules/things/frontend/package.json': JSON.stringify({
			name: '@n8n/frontend-module-things',
		}),
		'packages/modules/things/frontend/src/things.module.ts': [
			"const ThingModal = async () => await import('./ThingModal.vue');",
			"const SettingsView = async () => await import('./SettingsView.vue');",
			'export const ThingsModule = defineFrontendModule({',
			"\troutes: [{ path: '/settings/things', component: SettingsView }],",
			'\tmodals: [{ key: MODULE_MODAL_KEY, component: ThingModal }],',
			'});',
		].join('\n'),
		'packages/modules/things/frontend/src/ThingModal.vue': vue({
			script: "const k = 'module.title';",
		}),
		'packages/modules/things/frontend/src/SettingsView.vue': vue({
			script: "const k = 'settings.title';",
		}),
	};
	const catalog = {
		'about.title': '1',
		'direct.title': '2',
		'lazy.title': '3',
		'unopened.title': '4',
		'module.title': '5',
		'settings.title': '6',
		'experiment.title': '7',
	};
	const modals = {
		registry: `${EDITOR}/src/Modals.vue`,
		loaders: `${EDITOR}/src/lazyModals.ts`,
		definitions: ['packages/modules/*/frontend/src/*.module.ts', `${EDITOR}/src/**/modals.ts`],
	};

	it('adds the components of each modal that a reachable file opens', () => {
		const { keys, warnings } = extract(
			{
				...modalFiles,
				[APP]: vue({
					script: [
						"import Modals from './Modals.vue';",
						"import { lazyModalLoaders } from './lazyModals';",
						"import { ThingsModule } from '@n8n/frontend-module-things/things.module';",
						"uiStore.openModal('about');",
						'uiStore.openModalWithData({ name: DIRECT_MODAL_KEY, data: {} });',
						'uiStore.openModal(LAZY_MODAL_KEY);',
						'uiStore.openModal(MODULE_MODAL_KEY);',
						'uiStore.openModalWithData({ name: EXPERIMENT_MODAL_KEY, data: {} });',
					].join('\n'),
				}),
			},
			catalog,
			{ modals },
		);

		assert.deepEqual(Object.keys(keys), [
			'about.title',
			'direct.title',
			'lazy.title',
			'module.title',
			'experiment.title',
		]);
		assert.deepEqual(warnings, []);
	});

	it('ignores calls without an argument and calls inside string text', () => {
		const { warnings } = extract(
			{
				...modalFiles,
				[APP]: vue({
					script: [
						'const openModal = () => {};',
						'openModal();',
						'warn(`openModal(${String(name)})`);',
					].join('\n'),
				}),
			},
			catalog,
			{ modals },
		);

		assert.deepEqual(warnings, []);
	});

	it('warns about a modal name it cannot resolve, and adds the modals that the config names', () => {
		const { keys, warnings } = extract(
			{
				...modalFiles,
				[APP]: vue({ script: 'uiStore.openModal(props.modalName);' }),
			},
			catalog,
			{ modals, extraModals: ['UNOPENED_MODAL_KEY'] },
		);

		assert.deepEqual(Object.keys(keys), ['unopened.title']);
		assert.deepEqual(warnings, [
			`${APP}:2: cannot resolve the modal of openModal(props.modalName)`,
		]);
	});
});

describe('linked keys', () => {
	it('adds the keys that an included key links to, also through a chain', () => {
		const catalog = {
			'_reusable.save': 'Save',
			'_reusable.base': 'Base',
			'button.save': '@:_reusable.save',
			'_reusable.middle': '@.lower:_reusable.base',
			'button.other': '@:_reusable.middle',
		};
		const { keys } = extract(
			{ [APP]: vue({ script: "baseText('button.save');\nbaseText('button.other');" }) },
			catalog,
		);

		assert.deepEqual(Object.keys(keys), Object.keys(catalog));
	});
});

function capture() {
	const output = { stdout: '', stderr: '' };
	return {
		output,
		stdout: { write: (text) => (output.stdout += text) },
		stderr: { write: (text) => (output.stderr += text) },
	};
}

describe('command line', () => {
	function fixtureWithWarning() {
		return createFixture({
			[APP]: vue({ script: "baseText('a.key');\nbaseText(dynamicKey);" }),
			'en.json': JSON.stringify({ 'a.key': 'A', 'b.key': 'B' }),
		});
	}

	it('prints the keys as JSON on stdout and only the key count on stderr', () => {
		const root = fixtureWithWarning();
		const io = capture();

		const code = run({ argv: [join(root, 'en.json')], root, config: config(), ...io });

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout), { 'a.key': 'A' });
		assert.equal(io.output.stderr, 'Kept 1 of 2 keys.\n');
	});

	it('prints the warnings on stderr with --warnings', () => {
		const root = fixtureWithWarning();
		const io = capture();

		const code = run({
			argv: ['--warnings', join(root, 'en.json')],
			root,
			config: config(),
			...io,
		});

		assert.equal(code, 0);
		assert.deepEqual(JSON.parse(io.output.stdout), { 'a.key': 'A' });
		assert.equal(
			io.output.stderr,
			`Kept 1 of 2 keys.\n1 warning:\n  ${APP}:3: cannot resolve the key of baseText(dynamicKey)\n`,
		);
	});

	it('gives the texts of a group as dotted keys, for a link and for a template literal', () => {
		const root = createFixture({
			[APP]: vue({
				script:
					"baseText('button.cancel');\nbaseText(`_reusableDynamicText.oauth2.${parameterName}`);",
			}),
			'en.json': JSON.stringify({
				'button.cancel': '@:_reusableBaseText.cancel',
				_reusableBaseText: { cancel: 'Cancel', unused: 'Unused' },
				_reusableDynamicText: { oauth2: { clientId: 'Client ID' } },
			}),
		});
		const io = capture();

		const code = run({ argv: [join(root, 'en.json')], root, config: config(), ...io });

		assert.equal(code, 0);
		assert.deepEqual(Object.entries(JSON.parse(io.output.stdout)), [
			['button.cancel', '@:_reusableBaseText.cancel'],
			['_reusableBaseText.cancel', 'Cancel'],
			['_reusableDynamicText.oauth2.clientId', 'Client ID'],
		]);
		assert.equal(io.output.stderr, 'Kept 3 of 4 keys.\n');
	});

	it('fails with the usage for an unknown option', () => {
		const io = capture();

		const code = run({ argv: ['--verbose', 'en.json'], root: tmpdir(), config: config(), ...io });

		assert.equal(code, 1);
		assert.match(io.output.stderr, /Usage:/);
	});

	it('fails when the input is not a JSON object', () => {
		const root = createFixture({ 'en.json': '[]' });
		const io = capture();

		const code = run({ argv: [join(root, 'en.json')], root, config: config(), ...io });

		assert.equal(code, 1);
		assert.equal(io.output.stdout, '');
		assert.match(io.output.stderr, /must contain a JSON object/);
	});

	it('fails when a value of the input is not a text or an object', () => {
		const root = createFixture({ 'en.json': JSON.stringify({ group: { 'a.key': 1 } }) });
		const io = capture();

		const code = run({ argv: [join(root, 'en.json')], root, config: config(), ...io });

		assert.equal(code, 1);
		assert.equal(io.output.stdout, '');
		assert.match(
			io.output.stderr,
			/en\.json: the value of "group\.a\.key" must be a text or an object\.\n$/,
		);
	});

	it('fails with the usage when the input path is missing', () => {
		const io = capture();

		const code = run({ argv: [], root: tmpdir(), config: config(), ...io });

		assert.equal(code, 1);
		assert.match(
			io.output.stderr,
			/Usage: node scripts\/i18n\/extract-canvas-only-keys\/extract-canvas-only-keys\.mjs \[--warnings\] <en\.json>/,
		);
	});
});

describe('design-system keys', () => {
	it('adds each design-system key with the designSystem. prefix after the editor keys', () => {
		const root = createFixture({
			[APP]: vue({ script: "i18n.baseText('a.key');" }),
			'en.json': JSON.stringify({ 'a.key': 'A', 'unused.key': 'Unused' }),
		});
		const io = capture();

		const code = run({
			argv: [join(root, 'en.json')],
			root,
			config: config(),
			designSystemCatalog: { 'generic.cancel': 'Cancel', 'tags.showMore': '+{count} more' },
			...io,
		});

		assert.equal(code, 0);
		assert.deepEqual(Object.entries(JSON.parse(io.output.stdout)), [
			['a.key', 'A'],
			['designSystem.generic.cancel', 'Cancel'],
			['designSystem.tags.showMore', '+{count} more'],
		]);
		assert.equal(io.output.stderr, 'Kept 1 of 2 keys.\nAdded 2 design-system keys.\n');
	});

	it('reads the design-system catalog from the TypeScript file', async () => {
		const root = createFixture({
			[DESIGN_SYSTEM_CATALOG_PATH]:
				"import type { N8nLocale } from '../../types';\n\nexport default { 'generic.cancel': 'Cancel' } as N8nLocale;\n",
		});

		assert.deepEqual(await loadDesignSystemCatalog(root), { 'generic.cancel': 'Cancel' });
	});

	it('fails when a design-system message is not a text', async () => {
		const root = createFixture({
			[DESIGN_SYSTEM_CATALOG_PATH]:
				"export default { 'tags.showMore': (count: number) => `+${count} more` };\n",
		});

		await assert.rejects(loadDesignSystemCatalog(root), /"tags.showMore" must be a text/);
	});

	it('reads the catalog of this checkout, where each message is a text', async () => {
		const repositoryRoot = fileURLToPath(new URL('../../..', import.meta.url));
		const catalog = await loadDesignSystemCatalog(repositoryRoot);

		assert.ok(Object.keys(catalog).length > 0);
	});
});
