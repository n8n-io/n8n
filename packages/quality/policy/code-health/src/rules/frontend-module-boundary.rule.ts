import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';

import type { CodeHealthContext } from '../context.js';
import {
	findPackageJsonFiles,
	parsePackageJson,
	relativeDir,
} from '../utils/package-json-scanner.js';

const MODULE_DIR = /^packages\/modules\/[^/]+\/frontend$/;
const MODULE_PACKAGE_PREFIX = '@n8n/frontend-module-';
const SDK_PACKAGE = '@n8n/frontend-module-sdk';
const SHELL_PACKAGE = 'n8n-editor-ui';

/**
 * A frontend module must not depend on another module or on the editor shell.
 *
 * The shared Oxlint layer bans the imports, but a disable comment can silence it.
 * After a module declares the dependency, pnpm links it, so the import resolves,
 * typechecks and passes `turbo boundaries`. The manifest entry is then the only signal.
 */
export class FrontendModuleBoundaryRule extends BaseRule<CodeHealthContext> {
	readonly id = 'frontend-module-boundary';
	readonly name = 'Frontend Module Boundary';
	readonly description =
		'Detect frontend modules that declare a dependency on another frontend module or on the editor shell';
	readonly severity = 'error' as const;

	async analyze(context: CodeHealthContext): Promise<Violation[]> {
		const { rootDir } = context;
		const manifests = (await findPackageJsonFiles(rootDir))
			.filter((filePath) => MODULE_DIR.test(relativeDir(rootDir, filePath)))
			.map(parsePackageJson);

		return manifests.flatMap(({ filePath, packageName, deps }) =>
			deps
				.filter(({ name }) => isForbidden(name))
				.map(({ name, section, line }) =>
					this.createViolation(
						filePath,
						line,
						5,
						`${packageName} lists ${name} in ${section}. A frontend module must not depend on ${name === SHELL_PACKAGE ? 'the editor shell' : 'another frontend module'}.`,
						`Remove ${name}. Move the shared code to an L0 to L2 package, such as @n8n/stores or @n8n/composables, or use a contribution surface or a capability of ${SDK_PACKAGE}. See packages/@n8n/module-cli/frontend-module-guide.md.`,
					),
				),
		);
	}
}

function isForbidden(name: string): boolean {
	return name === SHELL_PACKAGE || (name.startsWith(MODULE_PACKAGE_PREFIX) && name !== SDK_PACKAGE);
}
