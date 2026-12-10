import { BaseRule } from '@n8n/rules-engine';
import type { Violation } from '@n8n/rules-engine';
import * as path from 'node:path';

import type { CodeHealthContext } from '../context.js';
import { parsePnpmLock } from '../utils/pnpm-lock-parser.js';

const DEFAULT_LIBS = ['vue', 'pinia'];

/**
 * The editor bundles the shell and each `packages/modules/<name>/frontend` package into one app.
 * That app must hold one copy of `vue` and one copy of `pinia`. A component that a second copy of
 * `vue` renders has no reactivity in the app, and a store that a second copy of `pinia` defines is
 * not the store that the shell reads.
 *
 * A second resolved version in `pnpm-lock.yaml` is the first sign of a second copy. This rule
 * reads versions and not peer contexts: one version of `vue` has more than one peer context in
 * the lockfile, because the packages on the TypeScript tooling catalog give it a different
 * `typescript` peer.
 */
export class FrontendSingleVersionRule extends BaseRule<CodeHealthContext> {
	readonly id = 'frontend-single-version';
	readonly name = 'Frontend Single Version';
	readonly description = 'vue and pinia must each resolve to exactly one version in pnpm-lock.yaml';
	readonly severity = 'error' as const;

	analyze({ rootDir }: CodeHealthContext): Violation[] {
		const options = this.getOptions();
		const lockFile = (options.lockFile as string) ?? 'pnpm-lock.yaml';
		const libs = (options.libs as string[]) ?? DEFAULT_LIBS;

		const { resolvedVersions } = parsePnpmLock(rootDir, lockFile);
		const lockPath = path.join(rootDir, lockFile);

		return libs.flatMap((lib) => {
			const versions = [...(resolvedVersions.get(lib) ?? [])].sort();
			if (versions.length <= 1) return [];

			return [
				this.createViolation(
					lockPath,
					1,
					1,
					`"${lib}" resolves to ${versions.length} versions: ${versions.join(', ')}.`,
					`Run \`pnpm why -r ${lib}\` to find the package that brings in the second version. In a workspace package, use the "catalog:frontend" entry. For a third-party package, add an override in pnpm-workspace.yaml.`,
				),
			];
		});
	}
}
