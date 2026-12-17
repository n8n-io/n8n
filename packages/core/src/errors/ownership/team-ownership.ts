import type { ErrorEvent, StackFrame } from '@sentry/core';

import { CLI_FRAME_ROOTS, OWNERSHIP_RULES, PACKAGE_DIRS } from './team-ownership.generated';

/** The `team` tag value when no OWNERS rule matches the event. */
export const UNOWNED_TEAM = 'unowned';

const APP_PREFIX = 'app:///';
const CLI_DIR = 'packages/cli';

/**
 * Frames of the error reporter itself. Errors that it creates from a string
 * start here, so these frames tell nothing about the owner.
 */
const IGNORED_REPO_PATHS = [
	'packages/core/src/errors/error-reporter.',
	'packages/core/dist/errors/error-reporter.',
];

const MAX_CACHED_PATHS = 1000;

type OwnershipData = {
	packageDirs: Readonly<Record<string, string>>;
	cliFrameRoots: readonly string[];
	rules: ReadonlyArray<readonly [pattern: string, team: string]>;
};

/**
 * Finds the owning team of backend Sentry events. It maps the file path of a
 * stack frame to a path in the repository, and then applies the OWNERS rules
 * that `.github/scripts/owners/sentry-ownership.mjs` generates.
 */
export class TeamOwnership {
	private readonly cliFrameRoots: Set<string>;

	/** Repository path -> team. Bounded, because `beforeSend` runs on every event. */
	private readonly teamByRepoPath = new Map<string, string>();

	constructor(
		private readonly data: OwnershipData = {
			packageDirs: PACKAGE_DIRS,
			cliFrameRoots: CLI_FRAME_ROOTS,
			rules: OWNERSHIP_RULES,
		},
	) {
		this.cliFrameRoots = new Set(data.cliFrameRoots);
	}

	/**
	 * Converts a stack frame file path into a path relative to the repository
	 * root, e.g. `packages/core/src/foo.ts`. Returns `undefined` for frames of
	 * third-party dependencies and of Node.js internals.
	 *
	 * Frame paths have one of these forms:
	 * - `app:///<package name>/<path>` for workspace packages in the docker image
	 * - `app:///<src|dist|bin>/<path>` for the cli package in the docker image
	 * - `<checkout>/packages/<dir>/<path>` when n8n runs from a repository checkout
	 */
	toRepoPath(filename: string): string | undefined {
		const path = filename.replaceAll('\\', '/');

		if (path.startsWith(APP_PREFIX)) {
			const rest = path.slice(APP_PREFIX.length);
			const segments = rest.split('/', 3);
			const packageName = segments[0].startsWith('@')
				? `${segments[0]}/${segments[1]}`
				: segments[0];
			const packageDir = Object.hasOwn(this.data.packageDirs, packageName)
				? this.data.packageDirs[packageName]
				: undefined;
			if (packageDir !== undefined && packageDir !== CLI_DIR) {
				return `${packageDir}/${rest.slice(packageName.length + 1)}`;
			}
			if (this.cliFrameRoots.has(segments[0]) && segments.length > 1) {
				return `${CLI_DIR}/${rest}`;
			}
			return undefined;
		}

		if (path.includes('/node_modules/')) return undefined;
		const index = path.lastIndexOf('/packages/');
		return index === -1 ? undefined : path.slice(index + 1);
	}

	/** The team of the last OWNERS rule that matches the path, or `unowned`. */
	teamForRepoPath(repoPath: string): string {
		const cached = this.teamByRepoPath.get(repoPath);
		if (cached !== undefined) return cached;

		let team = UNOWNED_TEAM;
		const { rules } = this.data;
		for (let i = rules.length - 1; i >= 0; i--) {
			const [pattern, ruleTeam] = rules[i];
			if (pattern.endsWith('/') ? repoPath.startsWith(pattern) : repoPath === pattern) {
				team = ruleTeam;
				break;
			}
		}

		if (this.teamByRepoPath.size >= MAX_CACHED_PATHS) this.teamByRepoPath.clear();
		this.teamByRepoPath.set(repoPath, team);
		return team;
	}

	/**
	 * The team that owns the event: the owner of the innermost stack frame that
	 * is n8n code. The main exception is checked first, then its causes.
	 * Returns `unowned` when no frame is n8n code or no rule matches.
	 */
	teamForEvent(event: ErrorEvent): string {
		const exceptions = event.exception?.values ?? [];
		// Sentry puts the main exception last, after its causes.
		for (let i = exceptions.length - 1; i >= 0; i--) {
			const repoPath = this.findInnermostRepoPath(exceptions[i].stacktrace?.frames);
			if (repoPath !== undefined) return this.teamForRepoPath(repoPath);
		}
		return UNOWNED_TEAM;
	}

	private findInnermostRepoPath(frames: StackFrame[] | undefined): string | undefined {
		if (!frames) return undefined;
		// Sentry orders frames from the outermost call to the innermost call.
		for (let i = frames.length - 1; i >= 0; i--) {
			const filename = frames[i].filename;
			if (!filename) continue;
			const repoPath = this.toRepoPath(filename);
			if (repoPath === undefined) continue;
			if (IGNORED_REPO_PATHS.some((ignored) => repoPath.startsWith(ignored))) continue;
			return repoPath;
		}
		return undefined;
	}
}
