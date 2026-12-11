import { SDK_IMPORTABLE_FUNCTIONS } from '@n8n/workflow-sdk';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// Pin the experimental API. Verify its contract before upgrading.
export const SANDBOX_TYPESCRIPT_VERSION = '7.0.2';

/**
 * Ambient declarations for the SDK functions that `build.mjs` sets as globals.
 * The diagnostics worker reads this file by name. Keep the name in sync with it.
 */
export const SDK_GLOBALS_FILENAME = 'sdk-globals.d.ts';

const SDK_MODULE = '@n8n/workflow-sdk';

/** Names that a workflow file can use without an import. `build.mjs` builds the same list. */
export const SDK_GLOBAL_NAMES: readonly string[] = [
	...new Set<string>([...SDK_IMPORTABLE_FUNCTIONS, 'workflow']),
];

// A declaration file without imports or exports is a script, so each `declare const` is a global.
// An import in a workflow file shadows the global of the same name.
export const SDK_GLOBALS_DTS = [
	`// SDK functions that build.mjs sets as globals. The import from '${SDK_MODULE}' is optional.`,
	...SDK_GLOBAL_NAMES.map(
		(name) => `declare const ${name}: typeof import('${SDK_MODULE}').${name};`,
	),
	'',
].join('\n');

const TSCONFIG = {
	compilerOptions: {
		strict: true,
		// The SDK types mark onTrue/onFalse as optional. They are present at runtime.
		strictNullChecks: false,
		noEmit: true,
		target: 'ES2022',
		types: ['node'],
		module: 'ES2022',
		moduleResolution: 'bundler',
		esModuleInterop: true,
		skipLibCheck: true,
	},
	include: ['src/**/*.ts', 'chunks/**/*.ts', SDK_GLOBALS_FILENAME],
};

export const TSCONFIG_JSON = JSON.stringify(TSCONFIG, null, 2);

export const WORKFLOW_DIAGNOSTICS_FILENAME = 'workflow-diagnostics.mts';

export async function loadWorkflowDiagnosticsWorker(): Promise<string> {
	return await readFile(resolve(__dirname, '../../assets', WORKFLOW_DIAGNOSTICS_FILENAME), 'utf8');
}
