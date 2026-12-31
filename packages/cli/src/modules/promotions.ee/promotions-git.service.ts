import type { PromotionProviderAuthType, PromotionSshKeyType } from '@n8n/api-types';
import { Logger } from '@n8n/backend-common';
import { Service } from '@n8n/di';
import type { Dirent } from 'node:fs';
import {
	chmod,
	mkdir,
	mkdtemp,
	readdir,
	rename,
	rm,
	stat,
	unlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pLimit from 'p-limit';
import {
	CheckRepoActions,
	GitError,
	GitPluginError,
	simpleGit,
	type SimpleGit,
	type SimpleGitOptions,
} from 'simple-git';

import { BadRequestError, ServiceUnavailableError, UnexpectedError } from '@n8n/errors';

import { MANIFEST_FILE } from '@/modules/n8n-packages';

import {
	GIT_COMMAND_STALL_TIMEOUT_MS,
	GIT_READ_CONCURRENCY,
	PACKAGE_SUBFOLDER,
	PROMOTION_KEY_COMMENT,
	STALE_GIT_LOCK_AGE_MS,
} from './constants';
import { isInProjectSlice } from './base-branch-files';
import { PromotionReviewCommitsMissingError } from './promotion-review-commits-missing.error';
import { deleteTrash, isMissing, moveToTrash } from './promotion-working-directory.service';
import {
	PromotionGitError,
	PromotionLocalGitError,
	PromotionPushRejectedError,
	PromotionRemoteBranchMissingError,
} from './promotions-git.error';
import {
	buildHttpsGitConfig,
	buildPromotionCaPathConfig,
	HTTPS_GIT_ALLOW_CONFIG,
	buildSshCommand,
	generateSshKeyPair,
} from './promotions-git.utils';
import type { PromotionGitCredentials } from './promotions.types';
import { assertWithinLimits, type TreeReadLimits } from './tree-read-limits';

/** The repository path of the manifest that the export writes. A promotion commits none. */
const PACKAGE_MANIFEST_PATH = `${PACKAGE_SUBFOLDER}/${MANIFEST_FILE}`;

/** Where one environment keeps its checkout and its pinned host keys. */
type PromotionGitPaths = {
	rootFolder: string;
	repositoryFolder: string;
	nextRepositoryFolder: string;
	sshDir: string;
	/** Where removed checkouts go before they are deleted. */
	trashFolder: string;
};

/** The repository, checkout and branch that one Git call works on. */
export type GitOperation = {
	remoteUrl: string;
	credentials: PromotionGitCredentials;
	paths: PromotionGitPaths;
	branchName: string;
	/** Only for logging, so a failure points at the right environment. */
	environmentId: string;
};

type TreeEntry = { path: string; objectName: string; size: number };

/** A full SHA-1 or SHA-256 object name, as `rev-parse` prints it. */
const COMMIT_SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** Lock files directly in `.git`. Every `*.lock` file under `.git/refs` is a lock file too. */
const TOP_LEVEL_LOCK_FILES = ['index.lock', 'HEAD.lock', 'packed-refs.lock'];

const BASE_GIT_OPTIONS = {
	binary: 'git',
	maxConcurrentProcesses: 1,
	trimmed: false,
	timeout: { block: GIT_COMMAND_STALL_TIMEOUT_MS },
	config: ['core.autocrlf=false'],
} satisfies Partial<SimpleGitOptions>;

/**
 * Plain-Git transport. Takes plain values, so it never sees an ORM entity and can
 * be given a snapshot taken before the operation started.
 */
@Service()
export class PromotionsGitService {
	/** Concurrent fetches and pushes on one checkout race on the same tracking ref. */
	private readonly checkoutLocks = new Map<string, ReturnType<typeof pLimit>>();

	constructor(private readonly logger: Logger) {
		this.logger = this.logger.scoped('promotions');
	}

	/** Runs every Git command on a checkout. It removes stale lock files before `operation`. */
	private async lockCheckout<T>(
		repositoryFolder: string,
		environmentId: string,
		operation: () => Promise<T>,
	) {
		let lock = this.checkoutLocks.get(repositoryFolder);
		if (!lock) {
			lock = pLimit(1);
			this.checkoutLocks.set(repositoryFolder, lock);
		}
		return await lock(async () => {
			await this.removeStaleLockFiles(repositoryFolder, environmentId);
			return await operation();
		});
	}

	/**
	 * Removes the Git lock files that a stopped Git process left. Git cannot remove them after
	 * a crash or a SIGKILL, and a leftover file makes every later command that needs it fail.
	 *
	 * The checkout lock stops all Git commands of this process on the checkout. But mains can
	 * share one checkout on a shared volume, so a lock file can belong to a running command on
	 * another main. Thus only lock files older than `STALE_GIT_LOCK_AGE_MS` are removed.
	 *
	 * A failure is only logged. When the lock file stays, Git reports it.
	 */
	private async removeStaleLockFiles(repositoryFolder: string, environmentId: string) {
		const gitDir = path.join(repositoryFolder, '.git');
		try {
			for (const lockFile of await listLockFiles(gitDir)) {
				if (!(await removeIfStale(path.join(gitDir, lockFile)))) continue;
				this.logger.debug('Removed a leftover Git lock file from the promotion checkout', {
					environmentId,
					lockFile,
				});
			}
		} catch (error) {
			this.logger.warn('Failed to remove leftover Git lock files from the promotion checkout', {
				environmentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	/** The provider's auth method decides which remote URL forms are accepted. */
	validateRemoteUrl(remoteUrl: string, authType: PromotionProviderAuthType) {
		// `new URL()` silently strips control characters, so reject them up front to
		// keep the persisted/git-handed URL identical to what we validated.
		for (const char of remoteUrl) {
			const code = char.charCodeAt(0);
			if (code < 32 || code === 127) {
				throw new BadRequestError('Remote URL must not contain control characters');
			}
		}
		if (authType === 'token') {
			this.validateHttpRemoteUrl(remoteUrl);
		} else {
			this.validateSshRemoteUrl(remoteUrl);
		}
	}

	// Credentials must come from the encrypted provider payload, never the remote URL.
	private validateHttpRemoteUrl(remoteUrl: string) {
		let url: URL;
		try {
			url = new URL(remoteUrl);
		} catch {
			throw new BadRequestError('Remote URL must be a valid HTTP or HTTPS URL');
		}
		if (!['http:', 'https:'].includes(url.protocol)) {
			throw new BadRequestError('Username and password providers require an HTTP(S) remote URL');
		}
		if (url.username || url.password) {
			throw new BadRequestError('Remote URL must not contain credentials');
		}
	}

	// Accept only SSH remotes; Git transport helpers and local paths can execute or expose host data.
	private validateSshRemoteUrl(remoteUrl: string) {
		const error = new BadRequestError(
			'SSH key providers require an ssh:// or [user@]host:path remote URL',
		);

		if (remoteUrl.startsWith('-') || remoteUrl.includes('::')) throw error;

		const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(remoteUrl);
		if (scheme) {
			if (scheme[1].toLowerCase() !== 'ssh') throw error;
			let url: URL;
			try {
				url = new URL(remoteUrl);
			} catch {
				throw error;
			}
			if (url.password) throw new BadRequestError('Remote URL must not contain credentials');
			if (!url.hostname || !url.pathname || url.pathname === '/') throw error;
			return;
		}

		// On Windows, Git interprets drive-letter prefixes as local paths.
		if (process.platform === 'win32' && /^[a-zA-Z]:/.test(remoteUrl)) throw error;

		// Git uses the default SSH user when the remote omits one.
		const isScpLike = /^(?:[a-zA-Z0-9_.-]+@)?[a-zA-Z0-9._][a-zA-Z0-9._-]*:[^\s]+$/.test(remoteUrl);
		if (!isScpLike) throw error;
	}

	async validateBranchName(branchName: string) {
		try {
			await simpleGit().raw(['check-ref-format', '--branch', branchName]);
		} catch {
			throw new BadRequestError(`Invalid Git branch name: ${branchName}`);
		}
	}

	async generateSshKeyPair(keyType: PromotionSshKeyType) {
		return await generateSshKeyPair(keyType, PROMOTION_KEY_COMMENT);
	}

	/** `beforeSwap` runs just before the new clone replaces the checkout, and can stop it by throwing. */
	async clone({
		remoteUrl,
		credentials,
		paths,
		branchName,
		environmentId,
		beforeSwap,
	}: GitOperation & { beforeSwap?: () => void }) {
		await this.validateBranchName(branchName);
		await mkdir(paths.rootFolder, { recursive: true });
		const { repositoryFolder, nextRepositoryFolder, sshDir } = paths;
		let trashed: string | undefined;

		try {
			await this.lockCheckout(repositoryFolder, environmentId, async () => {
				await rm(nextRepositoryFolder, { recursive: true, force: true });
				try {
					// Clone from the root so repository-next sits beside the checkout.
					await this.withGit(
						{ remoteUrl, credentials, repoDir: paths.rootFolder, sshDir },
						async (git) => {
							const branchRefs = await git.listRemote([
								'--heads',
								remoteUrl,
								`refs/heads/${branchName}`,
							]);
							if (!branchRefs.trim()) {
								// Bootstrap only an empty remote; otherwise the requested branch is missing.
								const anyRefs = await git.listRemote([remoteUrl]);
								if (anyRefs.trim()) {
									throw new PromotionRemoteBranchMissingError(branchName);
								}
								// branchName is check-ref-format validated and passed without a shell.
								await git.raw(['init', `--initial-branch=${branchName}`, nextRepositoryFolder]);
								// simple-git 4 blocks `-C`, so add the remote from inside the new repository.
								await simpleGit({ ...BASE_GIT_OPTIONS, baseDir: nextRepositoryFolder }).addRemote(
									'origin',
									remoteUrl,
								);
							} else {
								await git.clone(remoteUrl, nextRepositoryFolder, [
									'--branch',
									branchName,
									'--single-branch',
									'--no-tags',
									// Keep the stall timeout fed during a healthy transfer.
									'--progress',
								]);
							}
							beforeSwap?.();
							// A rename to trash, so the old checkout leaves its path at once.
							trashed = await moveToTrash(repositoryFolder, paths.trashFolder);
							await rename(nextRepositoryFolder, repositoryFolder);
						},
					);
				} catch (error) {
					await rm(nextRepositoryFolder, { recursive: true, force: true });
					throw error;
				}
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		} finally {
			// After the swap, or after a failed rename. Either way the old checkout is not in use.
			if (trashed) await this.deleteTrashAfterSwap(trashed, environmentId);
		}
	}

	/** A failed deletion only leaves disk in use. */
	private async deleteTrashAfterSwap(trashed: string, environmentId: string) {
		try {
			await deleteTrash([trashed]);
		} catch (error) {
			this.logger.warn('Failed to delete the old promotion checkout in the trash', {
				environmentId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	async hasCheckout(repositoryFolder: string): Promise<boolean> {
		try {
			// Do not accept a directory merely nested under another checkout.
			return await simpleGit({
				baseDir: repositoryFolder,
				binary: 'git',
				maxConcurrentProcesses: 1,
			}).checkIsRepo(CheckRepoActions.IS_REPO_ROOT);
		} catch {
			return false;
		}
	}

	async commitAndPush({
		remoteUrl,
		credentials,
		paths,
		branchName,
		targetBranchName,
		environmentId,
		author,
		commitMessage,
		force,
		stagePathspec,
		onCheckoutRestored,
		rollbackOnFailure = false,
		beforePush,
	}: GitOperation & {
		/** Push to this new branch instead of the configured base branch. */
		targetBranchName?: string;
		author: { name: string; email: string };
		commitMessage: string;
		force: boolean;
		stagePathspec: string;
		/** Called only after the checkout returns to its base commit. */
		onCheckoutRestored: () => Promise<void>;
		rollbackOnFailure?: boolean;
		/** Runs just before the push. A throw stops the push, and the usual recovery runs. */
		beforePush?: () => void;
	}): Promise<{ commitSha: string }> {
		try {
			return await this.lockCheckout(
				paths.repositoryFolder,
				environmentId,
				async () =>
					await this.withGit(
						{
							remoteUrl,
							credentials,
							repoDir: paths.repositoryFolder,
							sshDir: paths.sshDir,
							// Process-local identity, so a concurrent op can't change repo-wide config.
							config: [`user.name=${author.name}`, `user.email=${author.email}`],
						},
						async (git) => {
							if (targetBranchName) {
								return await this.commitAndPushToTargetBranch(git, {
									branchName,
									targetBranchName,
									commitMessage,
									stagePathspec,
									onCheckoutRestored,
									beforePush,
								});
							}

							// Empty on a repository with no commits yet.
							const previousHead = rollbackOnFailure
								? (
										await git.raw([
											'for-each-ref',
											'--format=%(objectname)',
											`refs/heads/${branchName}`,
										])
									).trim()
								: undefined;
							try {
								await this.commitPackage(git, stagePathspec, commitMessage);
								const commitSha = (await git.revparse(['HEAD'])).trim();

								beforePush?.();
								if (force) {
									await git.push('origin', branchName, ['-f']);
								} else {
									await git.push('origin', branchName);
								}

								return { commitSha };
							} catch (error) {
								if (previousHead !== undefined) {
									try {
										// Restore Git state. The caller restores the package files.
										if (previousHead) {
											await git.raw(['reset', '--mixed', previousHead]);
										} else {
											// Remove the first commit and clear the index.
											await git.raw(['update-ref', '-d', 'HEAD']);
											await git.raw(['read-tree', '--empty']);
										}
									} catch {
										this.logger.warn(
											'Failed to restore the Git revision after a failed promotion',
											{
												environmentId,
												branchName,
											},
										);
									}
								}
								throw error;
							}
						},
					),
			);
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName: targetBranchName ?? branchName });
		}
	}

	/** Whether the remote holds the branch. Throws when the remote can't be reached. */
	async hasRemoteBranch(operation: GitOperation): Promise<boolean> {
		const { remoteUrl, credentials, paths, branchName, environmentId } = operation;
		try {
			// The lock also covers SSH, which can write known_hosts in sshDir.
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const refs = await this.withGit(
					{ remoteUrl, credentials, repoDir: paths.repositoryFolder, sshDir: paths.sshDir },
					async (git) => await git.listRemote(['--heads', 'origin', `refs/heads/${branchName}`]),
				);
				return refs.trim() !== '';
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Reset the checkout to the latest base branch before one promotion. Returns the commit it
	 * reset to, so later reads of the base need no second fetch. With `createBaseOnEmptyRemote`, a
	 * remote with no refs at all first gets the base branch with one empty commit by that author.
	 */
	async prepareCheckoutForPromotion(
		operation: GitOperation,
		{
			createBaseOnEmptyRemote,
		}: {
			createBaseOnEmptyRemote?: CreateBaseOnEmptyRemote;
		} = {},
	): Promise<{ commitSha: string }> {
		const { remoteUrl, credentials, paths, branchName, environmentId } = operation;
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				return await this.withGit(
					{
						remoteUrl,
						credentials,
						repoDir: paths.repositoryFolder,
						sshDir: paths.sshDir,
						// Process-local identity, so a concurrent op can't change repo-wide config.
						config: createBaseOnEmptyRemote
							? [
									`user.name=${createBaseOnEmptyRemote.author.name}`,
									`user.email=${createBaseOnEmptyRemote.author.email}`,
								]
							: [],
					},
					async (git) => {
						const branchRefs = await git.listRemote([
							'--heads',
							'origin',
							`refs/heads/${branchName}`,
						]);
						if (!branchRefs.trim()) {
							// With other refs on the remote, n8n does not guess where the base branch starts.
							if (!createBaseOnEmptyRemote || (await git.listRemote(['origin'])).trim()) {
								throw new PromotionRemoteBranchMissingError(branchName);
							}
							await this.pushEmptyBaseBranch(git, branchName, createBaseOnEmptyRemote);
						}

						await git.fetch(
							'origin',
							`+refs/heads/${branchName}:refs/remotes/origin/${branchName}`,
							['--progress'],
						);
						await git.raw(['reset', '--hard', `origin/${branchName}`]);
						// `reset --hard` keeps untracked files, and a crashed promotion can leave some in the package.
						await git.raw(['clean', '-ffdx', '--', PACKAGE_SUBFOLDER]);
						return { commitSha: (await git.revparse(['HEAD'])).trim() };
					},
				);
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Empties the local base branch before the first push of a branch that the remote does not hold.
	 * Without a remote-tracking ref, this checkout never saw the branch on the remote, so a local
	 * commit or package file is left from an earlier attempt that was never pushed. A remote-tracking
	 * ref means the branch was deleted on the remote, so the local branch stays as it is.
	 */
	async prepareCheckoutForFirstPush({
		paths,
		branchName,
		environmentId,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'>): Promise<void> {
		try {
			await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const trackingRef = `refs/remotes/origin/${branchName}`;
				const tracked = (
					await git.raw(['for-each-ref', '--format=%(objectname)', trackingRef])
				).trim();
				if (tracked) return;

				const localBranch = `refs/heads/${branchName}`;
				const head = (
					await git.raw(['for-each-ref', '--format=%(objectname)', localBranch])
				).trim();
				if (head) await git.raw(['update-ref', '-d', localBranch]);
				await git.raw(['read-tree', '--empty']);
				// The files of a removed commit are now untracked, so this also removes them.
				await git.raw(['clean', '-ffdx', '--', PACKAGE_SUBFOLDER]);
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/** The commit of the local branch, or `undefined` when the checkout has no such branch. */
	async findLocalBranchHead({
		paths,
		branchName,
		environmentId,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'>): Promise<string | undefined> {
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const head = (
					await git.raw(['for-each-ref', '--format=%(objectname)', `refs/heads/${branchName}`])
				).trim();
				return head === '' ? undefined : head;
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/** Pushes one empty commit as the base branch of a remote that has no refs. */
	private async pushEmptyBaseBranch(
		git: SimpleGit,
		branchName: string,
		{ beforePush }: CreateBaseOnEmptyRemote,
	) {
		// An empty tree, so a review diff shows the whole package as added.
		await git.raw(['read-tree', '--empty']);
		const tree = (await git.raw(['write-tree'])).trim();
		const commit = (
			await git.raw(['commit-tree', tree, '-m', 'Create the base branch for n8n promotions'])
		).trim();
		beforePush();
		// Without force, so a base branch that appeared meanwhile is never overwritten.
		await git.push('origin', `${commit}:refs/heads/${branchName}`);
	}

	/** Stages the package, including removed files, and commits it. */
	private async commitPackage(git: SimpleGit, stagePathspec: string, commitMessage: string) {
		await git.add(['--all', '--', stagePathspec]);
		// Reads derive the package from the entity files. A promotion commits no manifest, and removes
		// one that an export or an earlier promotion left, so merge requests do not conflict on it.
		// simple-git runs `git rm -f`. Without `-f`, Git refuses the manifest that `add` just staged.
		await git.rm(['--ignore-unmatch', '--', PACKAGE_MANIFEST_PATH]);
		// `git commit` fails when nothing is staged. Report that as a user error, not a Git failure.
		// The removal of an old manifest alone is not a change to promote.
		const staged = await git.diff([
			'--cached',
			'--name-only',
			'--',
			stagePathspec,
			`:(exclude)${PACKAGE_MANIFEST_PATH}`,
		]);
		if (!staged.trim()) {
			throw new BadRequestError('Nothing to promote. The branch already matches the selection.');
		}
		await git.commit(commitMessage);
	}

	/** Push one commit to a new branch and restore the local base branch. */
	private async commitAndPushToTargetBranch(
		git: SimpleGit,
		{
			branchName,
			targetBranchName,
			commitMessage,
			stagePathspec,
			onCheckoutRestored,
			beforePush,
		}: {
			branchName: string;
			targetBranchName: string;
			commitMessage: string;
			stagePathspec: string;
			onCheckoutRestored: () => Promise<void>;
			beforePush?: () => void;
		},
	): Promise<{ commitSha: string }> {
		const preCommitHead = (
			await git.raw(['for-each-ref', '--format=%(objectname)', `refs/heads/${branchName}`])
		).trim();
		if (!preCommitHead) {
			throw new BadRequestError(`Local branch does not exist: ${branchName}`);
		}

		try {
			await this.commitPackage(git, stagePathspec, commitMessage);
			const commitSha = (await git.revparse(['HEAD'])).trim();
			beforePush?.();
			await git.push('origin', `HEAD:refs/heads/${targetBranchName}`);
			return { commitSha };
		} finally {
			await this.restorePromotionBase(git, {
				branchName,
				targetBranchName,
				preCommitHead,
				onCheckoutRestored,
			});
		}
	}

	private async restorePromotionBase(
		git: SimpleGit,
		{
			branchName,
			targetBranchName,
			preCommitHead,
			onCheckoutRestored,
		}: {
			branchName: string;
			targetBranchName: string;
			preCommitHead: string;
			onCheckoutRestored: () => Promise<void>;
		},
	): Promise<void> {
		try {
			await git.raw(['reset', '--hard', preCommitHead]);
		} catch {
			this.logger.warn('Failed to restore Git checkout after promotion', {
				branchName,
				targetBranchName,
			});
			return;
		}

		try {
			await onCheckoutRestored();
		} catch {
			// The checkout is usable, but it stays untrusted until the next clone.
			this.logger.warn('Failed to trust the Git checkout after promotion', {
				branchName,
				targetBranchName,
			});
		}
	}

	private async fetchBranch({
		remoteUrl,
		credentials,
		paths,
		branchName,
	}: GitOperation): Promise<void> {
		await this.withGit(
			{ remoteUrl, credentials, repoDir: paths.repositoryFolder, sshDir: paths.sshDir },
			async (git) => {
				// --progress keeps the stall-timeout timer fed during a healthy transfer.
				await git.fetch('origin', `+refs/heads/${branchName}:refs/remotes/origin/${branchName}`, [
					'--progress',
				]);
			},
		);
	}

	async refreshCheckout(operation: GitOperation): Promise<{ commitSha: string }> {
		const { paths, branchName, environmentId } = operation;
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				await this.fetchBranch(operation);
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				await git.raw(['reset', '--hard', `origin/${branchName}`]);
				return { commitSha: (await git.revparse(['HEAD'])).trim() };
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Fetches the branch and returns its remote tip. When `pathspecs` holds a path, it also lists the
	 * tree of the tip under the paths. Otherwise it lists nothing, for a caller that needs only the
	 * commit.
	 */
	async listBranchTree({
		pathspecs,
		...operation
	}: GitOperation & { pathspecs?: readonly string[] }): Promise<{
		commitSha: string | null;
		lsTreeOutput: string;
	}> {
		const { remoteUrl, credentials, paths, branchName, environmentId } = operation;
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				try {
					await this.fetchBranch(operation);
				} catch (error) {
					const cached = await git.branch(['--remotes', '--list', `origin/${branchName}`]);
					if (cached.all.length > 0) throw error;

					const refs = await this.withGit(
						{ remoteUrl, credentials, repoDir: paths.repositoryFolder, sshDir: paths.sshDir },
						async (git) => await git.listRemote(['origin']),
					);
					if (!refs.trim()) return { commitSha: null, lsTreeOutput: '' };
					throw error;
				}
				const commitSha = (await git.revparse([`refs/remotes/origin/${branchName}`])).trim();
				const lsTreeOutput = pathspecs?.length
					? await git.raw(['ls-tree', '-r', '-z', commitSha, '--', ...pathspecs])
					: '';
				return { commitSha, lsTreeOutput };
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Reports whether the local branch's last commit holds a path under one of `pathspecs`. False
	 * when it has no commits.
	 */
	async hasCommittedPath({
		paths,
		branchName,
		environmentId,
		pathspecs,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'> & {
		pathspecs: readonly string[];
	}): Promise<boolean> {
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const head = (
					await git.raw(['for-each-ref', '--format=%(objectname)', `refs/heads/${branchName}`])
				).trim();
				if (!head || pathspecs.length === 0) return false;
				return (await git.raw(['ls-tree', head, '--', ...pathspecs])).trim() !== '';
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/** The paths among `filePaths` that exist at the commit. */
	async findPathsAtCommit({
		paths,
		branchName,
		environmentId,
		commitSha,
		filePaths,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'> & {
		commitSha: string;
		filePaths: readonly string[];
	}): Promise<Set<string>> {
		if (!COMMIT_SHA.test(commitSha)) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		if (filePaths.length === 0) return new Set();
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const output = await git.raw([
					'ls-tree',
					'-r',
					'-z',
					'--name-only',
					commitSha,
					'--',
					...filePaths,
				]);
				return new Set(output.split('\0').filter(Boolean));
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Reads files of one commit. With `limits`, it lists the sizes first and reads all files in one
	 * `cat-file --batch`. It leaves out a file above the entry limit and a path that the commit
	 * does not hold. It reads no file when there are more paths than `maxEntries`, or when the
	 * files together are above `maxUncompressedBytes`.
	 */
	async readFilesAtCommit({
		paths,
		branchName,
		environmentId,
		commitSha,
		filePaths,
		limits,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'> & {
		commitSha: string;
		filePaths: readonly string[];
		limits?: Pick<TreeReadLimits, 'maxEntries' | 'maxEntryBytes' | 'maxUncompressedBytes'>;
	}): Promise<Map<string, string>> {
		if (!COMMIT_SHA.test(commitSha)) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		if (filePaths.length === 0) return new Map();
		// Check the count first, so a long list of paths never goes to Git.
		if (limits && filePaths.length > limits.maxEntries) return new Map();
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const options = { ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder };
				if (limits) {
					const entries = blobsWithinSize(
						await simpleGit(options).raw(['ls-tree', '-l', '-z', commitSha, '--', ...filePaths]),
						limits.maxEntryBytes,
					);
					const totalBytes = entries.reduce((total, { size }) => total + size, 0);
					if (entries.length === 0 || totalBytes > limits.maxUncompressedBytes) return new Map();
					return new Map(
						[...(await readBlobBatch(options, entries))].map(
							([filePath, content]) => [filePath, content.toString('utf8')] as const,
						),
					);
				}
				const git = simpleGit({ ...options, maxConcurrentProcesses: GIT_READ_CONCURRENCY });
				const files = await Promise.all(
					filePaths.map(
						async (filePath) => [filePath, await git.show([`${commitSha}:${filePath}`])] as const,
					),
				);
				return new Map(files);
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/** The blob SHA of each file under `directory` at the commit, by repository path. */
	async listFilesAtCommit({
		paths,
		branchName,
		environmentId,
		commitSha,
		directory,
	}: Pick<GitOperation, 'paths' | 'branchName' | 'environmentId'> & {
		commitSha: string;
		directory: string;
	}): Promise<Map<string, string>> {
		if (!COMMIT_SHA.test(commitSha)) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const tree = await git.raw(['ls-tree', '-r', '-l', '-z', commitSha, '--', `${directory}/`]);
				return new Map(
					parseTreeEntries(tree, directory).map(({ path: entryPath, objectName }) => [
						`${directory}/${entryPath}`,
						objectName,
					]),
				);
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Makes the commits of one review available in the checkout and returns its baseline.
	 * An open review diffs against the merge base with the latest target branch, so it always
	 * fetches: an old target branch gives an old merge base after a rebase. The commits of a
	 * merged or closed review do not change, so it fetches only when the checkout lacks one.
	 */
	async fetchReviewCommits({
		headRef,
		headCommitSha,
		baseline,
		...operation
	}: GitOperation & {
		/** The host ref that holds the review head. */
		headRef: string;
		headCommitSha: string;
		/** A pinned baseline can name the target branch, which can still hold the commits. */
		baseline: { targetBranchName: string } | { commitSha: string; targetBranchName?: string };
	}): Promise<{ baselineCommitSha: string }> {
		const { remoteUrl, credentials, paths, branchName, environmentId } = operation;
		const commitShas = [headCommitSha, ...('commitSha' in baseline ? [baseline.commitSha] : [])];
		if (!commitShas.every((sha) => COMMIT_SHA.test(sha))) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		if (baseline.targetBranchName) await this.validateBranchName(baseline.targetBranchName);
		const missingCommits = new PromotionReviewCommitsMissingError();
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder });
				const hasCommits = async () => {
					for (const sha of commitShas) if (!(await hasCommit(git, sha))) return false;
					return true;
				};
				const remoteGit = {
					remoteUrl,
					credentials,
					repoDir: paths.repositoryFolder,
					sshDir: paths.sshDir,
				};
				const fetch = async (refspecs: string[]) =>
					await this.withGit(
						remoteGit,
						// --progress keeps the stall-timeout timer fed during a healthy transfer.
						async (remote) => await remote.raw(['fetch', '--progress', 'origin', ...refspecs]),
					);
				// A fetch of a ref that the remote does not have fails, so check the refs first.
				const listRemoteRefs = async (refs: string[]) => {
					const output = await this.withGit(
						remoteGit,
						async (remote) => await remote.raw(['ls-remote', 'origin', ...refs]),
					);
					return new Set(
						output
							.split('\n')
							.map((line) => line.split('\t')[1])
							.filter(Boolean),
					);
				};

				if ('commitSha' in baseline) {
					if (!(await hasCommits())) {
						// GitLab deletes the head ref 14 days after a review closes or merges. The commits
						// of a merged review can still be on the target branch, so fetch what is left.
						const sources = [{ ref: headRef, refspec: headRef }];
						const target = baseline.targetBranchName;
						if (target) {
							const ref = `refs/heads/${target}`;
							sources.push({ ref, refspec: `+${ref}:refs/remotes/origin/${target}` });
						}
						const existing = await listRemoteRefs(sources.map(({ ref }) => ref));
						const available = sources.filter(({ ref }) => existing.has(ref));
						if (available.length > 0) await fetch(available.map(({ refspec }) => refspec));
					}
					if (!(await hasCommits())) throw missingCommits;
					return { baselineCommitSha: baseline.commitSha };
				}

				const targetRef = `refs/remotes/origin/${baseline.targetBranchName}`;
				await fetch([headRef, `+refs/heads/${baseline.targetBranchName}:${targetRef}`]);
				if (!(await hasCommits())) throw missingCommits;
				let mergeBase = '';
				try {
					mergeBase = (await git.raw(['merge-base', headCommitSha, targetRef])).trim();
				} catch {
					// Git exits with an error when the commits share no history.
				}
				if (!COMMIT_SHA.test(mergeBase)) {
					throw new BadRequestError(
						`The review has no common commit with the target branch ${baseline.targetBranchName}.`,
					);
				}
				return { baselineCommitSha: mergeBase };
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/**
	 * Fetches the branch when this checkout lacks the commit. The fetch changes only refs and
	 * objects, so a read path can call this without the environment lock.
	 */
	async ensureCommit({ commitSha, ...operation }: GitOperation & { commitSha: string }) {
		const { paths, branchName, environmentId } = operation;
		if (!COMMIT_SHA.test(commitSha)) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		try {
			await this.lockCheckout(
				paths.repositoryFolder,
				environmentId,
				async () => await this.fetchMissingCommit(operation, commitSha),
			);
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	/** Run under the checkout lock. */
	private async fetchMissingCommit(operation: GitOperation, commitSha: string) {
		const git = simpleGit({ ...BASE_GIT_OPTIONS, baseDir: operation.paths.repositoryFolder });
		// Another main may have served the preview, so this checkout can lack its commit.
		if (await hasCommit(git, commitSha)) return;
		await this.fetchBranch(operation);
		if (!(await hasCommit(git, commitSha))) {
			throw new BadRequestError(
				'The branch no longer has the commit of the preview. Load the preview again.',
			);
		}
	}

	/**
	 * Reads every file under `directory` at the commit, keyed by its path inside `directory`.
	 * One `cat-file --batch` reads all files: a `git show` per file takes seconds for a large package.
	 * The limits are checked on the listed sizes, before any content is read.
	 */
	async readTreeAtCommit({
		commitSha,
		directory,
		limits,
		projectId,
		...operation
	}: GitOperation & {
		commitSha: string;
		directory: string;
		limits: TreeReadLimits;
		/** Reads only the slice of this project, and checks the limits on the slice. */
		projectId?: string;
	}): Promise<Map<string, Buffer>> {
		const { paths, branchName, environmentId } = operation;
		if (!COMMIT_SHA.test(commitSha)) {
			throw new UnexpectedError('The commit SHA is not a Git object name');
		}
		try {
			return await this.lockCheckout(paths.repositoryFolder, environmentId, async () => {
				const options = { ...BASE_GIT_OPTIONS, baseDir: paths.repositoryFolder };
				await this.fetchMissingCommit(operation, commitSha);
				const tree = await simpleGit(options).raw([
					'ls-tree',
					'-r',
					'-l',
					'-z',
					commitSha,
					'--',
					`${directory}/`,
				]);
				const entries = parseTreeEntries(
					tree,
					directory,
					projectId === undefined
						? undefined
						: (entryPath) => isInProjectSlice(entryPath, projectId),
				);
				assertWithinLimits(entries, limits);
				if (entries.length === 0) return new Map();
				return await readBlobBatch(options, entries);
			});
		} catch (error) {
			throw this.mapGitError(error, { environmentId, branchName });
		}
	}

	// Configure credentials per operation and remove temporary SSH key material afterwards.
	private async withGit<T>(
		{
			remoteUrl,
			credentials,
			repoDir,
			sshDir,
			config: extraConfig = [],
		}: {
			remoteUrl: string;
			credentials: PromotionGitCredentials;
			repoDir: string;
			sshDir: string;
			config?: string[];
		},
		operation: (git: SimpleGit) => Promise<T>,
	) {
		await mkdir(repoDir, { recursive: true });
		const options = {
			...BASE_GIT_OPTIONS,
			baseDir: repoDir,
			config: [...BASE_GIT_OPTIONS.config, ...extraConfig],
		};
		let temporaryFolder: string | undefined;

		try {
			let git: SimpleGit;
			if (credentials.authType === 'token') {
				const config = [
					...options.config,
					...buildHttpsGitConfig({ repositoryUrl: remoteUrl }),
					...buildPromotionCaPathConfig(),
				];

				git = simpleGit({
					...options,
					config,
					allowConfig: HTTPS_GIT_ALLOW_CONFIG,
					allowEnvironment: ['GIT_TERMINAL_PROMPT'],
				})
					.env('GIT_TERMINAL_PROMPT', '0')
					// Git translates its messages. The failure explanations match the English text.
					.env('LC_ALL', 'C')
					.env('N8N_GIT_USERNAME', credentials.username)
					.env('N8N_GIT_PASSWORD', credentials.password);
			} else {
				temporaryFolder = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-'));
				const privateKeyPath = path.join(temporaryFolder, 'private-key');
				await writeFile(privateKeyPath, credentials.privateKey, { mode: 0o600 });
				await chmod(privateKeyPath, 0o600);
				// Keep the host key outside the resettable checkout.
				await mkdir(sshDir, { recursive: true });
				const sshCommand = buildSshCommand({
					privateKeyPath,
					knownHostsPath: path.join(sshDir, 'known_hosts'),
				});
				git = simpleGit({
					...options,
					allowEnvironment: ['GIT_SSH_COMMAND', 'GIT_TERMINAL_PROMPT'],
				})
					.env('GIT_SSH_COMMAND', sshCommand)
					.env('GIT_TERMINAL_PROMPT', '0')
					.env('LC_ALL', 'C');
			}
			return await operation(git);
		} finally {
			if (temporaryFolder) await rm(temporaryFolder, { recursive: true, force: true });
		}
	}

	// Git output can hold text from the Git host, so the response and the log get fixed text only.
	private mapGitError(error: unknown, ctx: { environmentId: string; branchName: string }): Error {
		if (error instanceof BadRequestError || error instanceof ServiceUnavailableError) return error;

		if (error instanceof GitPluginError && error.plugin === 'timeout') {
			this.logger.warn('Git operation stalled', ctx);
			return new ServiceUnavailableError('The Git operation timed out. Please try again.');
		}

		const output = error instanceof GitError ? error.message : '';
		const remote = isRemoteGitError(error);
		// A remote command can also stop for a local cause, for example a clone into a full disk.
		const failure = explainGitFailure(
			output,
			remote ? [...CLIENT_GIT_FAILURES, ...REMOTE_GIT_FAILURES] : LOCAL_GIT_FAILURES,
		);
		const cause = failure?.cause ?? 'unknown';
		const httpStatus = failure ? undefined : findHttpStatus(output);
		// The text console prints only the message, so the message carries the cause.
		this.logger.warn(
			httpStatus
				? `Git operation failed (${cause}, HTTP ${httpStatus})`
				: `Git operation failed (${cause})`,
			{ ...ctx, cause, ...(httpStatus && { httpStatus }) },
		);
		const message = failure?.message ?? GIT_FAILURE_MESSAGE;
		if (!remote) return new PromotionLocalGitError(message);
		return cause === 'push_rejected'
			? new PromotionPushRejectedError(message)
			: new PromotionGitError(message);
	}
}

type CreateBaseOnEmptyRemote = {
	author: { name: string; email: string };
	/** Runs just before the push of the base branch. A throw stops the push. */
	beforePush: () => void;
};

const GIT_FAILURE_MESSAGE =
	'Could not complete the Git operation. If it keeps failing, check the n8n server logs.';

type GitFailures = ReadonlyArray<{ cause: string; message: string; lines: RegExp[] }>;

// Each pattern matches a whole line that Git or OpenSSH prints, so `remote:` lines and text
// inside a URL cannot match. SSH server text has no prefix, so it is not filtered.
// Checked with Git 2.55, OpenSSH 10.3, and libcurl 8.5, 8.7, 8.14, and 8.21 (wording differs).
const REMOTE_GIT_FAILURES: GitFailures = [
	{
		cause: 'http_authentication',
		message: 'Git authentication failed. Check the provider credentials.',
		// Git: HTTP 401 after the credentials were sent
		lines: [/^fatal: Authentication failed for '.*'$/],
	},
	{
		cause: 'ssh_authentication',
		message: "SSH authentication failed. Check that the Git host has the provider's public key.",
		// OpenSSH: the server rejected every offered method
		lines: [/^(?:\S+@\S+: )?Permission denied \([\w,-]+\)\.$/],
	},
	{
		cause: 'repository_unavailable',
		message:
			"The Git repository is unavailable or access was denied. Check the repository URL and the provider's permissions.",
		// Git: HTTP 404, then HTTP 403 through libcurl
		lines: [
			/^fatal: repository '.*' not found$/,
			/^fatal: unable to access '.*': The requested URL returned error: 403$/,
		],
	},
	{
		cause: 'host_unreachable',
		message: 'Could not reach the Git host. Check the repository hostname and network connection.',
		// libcurl, then OpenSSH: DNS lookup or connection failed, also through a proxy
		lines: [
			/^fatal: unable to access '.*': Could not resolve host: \S+(?: \([^()]*\))?$/,
			/^fatal: unable to access '.*': Failed to connect to \S+(?: port \d+)?(?: over proxy \S+)?(?: after \d+ ms)?: [^:]+$/,
			/^ssh: Could not resolve hostname \S+: .+$/,
			/^ssh: connect to host \S+ port \d+: .+$/,
		],
	},
	{
		cause: 'ssh_host_key',
		message:
			"Could not verify the Git host's SSH key. Ask your administrator to check the trusted host key.",
		// OpenSSH: the host key is not the pinned one
		lines: [/^Host key verification failed\.$/],
	},
	{
		cause: 'certificate_untrusted',
		message:
			"Could not verify the Git host's certificate. If the Git host uses a private certificate authority, add its certificate to /opt/custom-certificates or set GIT_SSL_CAINFO on the n8n server.",
		// libcurl with LibreSSL or OpenSSL, then GnuTLS: the issuer is not trusted
		lines: [
			/^fatal: unable to access '.*': SSL certificate (?:problem|OpenSSL verify result): (?:unable to get local issuer certificate|self[- ]signed certificate(?: in certificate chain)?)(?: \(\d+\))?$/,
			/^fatal: unable to access '.*': (?:server|SSL certificate) verification failed: certificate signer not trusted\. \(CAfile: .+\)$/,
		],
	},
	{
		cause: 'certificate_unverified',
		message:
			"Could not verify the Git host's certificate. Check that it is valid and has not expired. If the Git host uses a private certificate authority, add its certificate to /opt/custom-certificates or set GIT_SSL_CAINFO on the n8n server.",
		// libcurl 8.5 with GnuTLS prints this for an untrusted and for an expired certificate
		lines: [/^fatal: unable to access '.*': server certificate verification failed\. CAfile: .+$/],
	},
	{
		cause: 'certificate_expired',
		message:
			"The Git host's certificate has expired. Ask the Git host's administrator to renew it.",
		lines: [
			/^fatal: unable to access '.*': SSL certificate (?:problem|OpenSSL verify result): certificate has expired(?: \(\d+\))?$/,
			/^fatal: unable to access '.*': (?:server|SSL certificate) verification failed: certificate has expired\. \(CAfile: .+\)$/,
		],
	},
	{
		cause: 'certificate_hostname',
		message:
			"The Git host's certificate does not match the hostname in the repository URL. Check the repository URL.",
		lines: [
			/^fatal: unable to access '.*': SSL: no alternative certificate subject name matches target (?:host ?name|ipv4 address) '[^']*'$/,
			/^fatal: unable to access '.*': SSL: certificate subject name \(.+\) does not match target host ?name '[^']*'$/,
			// libcurl 8.7 and 8.21, for a certificate without alternative names
			/^fatal: unable to access '.*': SSL: certificate subject name '[^']*' does not match target host ?name '[^']*'$/,
		],
	},
	{
		cause: 'tls_handshake',
		message:
			'Could not open a secure connection to the Git host. Check the protocol (http or https) and port in the repository URL, and any proxy between n8n and the Git host.',
		// libcurl: the TLS handshake failed, for example https on a plain http port
		lines: [
			/^fatal: unable to access '.*': TLS connect error: .+$/,
			/^fatal: unable to access '.*': (?:GnuTLS, handshake failed|gnutls_handshake\(\) failed): .+$/,
			/^fatal: unable to access '.*': LibreSSL\/[\d.]+: error:[\dA-F]+:SSL routines:.+$/,
		],
	},
	{
		cause: 'server_error',
		message:
			'The Git host returned a server error. Try again later. If it keeps failing, check that the Git host is available.',
		lines: [/^fatal: unable to access '.*': The requested URL returned error: 5\d\d$/],
	},
	{
		cause: 'proxy_authentication',
		message:
			'The proxy server asked for authentication. Check the user name and password in the proxy URL of the n8n server.',
		lines: [/^fatal: unable to access '.*': CONNECT tunnel failed, response 407$/],
	},
	{
		cause: 'proxy_refused',
		message:
			'The proxy server refused the connection to the Git host. Ask your network administrator to allow the Git host.',
		lines: [/^fatal: unable to access '.*': CONNECT tunnel failed, response 403$/],
	},
	{
		cause: 'push_rejected',
		message:
			'The Git host rejected the push. Check the branch protection and push rules of the branch on the Git host.',
		// simple-git pushes with --porcelain. The server refused the update, for example branch protection or a ruleset. Git's own technical errors are not a refusal.
		lines: [
			/^!\t\S+:\S+\t\[remote rejected\] \((?!(?:n\/a \()?(?:failed to (?:update ref|lock|write)|incorrect old value provided|unpacker error|missing necessary objects|unable to migrate objects|transaction failed to start|atomic transaction failed|bad pack|shallow error|unknown failure)).+\)$/,
		],
	},
	{
		cause: 'branch_behind',
		message:
			'The branch on the Git host has changes that n8n does not have yet. Try again to include them.',
		lines: [/^!\t\S+:\S+\t\[rejected\] \((?:fetch first|non-fast-forward)\)$/],
	},
];

/** Returns a failure only for one clear cause. Several causes mean the evidence is unclear. */
function explainGitFailure(output: string, failures: GitFailures) {
	const lines = output.split(/\r?\n|\r/);
	const matches = failures.filter((failure) =>
		lines.some((line) => failure.lines.some((pattern) => pattern.test(line))),
	);
	return matches.length === 1 ? matches[0] : undefined;
}

const HTTP_STATUS =
	/^fatal: unable to access '[^'\n]*': The requested URL returned error: (\d{3})$/m;

/** Only the status number, because other text in Git's output can come from the Git host. */
function findHttpStatus(output: string): number | undefined {
	const status = HTTP_STATUS.exec(output)?.[1];
	return status ? Number(status) : undefined;
}

const REMOTE_GIT_COMMANDS = new Set(['clone', 'fetch', 'push', 'pull', 'ls-remote']);

/** The subcommand decides remote or local. The message is read only to pick fixed text. */
function isRemoteGitError(error: unknown): error is GitError {
	if (!(error instanceof GitError)) return false;
	const commands = error.task?.commands ?? [];
	for (let index = 0; index < commands.length; index++) {
		// `-c key=value` passes config before the subcommand.
		if (commands[index] === '-c') {
			index++;
			continue;
		}
		if (commands[index].startsWith('-')) continue;
		return REMOTE_GIT_COMMANDS.has(commands[index]);
	}
	return false;
}

/**
 * Git's own line for a lock file that already exists, for example
 * `error: cannot lock ref '<ref>': Unable to create '<path>.lock': File exists.`
 * Lines from the remote start with `remote:`, so they cannot match.
 */
const LOCK_FILE_EXISTS =
	/^(?:error|fatal): (?:cannot lock ref '[^'\n]*': )?Unable to create '([^'\n]+\.lock)': File exists\.$/m;

// n8n removes a lock file when it is older than STALE_GIT_LOCK_AGE_MS.
const CHECKOUT_LOCKED = {
	cause: 'checkout_locked',
	message: 'A Git lock file blocks the n8n checkout. Try again in a few minutes.',
};

// Git says this for a failed read and for a failed write.
const CHECKOUT_PERMISSION_DENIED = {
	cause: 'checkout_permission_denied',
	message:
		"n8n can't read or write its Git checkout. Check that the n8n process can read and write the n8n user folder.",
};

const DISK_FULL = {
	cause: 'disk_full',
	message: 'The n8n server is out of disk space. Free up disk space and try again.',
};

// Failures of a local Git command. Only the n8n server prints these.
const LOCAL_GIT_FAILURES: GitFailures = [
	{ ...CHECKOUT_LOCKED, lines: [LOCK_FILE_EXISTS] },
	{ ...CHECKOUT_PERMISSION_DENIED, lines: [/^(?:fatal|error): .+: Permission denied$/] },
	{ ...DISK_FULL, lines: [/^fatal: .+: No space left on device$/] },
];

// Over SSH, Git relays Git host errors without a prefix, so remote commands get client-only lines.
const CLIENT_GIT_FAILURES: GitFailures = [
	{ ...CHECKOUT_LOCKED, lines: [LOCK_FILE_EXISTS] },
	{
		...CHECKOUT_PERMISSION_DENIED,
		lines: [
			/^fatal: could not create work tree dir '[^']*': Permission denied$/,
			/^error: cannot open '[^']*FETCH_HEAD': Permission denied$/,
		],
	},
	{ ...DISK_FULL, lines: [/^fatal: write error: No space left on device$/] },
];

/**
 * The lock files that can exist, as paths inside `gitDir`. Ref names can contain `/`, so a
 * ref lock file can sit in a subfolder of `refs`. A missing `.git` gives only files that do
 * not exist.
 */
async function listLockFiles(gitDir: string): Promise<string[]> {
	const refEntries = await readdir(path.join(gitDir, 'refs'), {
		recursive: true,
		withFileTypes: true,
	}).catch((error: unknown): Dirent[] => {
		if (isMissing(error)) return [];
		throw error;
	});
	const refLockFiles = refEntries
		.filter((entry) => entry.isFile() && entry.name.endsWith('.lock'))
		.map((entry) => path.relative(gitDir, path.join(entry.parentPath, entry.name)));
	return [...TOP_LEVEL_LOCK_FILES, ...refLockFiles];
}

/** Returns whether it removed the file. A missing file is not an error. */
async function removeIfStale(lockFile: string): Promise<boolean> {
	try {
		const { mtimeMs } = await stat(lockFile);
		if (Date.now() - mtimeMs < STALE_GIT_LOCK_AGE_MS) return false;
		await unlink(lockFile);
		return true;
	} catch (error) {
		if (isMissing(error)) return false;
		throw error;
	}
}

async function hasCommit(git: SimpleGit, commitSha: string): Promise<boolean> {
	try {
		await git.raw(['cat-file', '-e', `${commitSha}^{commit}`]);
		return true;
	} catch {
		return false;
	}
}

/**
 * The regular files in `ls-tree -l -z` output whose size is at most `maxBytes`. A symlink has
 * mode 120000, and its content is the target path, not a file.
 */
function blobsWithinSize(output: string, maxBytes: number): TreeEntry[] {
	return output
		.split('\0')
		.filter(Boolean)
		.flatMap((line) => {
			const tab = line.indexOf('\t');
			const [mode, type, objectName, size] = line.slice(0, tab).split(/\s+/);
			return type === 'blob' && mode !== '120000' && Number(size) <= maxBytes
				? [{ path: line.slice(tab + 1), objectName, size: Number(size) }]
				: [];
		});
}

/**
 * Parses `ls-tree -r -l -z`. Like a package folder on disk, the tree may hold only regular files.
 * With `select`, it checks and returns only the entries that `select` keeps.
 */
function parseTreeEntries(
	output: string,
	directory: string,
	select?: (entryPath: string) => boolean,
): TreeEntry[] {
	return output
		.split('\0')
		.filter(Boolean)
		.flatMap((line) => {
			const tab = line.indexOf('\t');
			const [mode, type, objectName, size] = line.slice(0, tab).split(/\s+/);
			const entryPath = line.slice(tab + 1 + directory.length + 1);
			if (select && !select(entryPath)) return [];
			if (type !== 'blob' || mode === '120000') {
				throw new BadRequestError(`Package contains a disallowed entry type for "${entryPath}"`);
			}
			return [{ path: entryPath, objectName, size: Number(size) }];
		});
}

/** `cat-file --batch` prints `<name> <type> <size>\n<content>\n` for each object, in input order. */
/** Reads the content of the listed blobs in one `cat-file --batch`, keyed by path. */
async function readBlobBatch(
	options: Partial<SimpleGitOptions>,
	entries: TreeEntry[],
): Promise<Map<string, Buffer>> {
	const objectNames = entries.map(({ objectName }) => objectName).join('\n') + '\n';
	const output: Buffer = await simpleGit({
		...options,
		input: () => objectNames,
	}).binaryCatFile(['--batch']);
	return splitBatchOutput(output, entries);
}

function splitBatchOutput(output: Buffer, entries: TreeEntry[]): Map<string, Buffer> {
	const files = new Map<string, Buffer>();
	let offset = 0;
	for (const { path: entryPath, size } of entries) {
		const contentStart = output.indexOf('\n', offset) + 1;
		files.set(entryPath, output.subarray(contentStart, contentStart + size));
		offset = contentStart + size + 1;
	}
	if (offset !== output.length) {
		throw new UnexpectedError('Git returned a different amount of file content than it listed');
	}
	return files;
}
