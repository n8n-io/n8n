import { DeploymentConfig, SecurityConfig } from '@n8n/config';
import { Container } from '@n8n/di';
import type {
	IExecuteFunctions,
	INodeExecutionData,
	NodeParameterValueType,
	ResolvedFilePath,
} from 'n8n-workflow';
import { execFileSync } from 'node:child_process';
import type { PathLike } from 'node:fs';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import type * as FsPromises from 'node:fs/promises';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, sep } from 'node:path';
import type { MockProxy } from 'jest-mock-extended';
import { mock } from 'jest-mock-extended';

import { fileUrlToGitPath, Git } from '../Git.node';

// Unlike Git.node.test.ts, this suite intentionally does NOT mock simple-git or the
// filesystem: it runs real git against a throwaway repository so it exercises how the
// node actually handles repository-local git config end to end.

// Fixtures run git with the host's global and system config out of the way, so hooks,
// trace2 listeners and commit signing configured on a developer machine cannot reach them.
const runGit = (args: string[]) =>
	execFileSync('git', args, {
		env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
	});

const gitConfig = (repo: string, key: string, value: string) =>
	runGit(['-C', repo, 'config', key, value]);

// git can still be writing into `.git` when a test ends, which makes a single-pass
// recursive remove fail with ENOTEMPTY.
const removeFixture = async (dir: string) =>
	await rm(dir, { recursive: true, force: true, maxRetries: 5 });

const configValue = (repo: string, key: string): string | undefined => {
	try {
		return runGit(['-C', repo, 'config', '--get', key]).toString().trim();
	} catch {
		return undefined;
	}
};

const branchesOf = (repo: string) => runGit(['-C', repo, 'for-each-ref', 'refs/heads']).toString();

const commitSubject = (repo: string, ref: string) =>
	runGit(['-C', repo, 'log', '--format=%s', '-1', ref]).toString().trim();

const errorOf = (result: INodeExecutionData[][]) => (result[0][0].json as { error?: string }).error;

// jest runs this suite inside a vm realm, so an error raised by `node:fs` is not an
// `instanceof Error` here. Match on `code` alone, and hand the node under test an error
// built in this realm, which its own `instanceof Error` check does recognise.
const isMissingPathError = (error: unknown) =>
	(error as NodeJS.ErrnoException | null)?.code === 'ENOENT';

jest.mock('node:fs/promises', () => {
	const actual = jest.requireActual<typeof FsPromises>('node:fs/promises');
	const inRealm =
		<T extends (...args: never[]) => Promise<unknown>>(fn: T) =>
		async (...args: Parameters<T>) =>
			await fn(...args).catch((error: NodeJS.ErrnoException) => {
				throw Object.assign(new Error(error.message), { code: error.code });
			});
	return { ...actual, lstat: inRealm(actual.lstat), stat: inRealm(actual.stat) };
});

const missingPathError = (path: string) =>
	Object.assign(new Error(`ENOENT: no such file or directory, realpath '${path}'`), {
		code: 'ENOENT',
	});

// Mirrors the production helper in packages/core so relative references resolve through
// symlinks the way they do at runtime.
const resolveRealPath = async (path: string): Promise<ResolvedFilePath> => {
	if (Buffer.byteLength(path) > 4096) {
		throw Object.assign(new Error('ENAMETOOLONG: path too long'), { code: 'ENAMETOOLONG' });
	}
	try {
		return (await realpath(path)) as ResolvedFilePath;
	} catch (error) {
		if (!isMissingPathError(error)) {
			throw error;
		}

		try {
			return join(await realpath(dirname(path)), basename(path)) as ResolvedFilePath;
		} catch (parentError) {
			if (!isMissingPathError(parentError)) {
				throw parentError;
			}
			// The parent is missing too. Report it for the path asked about, so the node's
			// own missing-parent walk takes over from here.
			throw missingPathError(path);
		}
	}
};

const [gitMajor, gitMinor] = (/(\d+)\.(\d+)/.exec(runGit(['--version']).toString()) ?? [])
	.slice(1)
	.map(Number);
const gitHonorsNoLazyFetch = gitMajor > 2 || (gitMajor === 2 && gitMinor >= 44);

const blockedFilePattern = new RegExp(new SecurityConfig().blockFilePatterns);

/**
 * Context for the reference-validation suite. `allowedRoot` stands in for
 * `N8N_RESTRICT_FILE_ACCESS_TO`, and the block predicate also applies the default `.git`
 * pattern, which is what makes the git-directory checks load bearing. Omit `allowedRoot` to
 * block nothing. The config-handling suite has its own, simpler `buildContext`.
 */
const buildAllowedRootContext = (
	operation: string,
	repositoryPath: string,
	parameters: Record<string, NodeParameterValueType | object> = {},
	allowedRoot?: string,
): MockProxy<IExecuteFunctions> => {
	const ctx = mock<IExecuteFunctions>({
		getInputData: jest.fn(() => [{ json: {} }]),
		// Swallow the expected failure so we can assert on the side effect.
		continueOnFail: jest.fn(() => true),
		getNodeParameter: jest.fn(),
		helpers: {
			returnJsonArray: jest.fn((data: any[]) => data.map((item: any) => ({ json: item }))),
			resolvePath: jest.fn(resolveRealPath),
			// The configured `N8N_BLOCK_FILE_PATTERNS`, which by default rejects every path with
			// a `.git` component, on top of the opt-in allowed root.
			isFilePathBlocked: jest.fn(
				(path: string) =>
					blockedFilePattern.test(path) ||
					(allowedRoot === undefined
						? false
						: !(path === allowedRoot || path.startsWith(allowedRoot + sep))),
			),
			resolveStagingBaseForTarget: jest.fn(async () => allowedRoot as ResolvedFilePath),
			pinDirectory: jest.fn(async () => null),
			assertNoSymlinkInPath: jest.fn(async () => {}),
			ensureParentDirectoryWithoutFollowingSymlinks: jest.fn(async () => {}),
		},
	});
	ctx.getNodeParameter.mockImplementation(
		(
			name: string,
			_itemIndex: number,
			fallbackValue?: NodeParameterValueType,
		): NodeParameterValueType | object => {
			switch (name) {
				case 'operation':
					return operation;
				case 'repositoryPath':
					return repositoryPath;
				case 'options':
					return parameters.options ?? {};
				default:
					if (Object.hasOwn(parameters, name)) {
						return parameters[name];
					}
					return fallbackValue ?? '';
			}
		},
	);
	return ctx;
};

const initRepository = (dir: string) => {
	runGit(['init', '-q', '-b', 'main', dir]);
	gitConfig(dir, 'user.email', 'test@example.com');
	gitConfig(dir, 'user.name', 'Test');
};

describe('fileUrlToGitPath', () => {
	it('keeps a Windows drive letter in the authority position only on Windows', () => {
		// On POSIX git reads `C:` as a named authority and opens the path after it, so the
		// drive-letter shortcut must not accept it there.
		if (process.platform === 'win32') {
			expect(fileUrlToGitPath('file://C:/repo')).toBe('C:/repo');
		} else {
			expect(() => fileUrlToGitPath('file://C:/repo')).toThrow();
		}
	});

	it('rejects a named host authority', () => {
		expect(() => fileUrlToGitPath('file://server/share')).toThrow();
	});

	it('strips an empty or localhost authority', () => {
		expect(fileUrlToGitPath('file:///abs/repo')).toBe('/abs/repo');
		expect(fileUrlToGitPath('file://localhost/abs/repo')).toBe('/abs/repo');
	});
});

describe('Git Node command-config handling', () => {
	let gitNode: Git;
	let repoDir: string;
	let marker: string;
	let additionalDirs: string[];

	const buildContext = (
		operation: string,
		repositoryPath: string,
		parameters: Record<string, NodeParameterValueType | object> = {},
		isFilePathBlocked: (path: string) => boolean = () => false,
	): MockProxy<IExecuteFunctions> => {
		const ctx = mock<IExecuteFunctions>({
			getInputData: jest.fn(() => [{ json: {} }]),
			// Swallow the expected network failure so we can assert on the side effect.
			continueOnFail: jest.fn(() => true),
			getNodeParameter: jest.fn(),
			helpers: {
				returnJsonArray: jest.fn((data: any[]) => data.map((item: any) => ({ json: item }))),
				resolvePath: jest.fn(async (path: string) => (await realpath(path)) as ResolvedFilePath),
				isFilePathBlocked: jest.fn(isFilePathBlocked),
			},
		});
		ctx.getNodeParameter.mockImplementation(
			(
				name: string,
				_itemIndex: number,
				fallbackValue?: NodeParameterValueType,
			): NodeParameterValueType | object => {
				switch (name) {
					case 'operation':
						return operation;
					case 'repositoryPath':
						return repositoryPath;
					case 'options':
						return parameters.options ?? {};
					default:
						if (Object.hasOwn(parameters, name)) {
							return parameters[name];
						}
						return fallbackValue ?? '';
				}
			},
		);
		return ctx;
	};

	beforeEach(async () => {
		gitNode = new Git();
		Container.set(DeploymentConfig, mock<DeploymentConfig>({ type: 'default' }));
		Container.set(
			SecurityConfig,
			mock<SecurityConfig>({
				disableBareRepos: true,
				enableGitNodeHooks: false,
				enableGitNodeAllConfigKeys: false,
			}),
		);
		// git reports realpath'd directories, so the fixture root has to be one too.
		repoDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-cfg-')));
		marker = join(repoDir, 'command-ran');
		additionalDirs = [];
		initRepository(repoDir);
	});

	afterEach(async () => {
		await Promise.all([repoDir, ...additionalDirs].map(removeFixture));
	});

	const git = (...args: string[]) => runGit(['-C', repoDir, ...args]);

	// The node runs git with a replaced environment that has no PATH.
	const markerCommand = () =>
		`${JSON.stringify(process.execPath)} -e "require('node:fs').writeFileSync(process.argv[1], '')" ${JSON.stringify(marker)}`;

	it('does not run command-bearing repo-local git config on fetch', async () => {
		// A repository-local sshCommand that git would otherwise run when talking to an
		// ssh remote, plus an ssh remote to trigger it.
		gitConfig(repoDir, 'core.sshCommand', `touch ${marker} #`);
		runGit(['-C', repoDir, 'remote', 'add', 'origin', 'ssh://git@127.0.0.1:22/x.git']);

		const result = await gitNode.execute.call(buildContext('fetch', repoDir));

		expect(existsSync(marker)).toBe(false);
		// The fetch reached the network and failed; proves git actually ran, so the
		// assertion above is not vacuously green.
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	it('still runs ssh for ssh remotes (pinning the default does not break it)', async () => {
		// With no repository-local sshCommand set, a plain ssh remote should still reach
		// ssh and fail with a connection error, not with git unable to launch ssh at all.
		runGit(['-C', repoDir, 'remote', 'add', 'origin', 'ssh://git@127.0.0.1:22/x.git']);

		const result = await gitNode.execute.call(buildContext('fetch', repoDir));
		const error = (result[0][0].json as { error?: string }).error ?? '';

		expect(error.length).toBeGreaterThan(0);
		// The empty-value regression makes git try to run an empty command:
		// "cannot run : No such file or directory". Match that exact signature rather than
		// a bare "cannot run", which would also fire if ssh itself were missing from PATH.
		expect(error).not.toMatch(/cannot run :/);
	});

	it('does not run command-bearing repo-local git config on status', async () => {
		// A second, network-free key proves the mechanism generalizes beyond sshCommand.
		runGit(['-C', repoDir, 'commit', '-q', '--allow-empty', '-m', 'init']);
		// A worktree file makes `git status` scan the working tree, which is what queries
		// the fsmonitor program (git may skip it on a trivial, unchanged index).
		writeFileSync(join(repoDir, 'tracked'), 'x');
		gitConfig(repoDir, 'core.fsmonitor', `touch ${marker}`);

		const result = await gitNode.execute.call(buildContext('status', repoDir));

		expect(existsSync(marker)).toBe(false);
		// status succeeded (no error), proving git ran and would have queried fsmonitor.
		expect((result[0][0].json as { error?: unknown }).error).toBeUndefined();
	});

	it('rejects a repo-local clean filter before add', async () => {
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt filter=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'content');
		gitConfig(repoDir, 'filter.poc.clean', `${markerCommand()}; cat`);

		const result = await gitNode.execute.call(
			buildContext('add', repoDir, { pathsToAdd: 'payload.txt' }),
		);

		expect(existsSync(marker)).toBe(false);
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	it('rejects a clean filter included from repository config', async () => {
		const includedConfig = join(repoDir, 'included-config');
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt filter=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'content');
		runGit(['config', '--file', includedConfig, 'filter.poc.clean', `${markerCommand()}; cat`]);
		gitConfig(repoDir, 'include.path', includedConfig);

		const result = await gitNode.execute.call(
			buildContext('add', repoDir, { pathsToAdd: 'payload.txt' }),
		);

		expect(existsSync(marker)).toBe(false);
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	it('rejects a repo-local smudge filter before switching branch', async () => {
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt filter=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'main');
		git('add', '.');
		git('commit', '-q', '-m', 'main');
		git('checkout', '-q', '-b', 'other');
		writeFileSync(join(repoDir, 'payload.txt'), 'other');
		git('commit', '-q', '-am', 'other');
		git('checkout', '-q', 'main');
		gitConfig(repoDir, 'filter.poc.smudge', `${markerCommand()}; cat`);

		const result = await gitNode.execute.call(
			buildContext('switchBranch', repoDir, {
				branchName: 'other',
				options: { createBranch: false },
			}),
		);

		expect(existsSync(marker)).toBe(false);
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	it('rejects a conditional include in repository config before commit', async () => {
		const branchConfig = join(repoDir, 'branch-config');
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt filter=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'main');
		git('add', '.');
		git('commit', '-q', '-m', 'main');
		git('branch', 'other');
		runGit(['config', '--file', branchConfig, 'filter.poc.clean', `${markerCommand()}; cat`]);
		gitConfig(repoDir, 'includeIf.onbranch:other.path', branchConfig);
		writeFileSync(join(repoDir, 'payload.txt'), 'edit');

		const result = await gitNode.execute.call(
			buildContext('commit', repoDir, {
				message: 'change',
				options: { branch: 'other', files: true, pathsToAdd: 'payload.txt' },
			}),
		);

		expect(existsSync(marker)).toBe(false);
		expect(errorOf(result)).toMatch(/includeif\.onbranch:other\.path/);
		expect(git('branch', '--show-current').toString().trim()).toBe('main');
	});

	it('rejects a repo-local process filter before add', async () => {
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt filter=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'content');
		gitConfig(repoDir, 'filter.poc.process', markerCommand());

		const result = await gitNode.execute.call(
			buildContext('add', repoDir, { pathsToAdd: 'payload.txt' }),
		);

		expect(existsSync(marker)).toBe(false);
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	describe('nested repositories', () => {
		const createCommittedRepository = (dir: string) => {
			initRepository(dir);
			writeFileSync(join(dir, 'data.txt'), 'v1');
			runGit(['-C', dir, 'add', '.']);
			runGit(['-C', dir, 'commit', '-q', '-m', 'init']);
		};

		const addFilter = (dir: string, { withKey = true } = {}) => {
			if (withKey) {
				gitConfig(dir, 'filter.poc.clean', `${markerCommand()}; cat`);
			}
			writeFileSync(join(dir, '.gitattributes'), 'data.txt filter=poc\n');
			writeFileSync(join(dir, 'data.txt'), 'v2');
		};

		const createNestedRepository = ({ withFilter = true } = {}) => {
			writeFileSync(join(repoDir, 'README'), 'outer');
			mkdirSync(join(repoDir, 'docs'));
			writeFileSync(join(repoDir, 'docs', 'index.md'), 'docs');
			const nestedDir = join(repoDir, 'vendor', 'lib');
			createCommittedRepository(nestedDir);
			git('add', '.');
			git('commit', '-q', '-m', 'outer');
			git('branch', 'other');
			addFilter(nestedDir, { withKey: withFilter });
			return nestedDir;
		};

		it.each([
			['status', '', {}],
			['status', 'docs', {}],
			['add', '', { pathsToAdd: '.' }],
			['commit', '', { message: 'change' }],
			['switchBranch', '', { branchName: 'other', options: { createBranch: false } }],
		])(
			'rejects a nested repository config key on %s (path "%s")',
			async (operation, subPath, parameters) => {
				createNestedRepository();

				const result = await gitNode.execute.call(
					buildContext(operation, join(repoDir, subPath), parameters),
				);

				expect(existsSync(marker)).toBe(false);
				expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
			},
		);

		it('rejects a nested repository config key when another gitlink names its work tree as git directory', async () => {
			const first = join(repoDir, 'a');
			const second = join(repoDir, 'b');
			createCommittedRepository(second);
			const commit = runGit(['-C', second, 'rev-parse', 'HEAD']).toString().trim();
			mkdirSync(join(second, 'objects'));
			mkdirSync(join(second, 'refs'));
			writeFileSync(join(second, 'HEAD'), 'ref: refs/heads/x\n');
			writeFileSync(join(second, 'config'), '[core]\n\tbare = false\n');
			mkdirSync(first);
			writeFileSync(join(first, '.git'), 'gitdir: ../b\n');
			for (const path of ['a', 'b']) {
				git('update-index', '--add', '--cacheinfo', `160000,${commit},${path}`);
			}
			addFilter(second);

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(existsSync(marker)).toBe(false);
			expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
		});

		it('rejects a config key in a repository nested inside a nested repository', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			const innerDir = join(nestedDir, 'deps', 'inner');
			createCommittedRepository(innerDir);
			runGit(['-C', nestedDir, 'add', 'deps/inner']);
			runGit(['-C', nestedDir, 'commit', '-q', '-m', 'inner gitlink']);
			addFilter(innerDir);

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(existsSync(marker)).toBe(false);
			expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
		});

		it('still runs status on a repository with a clean nested repository', async () => {
			createNestedRepository({ withFilter: false });

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it.each([
			['switchBranch', { branchName: 'other', options: { createBranch: false } }, undefined],
			[
				'commit',
				{ message: 'change', options: { branch: 'other' } },
				expect.stringMatching(/filter\.poc\.clean/),
			],
			['push', { options: { branch: 'other' } }, expect.stringMatching(/filter\.poc\.clean/)],
		])(
			'rejects a nested repository config key that only the target branch tracks on %s',
			async (operation, parameters, expectedError) => {
				writeFileSync(join(repoDir, 'README'), 'outer');
				git('add', 'README');
				git('commit', '-q', '-m', 'outer');
				git('checkout', '-q', '-b', 'other');
				const nestedDir = join(repoDir, 'vendor', 'lib');
				createCommittedRepository(nestedDir);
				git('add', 'vendor/lib');
				git('commit', '-q', '-m', 'gitlink');
				git('checkout', '-q', 'main');
				addFilter(nestedDir);

				const result = await gitNode.execute.call(buildContext(operation, repoDir, parameters));

				expect(existsSync(marker)).toBe(false);
				expect(errorOf(result)).toEqual(expectedError);
			},
		);

		it('still runs status when a file replaces the parent of a gitlink', async () => {
			createNestedRepository({ withFilter: false });
			rmSync(join(repoDir, 'vendor'), { recursive: true });
			writeFileSync(join(repoDir, 'vendor'), 'file');

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it('still runs status when submodule git directories hold a symlink loop', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			const modulesDir = join(nestedDir, '.git', 'modules');
			mkdirSync(modulesDir);
			symlinkSync(modulesDir, join(modulesDir, 'loop'));

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it('still runs status when many symlinks lead to the same submodule directories', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			const levels = Array.from({ length: 24 }, (_, level) =>
				join(nestedDir, '.git', 'chain', String(level)),
			);
			levels.forEach((level) => mkdirSync(level, { recursive: true }));
			symlinkSync(levels[0], join(nestedDir, '.git', 'modules'));
			for (let level = 0; level < levels.length - 1; level++) {
				symlinkSync(levels[level + 1], join(levels[level], 'a'));
				symlinkSync(levels[level + 1], join(levels[level], 'b'));
			}

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it('still runs status when a submodule directory is a symlink to itself', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			const modulesDir = join(nestedDir, '.git', 'modules');
			mkdirSync(modulesDir);
			symlinkSync(join(modulesDir, 'self'), join(modulesDir, 'self'));

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it('rejects submodule git directories nested too deep', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			mkdirSync(join(nestedDir, '.git', 'modules', ...Array<string>(40).fill('a')), {
				recursive: true,
			});

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toMatch(/Too many nested git repositories/);
		});

		it.each([
			['merge', { 'pull.rebase': 'false', 'merge.autoStash': 'true' }, undefined],
			['rebase', { 'pull.rebase': 'true', 'rebase.autoStash': 'true' }, /unstaged changes/],
			['pull setting', { 'pull.rebase': 'false', 'pull.autoStash': 'true' }, undefined],
		])(
			'does not use autostash on pull (%s)',
			async (_, config: Record<string, string>, expectedError?: RegExp) => {
				const remotesDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-remotes-')));
				additionalDirs.push(remotesDir);
				const upstream = join(remotesDir, 'upstream.git');
				const other = join(remotesDir, 'other');
				const source = join(remotesDir, 'source');
				createCommittedRepository(source);
				const sourceCommit = runGit(['-C', source, 'rev-parse', 'HEAD']).toString().trim();
				writeFileSync(join(repoDir, 'README'), 'outer');
				git('add', '.');
				git('commit', '-q', '-m', 'outer');
				runGit(['init', '-q', '--bare', '-b', 'main', upstream]);
				git('remote', 'add', 'origin', upstream);
				git('push', '-q', '-u', 'origin', 'main');
				runGit(['clone', '-q', upstream, other]);
				gitConfig(other, 'user.email', 'test@example.com');
				gitConfig(other, 'user.name', 'Test');
				runGit([
					'-C',
					other,
					'update-index',
					'--add',
					'--cacheinfo',
					`160000,${sourceCommit},vendor/x`,
				]);
				runGit(['-C', other, 'commit', '-q', '-m', 'add gitlink']);
				runGit(['-C', other, 'push', '-q']);

				const nestedDir = join(repoDir, 'vendor', 'x');
				runGit(['clone', '-q', source, nestedDir]);
				addFilter(nestedDir);
				writeFileSync(join(repoDir, 'README'), 'dirty');
				for (const [key, value] of Object.entries(config)) {
					gitConfig(repoDir, key, value);
				}

				const result = await gitNode.execute.call(buildContext('pull', repoDir));

				expect(existsSync(marker)).toBe(false);
				if (expectedError) {
					expect(errorOf(result)).toMatch(expectedError);
				} else {
					expect(errorOf(result)).toBeUndefined();
				}
			},
		);

		const addModuleGitDir = (nestedDir: string, name: string, { withKey = false } = {}) => {
			const gitDir = join(nestedDir, '.git', 'modules', name);
			mkdirSync(join(gitDir, '..'), { recursive: true });
			runGit(['init', '-q', '--bare', gitDir]);
			if (withKey) {
				runGit(['config', '--file', join(gitDir, 'config'), 'filter.poc.clean', 'true']);
			}
		};

		const longModuleName = 'a/b/c/d/e/f/g/h/i/j/k/l';

		it('still runs status on a submodule with a long name', async () => {
			addModuleGitDir(createNestedRepository({ withFilter: false }), longModuleName);

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toBeUndefined();
		});

		it('rejects a config key in a submodule with a long name', async () => {
			addModuleGitDir(createNestedRepository({ withFilter: false }), longModuleName, {
				withKey: true,
			});

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
		});

		it('rejects a config key in a submodule with a name segment called HEAD', async () => {
			addModuleGitDir(createNestedRepository({ withFilter: false }), 'a/HEAD/b', {
				withKey: true,
			});

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
		});

		it('rejects a config key in a symlinked submodule git directory', async () => {
			const nestedDir = createNestedRepository({ withFilter: false });
			const linkedGitDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-module-')));
			additionalDirs.push(linkedGitDir);
			runGit(['init', '-q', '--bare', linkedGitDir]);
			runGit(['config', '--file', join(linkedGitDir, 'config'), 'filter.poc.clean', 'true']);
			mkdirSync(join(nestedDir, '.git', 'modules'));
			symlinkSync(linkedGitDir, join(nestedDir, '.git', 'modules', 's'));

			const result = await gitNode.execute.call(buildContext('status', repoDir));

			expect(errorOf(result)).toMatch(/filter\.poc\.clean/);
		});

		it('does not push submodule commits on push', async () => {
			const remotesDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-remotes-')));
			additionalDirs.push(remotesDir);
			const submoduleRemote = join(remotesDir, 'sub.git');
			const outerRemote = join(remotesDir, 'outer.git');
			const source = join(remotesDir, 'source');
			createCommittedRepository(source);
			runGit(['clone', '-q', '--bare', source, submoduleRemote]);
			runGit(['init', '-q', '--bare', '-b', 'main', outerRemote]);
			runGit([
				'-C',
				repoDir,
				'-c',
				'protocol.file.allow=always',
				'submodule',
				'add',
				'-q',
				submoduleRemote,
				's',
			]);
			git('commit', '-q', '-m', 'add submodule');
			git('remote', 'add', 'origin', outerRemote);
			git('push', '-q', '-u', 'origin', 'main');
			const submoduleDir = join(repoDir, 's');
			gitConfig(submoduleDir, 'user.email', 'test@example.com');
			gitConfig(submoduleDir, 'user.name', 'Test');
			runGit(['-C', submoduleDir, 'commit', '-q', '--allow-empty', '-m', 'unpushed']);
			git('commit', '-q', '-am', 'bump submodule');
			gitConfig(repoDir, 'push.recurseSubmodules', 'on-demand');
			// With hooks enabled the node allows the file transport for push.
			Container.set(
				SecurityConfig,
				mock<SecurityConfig>({
					disableBareRepos: true,
					enableGitNodeHooks: true,
					enableGitNodeAllConfigKeys: false,
				}),
			);

			const result = await gitNode.execute.call(buildContext('push', repoDir));

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(submoduleRemote, 'HEAD')).toBe('init');
		});

		it('rejects a submodule config key before switching branch', async () => {
			// The submodule git directory lives in .git/modules/s, and the repository config turns
			// on submodule recursion. Only the submodule config holds the smudge filter.
			const source = join(repoDir, 'source');
			createCommittedRepository(source);
			const sourceCommit = runGit(['-C', source, 'rev-parse', 'HEAD']).toString().trim();
			const modulesDir = join(repoDir, '.git', 'modules');
			mkdirSync(modulesDir);
			cpSync(join(source, '.git'), join(modulesDir, 's'), { recursive: true });
			rmSync(source, { recursive: true });

			writeFileSync(join(repoDir, 'README'), 'main');
			git('add', 'README');
			git('commit', '-q', '-m', 'main');
			git('checkout', '-q', '-b', 'withsub');
			writeFileSync(join(repoDir, '.gitmodules'), '[submodule "s"]\n\tpath = s\n\turl = ./s\n');
			git('add', '.gitmodules');
			git('update-index', '--add', '--cacheinfo', `160000,${sourceCommit},s`);
			git('commit', '-q', '-m', 'withsub');
			git('checkout', '-q', 'main');

			gitConfig(repoDir, 'submodule.recurse', 'true');
			gitConfig(repoDir, 'submodule.s.active', 'true');
			gitConfig(repoDir, 'submodule.s.url', './s');
			const moduleDir = join(modulesDir, 's');
			const moduleConfig = join(moduleDir, 'config');
			runGit(['config', '--file', moduleConfig, 'core.worktree', '../../../s']);
			runGit(['config', '--file', moduleConfig, 'filter.x.smudge', `${markerCommand()}; cat`]);
			mkdirSync(join(moduleDir, 'info'), { recursive: true });
			writeFileSync(join(moduleDir, 'info', 'attributes'), '* filter=x\n');

			const result = await gitNode.execute.call(
				buildContext('switchBranch', repoDir, {
					branchName: 'withsub',
					options: { createBranch: false },
				}),
			);

			expect(existsSync(marker)).toBe(false);
			expect(errorOf(result)).toMatch(/filter\.x\.smudge/);
		});
	});

	it('rejects an option as the start point of a new branch', async () => {
		git('commit', '-q', '--allow-empty', '-m', 'outer');

		const result = await gitNode.execute.call(
			buildContext('switchBranch', repoDir, {
				branchName: 'new-branch',
				options: { startPoint: '--recurse-submodules' },
			}),
		);

		expect(errorOf(result)).toMatch(/hyphen/);
	});

	it('accepts a revision expression as the start point of a new branch', async () => {
		git('commit', '-q', '--allow-empty', '-m', 'outer');
		git('commit', '-q', '--allow-empty', '-m', 'second');

		const result = await gitNode.execute.call(
			buildContext('switchBranch', repoDir, {
				branchName: 'new-branch',
				options: { startPoint: 'HEAD~1' },
			}),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(commitSubject(repoDir, 'new-branch')).toBe('outer');
	});

	it('rejects a filesystem path where a remote name is expected', async () => {
		const outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-outside-')));
		additionalDirs.push(outsideDir);
		git('commit', '-q', '--allow-empty', '-m', 'init');

		const result = await gitNode.execute.call(
			buildContext('switchBranch', repoDir, {
				branchName: 'main',
				options: { createBranch: false, setUpstream: true, remoteName: outsideDir },
			}),
		);

		expect((result[0][0].json as { error?: string }).error).toMatch(/Invalid remote name/);
		expect(readFileSync(join(repoDir, '.git', 'config'), 'utf8')).not.toContain(outsideDir);
	});

	it('rejects a branch remote outside the allowed paths before fetching', async () => {
		const outsideDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-outside-')));
		additionalDirs.push(outsideDir);
		execFileSync('git', ['init', '-q', '-b', 'main', outsideDir]);
		gitConfig(outsideDir, 'user.email', 'test@example.com');
		gitConfig(outsideDir, 'user.name', 'Test');
		execFileSync('git', ['-C', outsideDir, 'commit', '-q', '--allow-empty', '-m', 'outside']);

		git('commit', '-q', '--allow-empty', '-m', 'init');
		gitConfig(repoDir, 'branch.main.remote', outsideDir);

		const result = await gitNode.execute.call(
			buildContext('fetch', repoDir, {}, (path) => !path.startsWith(repoDir)),
		);

		expect((result[0][0].json as { error?: string }).error).toMatch(
			/source repository path is not allowed/,
		);
		expect(existsSync(join(repoDir, '.git', 'FETCH_HEAD'))).toBe(false);
	});

	it('still fetches from a branch remote inside the allowed paths', async () => {
		const innerDir = join(repoDir, 'inner-remote');
		execFileSync('git', ['init', '-q', '-b', 'main', innerDir]);
		gitConfig(innerDir, 'user.email', 'test@example.com');
		gitConfig(innerDir, 'user.name', 'Test');
		execFileSync('git', ['-C', innerDir, 'commit', '-q', '--allow-empty', '-m', 'inner']);

		git('commit', '-q', '--allow-empty', '-m', 'init');
		gitConfig(repoDir, 'branch.main.remote', innerDir);

		const result = await gitNode.execute.call(
			buildContext('fetch', repoDir, {}, (path) => !path.startsWith(repoDir)),
		);

		expect((result[0][0].json as { error?: unknown }).error).toBeUndefined();
		expect(existsSync(join(repoDir, '.git', 'FETCH_HEAD'))).toBe(true);
	});

	it('still fetches from a remote whose name has a path separator', async () => {
		const innerDir = join(repoDir, 'inner-remote');
		execFileSync('git', ['init', '-q', '-b', 'main', innerDir]);
		gitConfig(innerDir, 'user.email', 'test@example.com');
		gitConfig(innerDir, 'user.name', 'Test');
		execFileSync('git', ['-C', innerDir, 'commit', '-q', '--allow-empty', '-m', 'inner']);

		git('commit', '-q', '--allow-empty', '-m', 'init');
		gitConfig(repoDir, 'remote.gh/upstream.url', innerDir);
		gitConfig(repoDir, 'branch.main.remote', 'gh/upstream');

		const result = await gitNode.execute.call(
			buildContext('fetch', repoDir, {}, (path) => !path.startsWith(repoDir)),
		);

		expect((result[0][0].json as { error?: unknown }).error).toBeUndefined();
		expect(existsSync(join(repoDir, '.git', 'FETCH_HEAD'))).toBe(true);
	});

	it('rejects a repo-local merge driver before pull', async () => {
		writeFileSync(join(repoDir, '.gitattributes'), '*.txt merge=poc\n');
		writeFileSync(join(repoDir, 'payload.txt'), 'base');
		git('add', '.');
		git('commit', '-q', '-m', 'base');

		const remoteDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-remote-')));
		const otherDir = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-other-')));
		additionalDirs.push(remoteDir, otherDir);
		runGit(['init', '--bare', '-q', '-b', 'main', remoteDir]);
		git('remote', 'add', 'origin', remoteDir);
		git('push', '-q', '-u', 'origin', 'main');

		runGit(['clone', '-q', remoteDir, otherDir]);
		gitConfig(otherDir, 'user.email', 'test@example.com');
		gitConfig(otherDir, 'user.name', 'Test');
		writeFileSync(join(otherDir, 'payload.txt'), 'remote');
		runGit(['-C', otherDir, 'commit', '-q', '-am', 'remote']);
		runGit(['-C', otherDir, 'push', '-q']);

		writeFileSync(join(repoDir, 'payload.txt'), 'local');
		git('commit', '-q', '-am', 'local');
		gitConfig(repoDir, 'pull.rebase', 'false');
		gitConfig(repoDir, 'merge.poc.driver', `${markerCommand()}; exit 1`);

		const result = await gitNode.execute.call(buildContext('pull', repoDir));

		expect(existsSync(marker)).toBe(false);
		expect((result[0][0].json as { error?: unknown }).error).toBeDefined();
	});

	it('rejects a tracked include file in repository config before pull', async () => {
		writeFileSync(join(repoDir, 'ci.cfg'), '[user]\n\tname = Test\n');
		git('add', '.');
		git('commit', '-q', '-m', 'base');
		gitConfig(repoDir, 'include.path', '../ci.cfg');

		const result = await gitNode.execute.call(buildContext('pull', repoDir));

		expect(errorOf(result)).toMatch(/include\.path/);
	});
});

const SOURCE_DENIED = 'Access to the source repository path is not allowed';
const TARGET_DENIED = 'Access to the target repository path is not allowed';
const REPOSITORY_OUT_OF_BOUNDS =
	'The git repository containing this path is outside the allowed file paths';

describe('Git Node repository reference validation', () => {
	let gitNode: Git;
	let tmpRoot: string;
	let allowedRoot: string;
	let outsideDir: string;
	let repoDir: string;
	let subDir: string;

	// `../../outside/target` lands inside the allowed root when resolved from `subDir` and
	// outside it when resolved from the repository top level, so it tells the two bases apart.
	const OUTSIDE_RELATIVE_REFERENCE = `..${sep}..${sep}outside${sep}target`;
	const OUTSIDE_FILE = 'outside-file';
	const OUTER_COMMIT_SUBJECT = 'outer-commit-marker';

	beforeEach(async () => {
		gitNode = new Git();
		Container.set(DeploymentConfig, mock<DeploymentConfig>({ type: 'default' }));
		Container.set(
			SecurityConfig,
			mock<SecurityConfig>({
				disableBareRepos: true,
				enableGitNodeHooks: false,
				enableGitNodeAllConfigKeys: false,
			}),
		);
		tmpRoot = await realpath(await mkdtemp(join(tmpdir(), 'n8n-git-ref-')));
		allowedRoot = join(tmpRoot, 'sandbox');
		outsideDir = join(tmpRoot, 'outside');
		repoDir = join(allowedRoot, 'repo');
		subDir = join(repoDir, 'sub');
		mkdirSync(outsideDir);
		mkdirSync(join(allowedRoot, 'outside'), { recursive: true });
		mkdirSync(join(allowedRoot, 'shared-mirror'));
		mkdirSync(subDir, { recursive: true });
		initRepository(repoDir);
		runGit(['-C', repoDir, 'commit', '-q', '--allow-empty', '-m', 'init']);
	});

	afterEach(async () => {
		await removeFixture(tmpRoot);
	});

	/** A bare repository outside the allowed root, sharing history with `repoDir`. */
	const createOutsideTarget = () => {
		const target = join(outsideDir, 'target');
		runGit(['clone', '-q', '--bare', '--no-hardlinks', repoDir, target]);
		return target;
	};

	/** A bare repository at `target` whose single commit carries `subject`. */
	const makeBareClone = (subject: string, target: string) => {
		const source = join(tmpRoot, `${subject}-src`);
		initRepository(source);
		runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', subject]);
		runGit(['clone', '-q', '--bare', source, target]);
	};

	/** Gives `target` a commit `repoDir` lacks, so a completed pull is observable. */
	const advanceOutsideTarget = (target: string) => {
		writeFileSync(join(repoDir, OUTSIDE_FILE), 'outside');
		runGit(['-C', repoDir, 'add', '.']);
		runGit(['-C', repoDir, 'commit', '-q', '-m', 'outside']);
		runGit(['-C', repoDir, 'push', '-q', target, 'main']);
		runGit(['-C', repoDir, 'reset', '-q', '--hard', 'HEAD~1']);
	};

	const trackRemote = (url: string) => {
		gitConfig(repoDir, 'remote.origin.url', url);
		gitConfig(repoDir, 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
		gitConfig(repoDir, 'branch.main.remote', 'origin');
		gitConfig(repoDir, 'branch.main.merge', 'refs/heads/main');
	};

	// Push runs with the file transport disabled unless hooks are enabled, so a local push
	// target is only reachable in that configuration.
	const allowLocalPushTransport = () => {
		Container.set(
			SecurityConfig,
			mock<SecurityConfig>({
				disableBareRepos: true,
				enableGitNodeHooks: true,
				enableGitNodeAllConfigKeys: false,
			}),
		);
	};

	// The suite default pins `safe.bareRepository=explicit`, which makes git refuse a bare
	// repository it discovered rather than exercise the layout logic.
	const allowBareRepositories = () => {
		Container.set(
			SecurityConfig,
			mock<SecurityConfig>({
				disableBareRepos: false,
				enableGitNodeHooks: false,
				enableGitNodeAllConfigKeys: false,
			}),
		);
	};

	const PROMISOR_SUBJECT = 'promisor-commit-marker';

	/** Points `main` of `repo` at a commit that only a promisor remote outside the allowed path has. */
	const usePromisorOutside = (repo: string, [key, value]: [string, string]) => {
		const promisor = join(outsideDir, 'promisor');
		makeBareClone(PROMISOR_SUBJECT, promisor);
		gitConfig(repo, 'remote.origin.url', promisor);
		gitConfig(repo, key, value);
		writeFileSync(
			join(repo, '.git', 'refs', 'heads', 'main'),
			runGit(['-C', promisor, 'rev-parse', 'main']),
		);
	};

	const PROMISOR_CONFIGS: Array<[string, string]> = [
		['remote.origin.promisor', 'true'],
		['extensions.partialClone', 'origin'],
		['remote.a=b.promisor', 'true'],
	];

	const initOuterRepository = () => {
		initRepository(tmpRoot);
		runGit(['-C', tmpRoot, 'commit', '-q', '--allow-empty', '-m', OUTER_COMMIT_SUBJECT]);
	};

	it('rejects a relative remote URL that resolves outside the allowed path', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				subDir,
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(repoDir, 'remote.origin.url')).toBeUndefined();
	});

	// Regression control: this value is already refused today, and must stay refused.
	it('rejects a relative remote URL given from the repository top level', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				repoDir,
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(repoDir, 'remote.origin.url')).toBeUndefined();
	});

	it('accepts a relative remote URL that stays inside the allowed path', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				subDir,
				{ key: 'remote.origin.url', value: '../shared-mirror' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(configValue(repoDir, 'remote.origin.url')).toBe('../shared-mirror');
	});

	it.each(['fetch', 'pull'])(
		'does not %s submodules from a remote outside the allowed path',
		async (operation) => {
			const withFileProtocol = (args: string[]) =>
				runGit(['-c', 'protocol.file.allow=always', ...args]);
			const secret = join(outsideDir, 'secret');
			initRepository(secret);
			runGit(['-C', secret, 'commit', '-q', '--allow-empty', '-m', 'secret']);
			const secretCommit = runGit(['-C', secret, 'rev-parse', 'HEAD']).toString().trim();

			const upstream = join(allowedRoot, 'upstream');
			initRepository(upstream);
			withFileProtocol(['-C', upstream, 'submodule', 'add', '-q', repoDir, 'sub']);
			runGit(['-C', upstream, 'commit', '-q', '-m', 'add submodule']);
			const local = join(allowedRoot, 'local');
			withFileProtocol(['clone', '-q', '--recurse-submodules', upstream, local]);
			gitConfig(join(local, '.git', 'modules', 'sub'), 'remote.origin.url', secret);
			runGit(['-C', upstream, 'update-index', '--cacheinfo', `160000,${secretCommit},sub`]);
			runGit(['-C', upstream, 'commit', '-q', '-m', 'move submodule']);

			await gitNode.execute.call(buildAllowedRootContext(operation, local, {}, allowedRoot));

			expect(() =>
				runGit(['-C', join(local, '.git', 'modules', 'sub'), 'cat-file', '-e', secretCommit]),
			).toThrow();
		},
	);

	it('does not pull from a configured remote outside the allowed path', async () => {
		const target = createOutsideTarget();
		advanceOutsideTarget(target);
		trackRemote(OUTSIDE_RELATIVE_REFERENCE);
		const branchesBefore = branchesOf(repoDir);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('pull', subDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(existsSync(join(repoDir, OUTSIDE_FILE))).toBe(false);
		expect(branchesOf(repoDir)).toBe(branchesBefore);
	});

	it.each(['fetch', 'pull'])(
		'does not %s from a local remote with alternates',
		async (operation) => {
			const source = join(allowedRoot, 'alternate-remote');
			initRepository(source);
			runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'remote']);
			writeFileSync(
				join(source, '.git', 'objects', 'info', 'alternates'),
				join(outsideDir, 'objects'),
			);
			trackRemote(source);

			const result = await gitNode.execute.call(
				buildAllowedRootContext(operation, repoDir, {}, allowedRoot),
			);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(join(repoDir, '.git', 'FETCH_HEAD'))).toBe(false);
		},
	);

	it('does not push to a relative target repository outside the allowed path', async () => {
		allowLocalPushTransport();
		const target = createOutsideTarget();
		runGit(['-C', repoDir, 'commit', '-q', '--allow-empty', '-m', 'ahead']);
		gitConfig(repoDir, 'push.default', 'current');
		const branchesBefore = branchesOf(target);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'push',
				subDir,
				{ options: { repository: true, targetRepository: OUTSIDE_RELATIVE_REFERENCE } },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(TARGET_DENIED);
		expect(branchesOf(target)).toBe(branchesBefore);
	});

	it('does not push to a configured push URL outside the allowed path', async () => {
		allowLocalPushTransport();
		const target = createOutsideTarget();
		runGit(['-C', repoDir, 'commit', '-q', '--allow-empty', '-m', 'ahead']);
		trackRemote('../shared-mirror');
		gitConfig(repoDir, 'remote.origin.pushurl', OUTSIDE_RELATIVE_REFERENCE);
		const branchesBefore = branchesOf(target);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('push', subDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(TARGET_DENIED);
		expect(branchesOf(target)).toBe(branchesBefore);
	});

	it('rejects a conditional include in repository config before push', async () => {
		allowLocalPushTransport();
		const target = createOutsideTarget();
		const branchConfig = join(repoDir, 'branch-config');
		runGit(['-C', repoDir, 'commit', '-q', '--allow-empty', '-m', 'ahead']);
		runGit(['-C', repoDir, 'branch', 'other']);
		trackRemote('../shared-mirror');
		runGit(['config', '--file', branchConfig, 'remote.origin.pushurl', target]);
		gitConfig(repoDir, 'includeIf.onbranch:other.path', branchConfig);
		const branchesBefore = branchesOf(target);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('push', repoDir, { options: { branch: 'other' } }, allowedRoot),
		);

		expect(errorOf(result)).toMatch(/includeif\.onbranch:other\.path/);
		expect(branchesOf(target)).toBe(branchesBefore);
	});

	it('rejects an operation when the enclosing repository is outside the allowed path', async () => {
		initOuterRepository();

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', allowedRoot, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
		expect(JSON.stringify(result)).not.toContain(OUTER_COMMIT_SUBJECT);
	});

	it('does not list config from an enclosing repository outside the allowed path', async () => {
		const outerMarker = 'outer-marker@example.com';
		initOuterRepository();
		gitConfig(tmpRoot, 'user.email', outerMarker);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('listConfig', allowedRoot, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
		expect(JSON.stringify(result)).not.toContain(outerMarker);
	});

	it('follows symlinks when resolving a relative remote URL', async () => {
		mkdirSync(join(outsideDir, 'sub'));
		symlinkSync(join(outsideDir, 'sub'), join(repoDir, 'link'));

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				repoDir,
				{ key: 'remote.origin.url', value: 'link/../cand' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(repoDir, 'remote.origin.url')).toBeUndefined();
	});

	// The name check itself lives in `validateGitRemoteName`; this pins that it runs before the
	// checkout, so a refused name cannot leave a created or switched-to branch behind.
	it('rejects an upstream remote name before creating the branch', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'switchBranch',
				repoDir,
				{
					branchName: 'feature',
					options: { setUpstream: true, remoteName: OUTSIDE_RELATIVE_REFERENCE },
				},
				allowedRoot,
			),
		);

		expect(errorOf(result)).toMatch(/Invalid remote name/);
		expect(configValue(repoDir, 'branch.feature.remote')).toBeUndefined();
		expect(configValue(repoDir, 'branch.feature.merge')).toBeUndefined();
		// The rejection has to stop the switch itself, not just the upstream write.
		expect(branchesOf(repoDir)).not.toContain('feature');
		expect(runGit(['-C', repoDir, 'branch', '--show-current']).toString().trim()).toBe('main');
	});

	it('accepts a plain upstream remote name', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'switchBranch',
				repoDir,
				{ branchName: 'feature', options: { setUpstream: true, remoteName: 'origin' } },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(configValue(repoDir, 'branch.feature.remote')).toBe('origin');
	});

	it('rejects a repository whose git directory is outside the allowed path', async () => {
		const redirectedSubject = 'redirected-commit-marker';
		const redirected = join(allowedRoot, 'redirected');
		runGit([
			'init',
			'-q',
			'-b',
			'main',
			`--separate-git-dir=${join(outsideDir, 'gd')}`,
			redirected,
		]);
		gitConfig(redirected, 'user.email', 'test@example.com');
		gitConfig(redirected, 'user.name', 'Test');
		runGit(['-C', redirected, 'commit', '-q', '--allow-empty', '-m', redirectedSubject]);
		const redirectedSub = join(redirected, 'sub');
		mkdirSync(redirectedSub);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', redirectedSub, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
		expect(JSON.stringify(result)).not.toContain(redirectedSubject);
	});

	it('rejects a repository with an alternates file', async () => {
		writeFileSync(
			join(repoDir, '.git', 'objects', 'info', 'alternates'),
			join(outsideDir, 'objects'),
		);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
	});

	it('rejects a repository with a symlinked reftable directory', async () => {
		symlinkSync(outsideDir, join(repoDir, '.git', 'reftable'), 'dir');

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
	});

	it('allows a repository with a symlinked hook', async () => {
		writeFileSync(join(repoDir, 'pre-commit'), '#!/bin/sh\n');
		symlinkSync(join(repoDir, 'pre-commit'), join(repoDir, '.git', 'hooks', 'pre-commit'), 'file');

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toBeUndefined();
	});

	it.each(PROMISOR_CONFIGS)('rejects partial clone config %s', async (key, value) => {
		usePromisorOutside(repoDir, [key, value]);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(`Repository Git config key '${key.toLowerCase()}'`);
		expect(JSON.stringify(result)).not.toContain(PROMISOR_SUBJECT);
	});

	it('does not fetch missing objects when all config keys are allowed', async () => {
		if (!gitHonorsNoLazyFetch) return;

		Container.set(
			SecurityConfig,
			mock<SecurityConfig>({
				disableBareRepos: true,
				enableGitNodeHooks: false,
				enableGitNodeAllConfigKeys: true,
			}),
		);
		usePromisorOutside(repoDir, PROMISOR_CONFIGS[0]);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('log', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toBeDefined();
		expect(JSON.stringify(result)).not.toContain(PROMISOR_SUBJECT);
	});

	it('rejects a linked worktree whose git directory is outside the allowed path', async () => {
		const worktree = join(allowedRoot, 'wt');
		const relocated = join(outsideDir, 'wtgd');
		runGit(['-C', repoDir, 'worktree', 'add', '-q', '-b', 'wtb', worktree]);
		cpSync(join(repoDir, '.git', 'worktrees', 'wt'), relocated, { recursive: true });
		writeFileSync(join(worktree, '.git'), `gitdir: ${relocated}\n`);
		writeFileSync(join(relocated, 'commondir'), `${join(repoDir, '.git')}\n`);
		const ctx = buildAllowedRootContext('status', worktree, {}, allowedRoot);
		ctx.continueOnFail.mockReturnValue(false);

		await expect(gitNode.execute.call(ctx)).rejects.toMatchObject({
			message: expect.stringContaining(REPOSITORY_OUT_OF_BOUNDS),
			// Widening the allowed paths cannot fix this one, so it gets its own remediation.
			description: 'The git directory of this worktree is not inside the repository it belongs to',
		});
	});

	// Control: `<allowedRoot>/bare` is both the git directory and git's cwd, so this value is
	// refused whichever of the two the base is taken from.
	it('keeps rejecting an out-of-bounds reference in a bare repository', async () => {
		allowBareRepositories();
		const bare = join(allowedRoot, 'bare');
		runGit(['init', '-q', '--bare', '-b', 'main', bare]);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				bare,
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(bare, 'remote.origin.url')).toBeUndefined();
	});

	it('resolves a relative remote URL from a subdirectory of a bare repository', async () => {
		allowBareRepositories();
		const bare = join(allowedRoot, 'bare');
		runGit(['init', '-q', '--bare', '-b', 'main', bare]);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				join(bare, 'refs'),
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		// From `<bare>/refs` the value stays inside the allowed root, and that is where git
		// resolves it from; taking the git directory as the base would refuse it.
		expect(errorOf(result)).toBeUndefined();
		expect(configValue(bare, 'remote.origin.url')).toBe(OUTSIDE_RELATIVE_REFERENCE);
	});

	it('rejects a relative remote URL when the repository configures a work tree elsewhere', async () => {
		// `--show-toplevel` then reports the configured work tree, but git keeps resolving
		// relative references from the directory it was started in.
		const workTree = join(allowedRoot, 'deep', 'wt');
		mkdirSync(workTree, { recursive: true });
		gitConfig(repoDir, 'core.worktree', workTree);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				repoDir,
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(repoDir, 'remote.origin.url')).toBeUndefined();
	});

	it('rejects an operation whose work tree is outside the allowed path', async () => {
		// The work tree is where the operation reads and writes files, so it has to be checked
		// even though git resolves relative references from the directory it was started in.
		const outsideWorkTree = join(tmpRoot, 'outside', 'worktree');
		mkdirSync(outsideWorkTree, { recursive: true });
		writeFileSync(join(outsideWorkTree, 'secret.txt'), 'out-of-bounds\n');
		gitConfig(repoDir, 'core.worktree', outsideWorkTree);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('status', repoDir, {}, allowedRoot),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
		expect(JSON.stringify(result)).not.toContain('secret.txt');
	});

	it('rejects a relative remote URL when the work tree is the filesystem root', async () => {
		// Every directory is inside the root, so git chdirs there and resolves relative
		// references from it. `../shared-mirror` only stays inside the allowed path when it is
		// resolved from the directory git was started in.
		gitConfig(repoDir, 'core.worktree', sep);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				repoDir,
				{ key: 'remote.origin.url', value: '../shared-mirror' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(REPOSITORY_OUT_OF_BOUNDS);
		expect(configValue(repoDir, 'remote.origin.url')).toBeUndefined();
	});

	it('resolves a relative remote URL from a run directory that only shares a name prefix with the work tree', async () => {
		// `<allowedRoot>/rep` is not an ancestor of `<allowedRoot>/rep-x/sub`, so git resolves
		// from the directory it was started in; from the work tree the value would land outside.
		const workTree = join(allowedRoot, 'rep');
		const nearby = join(allowedRoot, 'rep-x');
		const nearbySubDir = join(nearby, 'sub');
		mkdirSync(workTree);
		mkdirSync(nearbySubDir, { recursive: true });
		initRepository(nearby);
		gitConfig(nearby, 'core.worktree', workTree);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				nearbySubDir,
				{ key: 'remote.origin.url', value: '../../shared-mirror' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(configValue(nearby, 'remote.origin.url')).toBe('../../shared-mirror');
	});

	it('rejects a relative remote URL when the git directory sits below the repository path', async () => {
		// A `.git` file pointing at a nested bare store leaves git without a work tree; the
		// base is still the directory git was started in, not the store.
		const holder = join(allowedRoot, 'holder');
		const store = join(holder, 'store');
		mkdirSync(holder);
		runGit(['init', '-q', '--bare', '-b', 'main', store]);
		writeFileSync(join(holder, '.git'), `gitdir: ${store}\n`);

		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				holder,
				{ key: 'remote.origin.url', value: OUTSIDE_RELATIVE_REFERENCE },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		expect(configValue(holder, 'remote.origin.url')).toBeUndefined();
	});

	it('allows a linked worktree inside the allowed path', async () => {
		const worktree = join(allowedRoot, 'wt');
		runGit(['-C', repoDir, 'worktree', 'add', '-q', '-b', 'wtb', worktree]);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('status', worktree, {}, allowedRoot),
		);

		expect(errorOf(result)).toBeUndefined();
		// `repoDir` is on `main`, so this pins the status to the worktree it ran in.
		expect(result[0][0].json.current).toBe('wtb');
	});

	it('allows a submodule work tree inside the allowed path', async () => {
		const source = join(allowedRoot, 'submodule-src');
		initRepository(source);
		runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'src']);
		runGit([
			'-c',
			'protocol.file.allow=always',
			'-C',
			repoDir,
			'submodule',
			'add',
			'-q',
			source,
			'sub-mod',
		]);
		// Only the submodule's own status lists this file as untracked.
		writeFileSync(join(repoDir, 'sub-mod', 'untracked-in-submodule'), 'x');

		const result = await gitNode.execute.call(
			buildAllowedRootContext('status', join(repoDir, 'sub-mod'), {}, allowedRoot),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(result[0][0].json.not_added).toEqual(['untracked-in-submodule']);
	});

	it('rejects a clone source the staging base puts outside the allowed path', async () => {
		// `../outside/src` lands on the decoy when resolved from the target's parent and on the
		// real repository outside the allowed root when resolved from the staging base.
		mkdirSync(join(allowedRoot, 'deep', 'outside'), { recursive: true });
		mkdirSync(join(allowedRoot, 'deep', 'nested'), { recursive: true });
		const source = join(outsideDir, 'src');
		const target = join(allowedRoot, 'deep', 'nested', 'new-repo');
		initRepository(source);
		runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'src']);

		const result = await gitNode.execute.call(
			buildAllowedRootContext('clone', target, { sourceRepository: '../outside/src' }, allowedRoot),
		);

		expect(errorOf(result)).toContain(SOURCE_DENIED);
		// The rejection has to land before the staging directory is created.
		expect(readdirSync(allowedRoot).filter((entry) => entry.startsWith('.n8n-clone-'))).toEqual([]);
		expect(existsSync(target)).toBe(false);
	});

	it('rejects an over-long clone target before resolving it', async () => {
		const target = join(allowedRoot, 'a/'.repeat(8000) + 'x');

		const startedAt = Date.now();
		const result = await gitNode.execute.call(
			buildAllowedRootContext('clone', target, { sourceRepository: '../outside/src' }, allowedRoot),
		);

		expect(Date.now() - startedAt).toBeLessThan(1_000);
		expect(errorOf(result)).toContain('ENAMETOOLONG');
		// The rejection has to land before the staging directory is created.
		expect(readdirSync(allowedRoot).filter((entry) => entry.startsWith('.n8n-clone-'))).toEqual([]);
		expect(existsSync(target)).toBe(false);
	});

	describe('local clone sources', () => {
		let outsideSource: string;
		let target: string;

		beforeEach(() => {
			outsideSource = join(outsideDir, 'src');
			target = join(allowedRoot, 'cloned');
			initRepository(outsideSource);
			runGit(['-C', outsideSource, 'commit', '-q', '--allow-empty', '-m', 'outside-src']);
		});

		const cloneFrom = async (sourceRepository: string) =>
			await gitNode.execute.call(
				buildAllowedRootContext('clone', target, { sourceRepository }, allowedRoot),
			);

		const createGitDir = (commonDir: string) => {
			const gitDir = join(allowedRoot, 'git-dir');
			mkdirSync(gitDir);
			writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
			writeFileSync(join(gitDir, 'commondir'), `${commonDir}\n`);
			return gitDir;
		};

		it('rejects an absolute common directory outside the allowed path', async () => {
			const result = await cloneFrom(createGitDir(join(outsideSource, '.git')));

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('rejects a relative common directory outside the allowed path', async () => {
			const commonDir = join('..', '..', 'outside', 'src', '.git');

			const result = await cloneFrom(createGitDir(commonDir));

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('rejects a git directory whose nested .git hides an outside common directory', async () => {
			const gitDir = createGitDir(join(outsideSource, '.git'));
			runGit(['init', '-q', '--bare', join(gitDir, '.git')]);
			const source = join(allowedRoot, 'gitfile-source');
			mkdirSync(source);
			writeFileSync(join(source, '.git'), `gitdir: ${gitDir}\n`);

			const result = await cloneFrom(source);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it.each(PROMISOR_CONFIGS)(
			'rejects a source with partial clone config %s',
			async (key, value) => {
				const source = join(allowedRoot, 'partial-source');
				initRepository(source);
				usePromisorOutside(source, [key, value]);

				const result = await cloneFrom(source);

				expect(errorOf(result)).toContain(
					`Git config key '${key.toLowerCase()}' of the source repository is not allowed`,
				);
				expect(existsSync(target)).toBe(false);
			},
		);

		it('rejects partial clone config in another worktree of the source', async () => {
			const bare = join(allowedRoot, 'bare');
			runGit(['clone', '-q', '--bare', repoDir, bare]);
			gitConfig(bare, 'extensions.worktreeConfig', 'true');
			for (const name of ['wt-a', 'wt-b']) {
				runGit(['-C', bare, 'worktree', 'add', '-q', '--detach', join(allowedRoot, name)]);
			}
			runGit(['-C', join(allowedRoot, 'wt-b'), 'config', '--worktree', ...PROMISOR_CONFIGS[0]]);
			const source = join(bare, 'worktrees', 'wt-a');
			writeFileSync(join(source, '.git'), `gitdir: ${join(bare, 'worktrees', 'wt-b')}\n`);

			const result = await cloneFrom(source);

			expect(errorOf(result)).toContain(
				"Git config key 'remote.origin.promisor' of the source repository is not allowed",
			);
			expect(existsSync(target)).toBe(false);
		});

		it('rejects a repository whose alternates and refs redirect outside', async () => {
			const source = join(allowedRoot, 'redirected-source');
			mkdirSync(join(source, 'objects', 'info'), { recursive: true });
			writeFileSync(join(source, 'HEAD'), 'ref: refs/heads/main\n');
			writeFileSync(
				join(source, 'objects', 'info', 'alternates'),
				join(outsideSource, '.git', 'objects'),
			);
			symlinkSync(join(outsideSource, '.git', 'refs'), join(source, 'refs'), 'dir');

			const result = await cloneFrom(source);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it.each([
			['objects', 'dir'],
			['refs', 'dir'],
			['packed-refs', 'file'],
			['objects/pack', 'dir'],
			['refs/heads', 'dir'],
			['refs/heads/main', 'file'],
			['logs/HEAD', 'file'],
			['reftable', 'dir'],
			['config', 'file'],
		] as const)('rejects a repository with symlinked %s', async (entry, type) => {
			const source = join(allowedRoot, 'symlinked-source');
			initRepository(source);
			runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'source']);
			if (entry === 'packed-refs') {
				runGit(['-C', outsideSource, 'pack-refs', '--all']);
			}

			const path = join(source, '.git', entry);
			if (existsSync(path)) renameSync(path, join(tmpRoot, 'original-git-entry'));
			symlinkSync(join(outsideSource, '.git', entry), path, type);

			// A `file://` clone runs upload-pack, which follows links that a local clone refuses.
			const result = await cloneFrom(`file://${source.replace(/\\/g, '/')}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('clones a linked worktree inside the allowed path', async () => {
			const worktree = join(allowedRoot, 'clone-source-worktree');
			runGit(['-C', repoDir, 'worktree', 'add', '-q', '-b', 'clone-source', worktree]);

			const result = await cloneFrom(worktree);

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(target, 'HEAD')).toBe('init');
		});

		it('clones from a bundle inside the allowed path', async () => {
			const bundle = join(allowedRoot, 'source.bundle');
			runGit(['-C', outsideSource, 'bundle', 'create', bundle, 'main']);

			const result = await cloneFrom(bundle);

			expect(errorOf(result)).toBeUndefined();
			expect(existsSync(target)).toBe(true);
		});

		it.each(['#', '?'])('validates the full path of a file URL containing "%s"', async (char) => {
			mkdirSync(join(allowedRoot, `p${char}`));

			const result = await cloneFrom(`file://${allowedRoot}/p${char}/../../outside/src`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('follows symlinks in a file URL before validating it', async () => {
			mkdirSync(join(outsideDir, 'deep'));
			symlinkSync(join(outsideDir, 'deep'), join(allowedRoot, 'link'));

			const result = await cloneFrom(`file://${allowedRoot}/link/../src`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a file source whose .git redirects outside the allowed path', async () => {
			// git resolves a repository through a `.git` gitfile, so an in-bounds source can
			// point its git directory at a repository outside the allowed root.
			const fakeRepo = join(allowedRoot, 'fakerepo');
			mkdirSync(fakeRepo);
			writeFileSync(join(fakeRepo, '.git'), `gitdir: ${join(outsideSource, '.git')}\n`);

			const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a file source git discovers through a sibling .git directory', async () => {
			// git also looks for the repository at `<source>.git/.git`.
			const sibling = `${join(allowedRoot, 'foo')}.git`;
			mkdirSync(sibling);
			writeFileSync(join(sibling, '.git'), `gitdir: ${join(outsideSource, '.git')}\n`);

			const result = await cloneFrom(`file://${join(allowedRoot, 'foo').replace(/\\/g, '/')}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		// These fixtures use path components that Windows forbids (newline, trailing space).
		if (process.platform !== 'win32') {
			it('validates the whole gitdir path when it holds an internal newline', async () => {
				// git keeps internal newlines as path bytes (read_gitfile trims only trailing ones).
				const insideName = join(allowedRoot, 'allowed_repo\n');
				mkdirSync(insideName);
				const fakeRepo = join(allowedRoot, 'fakerepo');
				mkdirSync(fakeRepo);
				const gitdir = `${insideName}/../../${basename(outsideDir)}/${basename(outsideSource)}/.git`;
				writeFileSync(join(fakeRepo, '.git'), `gitdir: ${gitdir}\n`);

				const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

				expect(errorOf(result)).toContain(SOURCE_DENIED);
				expect(existsSync(target)).toBe(false);
			});
		}

		if (process.platform !== 'win32') {
			it('denies a gitdir whose resolved directory name holds a newline', async () => {
				// The resolved git-dir path itself can contain a newline, which must stay part of
				// the path rather than split the value read from git.
				const evil = join(outsideDir, 'ev\nil');
				initRepository(evil);
				const fakeRepo = join(allowedRoot, 'fakerepo');
				mkdirSync(fakeRepo);
				writeFileSync(join(fakeRepo, '.git'), `gitdir: ${join(evil, '.git')}\n`);

				const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

				expect(errorOf(result)).toContain(SOURCE_DENIED);
				expect(existsSync(target)).toBe(false);
			});
		}

		if (process.platform !== 'win32') {
			it('denies a gitdir path whose trailing space git keeps', async () => {
				// git keeps a trailing space in a `gitdir:` path.
				const spaced = `${allowedRoot}/gd `;
				symlinkSync(join(outsideSource, '.git'), spaced);
				const fakeRepo = join(allowedRoot, 'fakerepo');
				mkdirSync(fakeRepo);
				writeFileSync(join(fakeRepo, '.git'), `gitdir: ${spaced}\n`);

				const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

				expect(errorOf(result)).toContain(SOURCE_DENIED);
				expect(existsSync(target)).toBe(false);
			});
		}

		it('denies a relative gitdir that resolves through a symlink', async () => {
			// A relative `gitdir:` resolves against the gitfile's directory and through the
			// symlinks on its path.
			symlinkSync(outsideDir, join(allowedRoot, 'sym'));
			const fakeRepo = join(allowedRoot, 'fakerepo');
			mkdirSync(fakeRepo);
			writeFileSync(join(fakeRepo, '.git'), `gitdir: ../sym/${basename(outsideSource)}/.git\n`);

			const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('does not clone the outside repository a too-large gitfile points at', async () => {
			// git refuses a gitfile above its size limit, so an oversized `.git` cannot point the
			// clone at a git directory out of the allowed path.
			const fakeRepo = join(allowedRoot, 'fakerepo');
			mkdirSync(fakeRepo);
			const padding = '\n'.repeat(5 * 1024 * 1024);
			writeFileSync(join(fakeRepo, '.git'), `gitdir: ${join(outsideSource, '.git')}\n${padding}`);

			const result = await cloneFrom(`file://${fakeRepo.replace(/\\/g, '/')}`);

			expect(errorOf(result)).toBeDefined();
			expect(existsSync(target)).toBe(false);
		});

		it('validates a file URL whose authority holds an encoded separator', async () => {
			// `%2F` decodes to a separator inside the authority, which git does before it
			// splits host from path, so the real path reaches outside the allowed root.
			const result = await cloneFrom(`file://host%2F${outsideSource}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('validates a file URL with a named authority', async () => {
			const result = await cloneFrom(`file://example.com${outsideSource}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('clones from a file URL with a named authority inside the allowed path', async () => {
			const source = join(allowedRoot, 'named-src');
			initRepository(source);
			runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'named-src']);

			const result = await cloneFrom(`file://localhost${source}`);

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(target, 'HEAD')).toBe('named-src');
		});

		it('denies a file URL with a named authority even when its path is in bounds', async () => {
			const source = join(allowedRoot, 'host-src');
			initRepository(source);

			const result = await cloneFrom(`file://example.com${source}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('does not URL-normalise a file source when credentials are configured', async () => {
			// A symlink two levels deep makes the kernel resolve `link/../..` back inside the
			// allowed root, while a lexical `..` collapse would climb out to the outside repo.
			mkdirSync(join(allowedRoot, 'a', 'b'), { recursive: true });
			symlinkSync(join(allowedRoot, 'a', 'b'), join(allowedRoot, 'link'));
			const inside = join(allowedRoot, 'outside', 'src');
			initRepository(inside);
			runGit(['-C', inside, 'commit', '-q', '--allow-empty', '-m', 'inside-twin']);
			runGit(['-C', outsideSource, 'commit', '-q', '--allow-empty', '-m', 'outside-canary']);

			const ctx = buildAllowedRootContext(
				'clone',
				target,
				{
					sourceRepository: `file://${allowedRoot}/link/../../outside/src`,
					authentication: 'gitPassword',
				},
				allowedRoot,
			);
			ctx.getCredentials = jest.fn(async () => ({ username: 'u', password: 'p' })) as never;

			const result = await gitNode.execute.call(ctx);

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(target, 'HEAD')).toBe('inside-twin');
		});

		it('clones from a percent-encoded file URL inside the allowed path', async () => {
			const source = join(allowedRoot, 'my src');
			initRepository(source);
			runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'inside-src']);

			const result = await cloneFrom(`file://${allowedRoot}/my%20src`);

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(target, 'HEAD')).toBe('inside-src');
		});

		it('denies a file URL with an uppercase scheme that resolves outside the allowed path', async () => {
			mkdirSync(join(allowedRoot, 'up'));

			const result = await cloneFrom(`FILE://${allowedRoot}/up/../../outside/src`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a single-slash file reference that resolves outside the allowed path', async () => {
			const result = await cloneFrom(`file:${outsideSource}`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a file URL whose escapes are not valid UTF-8', async () => {
			// An in-bounds path: it is denied because the bytes git would open cannot be
			// compared faithfully, not because `..` walks out.
			const result = await cloneFrom(`file://${allowedRoot}/%ff%fe`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a file URL with an encoded NUL byte in the path', async () => {
			const result = await cloneFrom(`file://${allowedRoot}/%00`);

			expect(errorOf(result)).toContain(SOURCE_DENIED);
			expect(existsSync(target)).toBe(false);
		});

		it('denies a file reference with surrounding whitespace', async () => {
			const result = await cloneFrom(`  file://${allowedRoot}/src  `);

			expect(errorOf(result)).toContain('whitespace');
			expect(existsSync(target)).toBe(false);
		});

		it('clones from a file URL with a literal percent in the path', async () => {
			const source = join(allowedRoot, '100%real');
			initRepository(source);
			runGit(['-C', source, 'commit', '-q', '--allow-empty', '-m', 'literal-percent']);

			const result = await cloneFrom(`file://${allowedRoot}/100%real`);

			expect(errorOf(result)).toBeUndefined();
			expect(commitSubject(target, 'HEAD')).toBe('literal-percent');
		});
	});

	it('accepts a reference whose parent directories do not exist yet', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				subDir,
				{ key: 'remote.origin.url', value: '../not-yet-created/mirror' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(configValue(repoDir, 'remote.origin.url')).toBe('../not-yet-created/mirror');
	});

	it('accepts a reference that walks back out of a missing directory', async () => {
		const result = await gitNode.execute.call(
			buildAllowedRootContext(
				'addConfig',
				repoDir,
				{ key: 'remote.origin.url', value: 'nosuch/../shared-mirror' },
				allowedRoot,
			),
		);

		expect(errorOf(result)).toBeUndefined();
		expect(configValue(repoDir, 'remote.origin.url')).toBe('nosuch/../shared-mirror');
	});

	it('fetches a relative remote from the repository top level', async () => {
		// The premise the validation rests on: git resolves the value from the top level it
		// walked up to, not from the directory the node was pointed at.
		makeBareClone('from-top-level', join(outsideDir, 'target'));
		makeBareClone('from-sub-dir', join(allowedRoot, 'outside', 'target'));
		trackRemote(OUTSIDE_RELATIVE_REFERENCE);

		// No allowed root, so nothing is refused and the fetch actually runs.
		const result = await gitNode.execute.call(buildAllowedRootContext('fetch', subDir));

		expect(errorOf(result)).toBeUndefined();
		expect(commitSubject(repoDir, 'refs/remotes/origin/main')).toBe('from-top-level');
	});

	it('surfaces a friendly error when the repository top level cannot be resolved', async () => {
		const ctx = buildAllowedRootContext('log', subDir, {}, allowedRoot);
		ctx.continueOnFail.mockReturnValue(false);
		ctx.helpers.resolvePath = jest.fn(async (path: PathLike) => {
			if (path === repoDir) {
				throw new Error('EACCES: permission denied, realpath');
			}
			return await resolveRealPath(path.toString());
		});

		await expect(gitNode.execute.call(ctx)).rejects.toMatchObject({
			message: 'Could not determine the git repository for this path',
			description: expect.stringContaining('EACCES'),
		});
	});

	it('surfaces the git error for a path that is not in a repository', async () => {
		const plain = join(allowedRoot, 'plain');
		mkdirSync(plain);
		const ctx = buildAllowedRootContext('listConfig', plain, {}, allowedRoot);
		ctx.continueOnFail.mockReturnValue(false);

		await expect(gitNode.execute.call(ctx)).rejects.toMatchObject({
			message: 'Could not determine the git repository for this path',
			description: expect.stringContaining('fatal:'),
		});
	});
});
