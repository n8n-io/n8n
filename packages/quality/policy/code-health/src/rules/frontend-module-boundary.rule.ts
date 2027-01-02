import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import * as fs from 'node:fs';
import * as path from 'node:path';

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

/** The package name in `workspace:<name>@<range>` or `npm:<name>@<range>`. */
const ALIAS_NAME = /^(?:workspace|npm):(@?[^@]+)/;
/** The directory in `workspace:<path>`, `link:<path>` or `file:<path>`. */
const ALIAS_PATH = /^(?:workspace:(?=\.)|link:|file:)(.+)$/;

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
			deps.flatMap(({ name, version, section, line }) => {
				const target = [name, resolveAlias(version, path.dirname(filePath))].find(isForbidden);
				if (!target) return [];

				const entry = target === name ? name : `${target} as ${name}`;
				const kind = target === SHELL_PACKAGE ? 'the editor shell' : 'another frontend module';
				return this.createViolation(
					filePath,
					line,
					5,
					`${packageName} lists ${entry} in ${section}. A frontend module must not depend on ${kind}.`,
					`Remove ${name}. Move the shared code to an L0 to L2 package, such as @n8n/stores or @n8n/composables, or use a contribution surface or a capability of ${SDK_PACKAGE}. See packages/@n8n/module-cli/frontend-module-guide.md.`,
				);
			}),
		);
	}
}

/** The name of the package that pnpm links for this version, when the version names one. */
function resolveAlias(version: string, packageDir: string): string {
	const target = ALIAS_PATH.exec(version)?.[1];
	if (target) {
		const manifest = path.resolve(packageDir, target, 'package.json');
		return fs.existsSync(manifest) ? parsePackageJson(manifest).packageName : '';
	}
	return ALIAS_NAME.exec(version)?.[1] ?? '';
}

function isForbidden(name: string): boolean {
	return name === SHELL_PACKAGE || (name.startsWith(MODULE_PACKAGE_PREFIX) && name !== SDK_PACKAGE);
}
