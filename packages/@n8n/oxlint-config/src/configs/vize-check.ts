/**
 * Shared `vize check` config for the type check of the frontend packages.
 *
 * Vize type-checks the script blocks and the templates of SFCs and the plain
 * `.ts` files, so it replaces `vue-tsc --noEmit`. It checks with TypeScript 7
 * (`@typescript/native`). Vize 0.715.0 does not find that runtime by itself,
 * so this config gives its path as `typeChecker.corsaPath`.
 *
 * A package passes a config file that default-exports `vizeCheckConfig()` to
 * `vize check -c <file>`. Without `-c`, Vize loads the package's
 * `vite.config.ts`. Vize does not read a file named `vize.config.*` as a `-c`
 * file, so do not use that name. A package changes a setting through
 * `typeChecker`, for example `vizeCheckConfig({ typeChecker: { tsconfig:
 * 'tsconfig.app.json' } })`. Without `tsconfig`, Vize follows the
 * `references` of `tsconfig.json`.
 *
 * Before you run the check, build `@n8n/oxlint-config` with its
 * `build:lint-config` task, and build the dependencies of the package. Without
 * the dependencies, Vize stops with `Workspace package alias overlaps another
 * package link` and checks nothing. Turbo's `typecheck` task builds both first.
 *
 * Before you raise the `vize` pin, do the checks in
 * `scripts/lint-parity/OXLINT_MIGRATION_BLOCKERS.md`, "Raise the Vize pin".
 */

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

export interface VizeCheckOptions {
	/** Overrides for Vize's `typeChecker` settings, for example `{ tsconfig: 'tsconfig.app.json' }`. */
	typeChecker?: Record<string, unknown>;
}

export interface VizeCheckConfig {
	vue: {
		typeChecker: { corsaPath: string } & Record<string, unknown>;
	};
}

const TYPESCRIPT_NATIVE_PACKAGE = '@typescript/native';

/**
 * Finds the TypeScript 7 executable. `@typescript/native` installs it in the
 * optional dependency `@typescript/typescript-<platform>-<arch>`.
 */
const resolveCorsaPath = (): string => {
	const platformPackage = `@typescript/typescript-${process.platform}-${process.arch}`;
	const executableName = process.platform === 'win32' ? 'tsc.exe' : 'tsc';
	const require = createRequire(import.meta.url);

	let platformManifest: string;
	try {
		const nativeRequire = createRequire(
			require.resolve(`${TYPESCRIPT_NATIVE_PACKAGE}/package.json`),
		);
		platformManifest = nativeRequire.resolve(`${platformPackage}/package.json`);
	} catch (error) {
		throw new Error(
			`vizeCheckConfig: cannot resolve ${platformPackage} through ${TYPESCRIPT_NATIVE_PACKAGE}. Run \`pnpm install\`, and make sure that pnpm installs the optional dependencies for this platform.`,
			{ cause: error },
		);
	}

	const executable = join(dirname(platformManifest), 'lib', executableName);
	if (!existsSync(executable)) {
		throw new Error(`vizeCheckConfig: the TypeScript 7 executable is missing at ${executable}.`);
	}
	return executable;
};

export const vizeCheckConfig = ({ typeChecker = {} }: VizeCheckOptions = {}): VizeCheckConfig => ({
	vue: {
		typeChecker: {
			corsaPath: resolveCorsaPath(),
			...typeChecker,
		},
	},
});

export default vizeCheckConfig;
