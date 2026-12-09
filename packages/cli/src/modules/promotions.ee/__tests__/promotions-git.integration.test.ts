import { mockLogger } from '@n8n/backend-test-utils';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { startSelfSignedGitServer } from '@test/self-signed-git-server';

import { STALE_GIT_LOCK_AGE_MS } from '../constants';
import { PromotionLockLostError } from '../promotion-environment-lock.service';
import { PromotionGitError } from '../promotions-git.error';
import { PromotionsGitService } from '../promotions-git.service';
import { buildHttpsGitConfig } from '../promotions-git.utils';
import { createGitRemoteSeed, type TestRemote } from './utils/git-remote-fixture';

describe('Promotion Git credentials', () => {
	it.each([
		{ username: 'git-user', password: 'git-password' },
		{ username: 'user\'"$name', password: 'pass\'"$(printf expanded)`printf expanded`\\end' },
	])('passes literal credential values to Git (%#)', ({ username, password }) => {
		const config = buildHttpsGitConfig({ repositoryUrl: 'https://example.com/repo.git' });
		const args = [
			'-c',
			'credential.helper=',
			...config.flatMap((entry) => ['-c', entry]),
			'credential',
			'fill',
		];

		const result = execFileSync('git', args, {
			encoding: 'utf8',
			input: 'protocol=https\nhost=example.com\npath=repo.git\n\n',
			env: {
				...process.env,
				GIT_TERMINAL_PROMPT: '0',
				N8N_GIT_USERNAME: username,
				N8N_GIT_PASSWORD: password,
			},
		});

		expect(result).toContain(`username=${username}\n`);
		expect(result).toContain(`password=${password}\n`);
		expect(args.join(' ')).not.toContain(username);
		expect(args.join(' ')).not.toContain(password);
	});
});

describe('Promotion Git TLS trust', () => {
	const originalEnv = process.env;
	let server: Awaited<ReturnType<typeof startSelfSignedGitServer>>;

	beforeAll(async () => {
		server = await startSelfSignedGitServer();
	});

	beforeEach(() => {
		process.env = { ...originalEnv };
		delete process.env.GIT_SSL_CAINFO;
		delete process.env.GIT_SSL_CAPATH;
		delete process.env.SSL_CERT_DIR;
	});

	afterAll(async () => {
		process.env = originalEnv;
		await server.close();
	});

	// Runs Git the way simple-git does: with a replaced environment, so only the config reaches it.
	// Async, because the server that Git talks to lives on this event loop.
	const listRemote = async () => {
		const config = buildHttpsGitConfig({ repositoryUrl: server.repositoryUrl });
		await promisify(execFile)(
			'git',
			[...config.flatMap((entry) => ['-c', entry]), 'ls-remote', server.repositoryUrl],
			{ env: { GIT_TERMINAL_PROMPT: '0' } },
		);
	};

	it('rejects a self-signed certificate without GIT_SSL_CAINFO', async () => {
		// libcurl words a failed certificate check differently per version and TLS library.
		await expect(listRemote()).rejects.toThrow(
			/SSL certificate (?:problem|OpenSSL verify result)|server (?:certificate )?verification failed/,
		);
	});

	it('trusts the certificate when GIT_SSL_CAINFO names it', async () => {
		process.env.GIT_SSL_CAINFO = server.certPath;

		await expect(listRemote()).resolves.toBeUndefined();
	});

	// The Docker image sets SSL_CERT_DIR when /opt/custom-certificates holds certificates.
	const useCertificatesDir = async () => {
		const certificatesDir = path.join(server.dir, 'custom-certificates');
		await mkdir(certificatesDir, { recursive: true });
		// OpenSSL finds a certificate in a folder by its subject hash.
		const hash = execFileSync('openssl', ['x509', '-hash', '-noout', '-in', server.certPath], {
			encoding: 'utf8',
		}).trim();
		await writeFile(path.join(certificatesDir, `${hash}.0`), await readFile(server.certPath));
		process.env.SSL_CERT_DIR = certificatesDir;
	};

	const clone = async (folder: string) => {
		const rootFolder = path.join(server.dir, folder);
		return await new PromotionsGitService(mockLogger())
			.clone({
				remoteUrl: server.repositoryUrl,
				credentials: { authType: 'token', username: 'git-user', password: 'git-password' },
				paths: {
					rootFolder,
					repositoryFolder: path.join(rootFolder, 'repository'),
					nextRepositoryFolder: path.join(rootFolder, 'repository-next'),
					sshDir: path.join(rootFolder, 'ssh'),
					trashFolder: path.join(rootFolder, 'trash'),
				},
				branchName: 'main',
				environmentId: 'environment-1',
			})
			.catch((e: unknown) => e);
	};

	it('trusts a certificate in the SSL_CERT_DIR folder of the n8n process for Promotions', async () => {
		await useCertificatesDir();

		await expect(clone('checkout-trusted')).resolves.toBeUndefined();
	});

	it('keeps the shared HTTPS config, which Source Control uses, away from SSL_CERT_DIR', async () => {
		await useCertificatesDir();

		await expect(listRemote()).rejects.toThrow(
			/SSL certificate (?:problem|OpenSSL verify result)|server (?:certificate )?verification failed/,
		);
	});

	it('explains an untrusted certificate with a fixed message', async () => {
		const error = await clone('checkout-untrusted');

		expect(error).toBeInstanceOf(PromotionGitError);
		expect((error as Error).message).toMatch(/^Could not verify the Git host's certificate\./);
	});
});

describe('Promotion Git checkout', () => {
	let tmpRoot: string;

	beforeEach(async () => {
		tmpRoot = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-checkout-'));
	});

	afterEach(async () => {
		await rm(tmpRoot, { recursive: true, force: true });
	});

	it.each([
		{ authType: 'token', username: 'git-user', password: 'git-password' },
		{ authType: 'ssh-key', privateKey: 'unused-private-key' },
	] as const)('bootstraps a checkout from an empty remote ($authType)', async (credentials) => {
		const remotePath = path.join(tmpRoot, 'remote.git');
		execFileSync('git', ['init', '--bare', '--quiet', remotePath]);
		const remoteUrl = pathToFileURL(remotePath).href;
		const rootFolder = path.join(tmpRoot, 'checkout');
		const paths = {
			rootFolder,
			repositoryFolder: path.join(rootFolder, 'repository'),
			nextRepositoryFolder: path.join(rootFolder, 'repository-next'),
			sshDir: path.join(rootFolder, 'ssh'),
			trashFolder: path.join(tmpRoot, 'trash'),
		};

		await new PromotionsGitService(mockLogger()).clone({
			remoteUrl,
			credentials,
			paths,
			branchName: 'main',
			environmentId: 'environment-1',
		});

		const git = (...args: string[]) =>
			execFileSync('git', ['-C', paths.repositoryFolder, ...args], { encoding: 'utf8' }).trim();
		expect(git('remote', 'get-url', 'origin')).toBe(remoteUrl);
		expect(git('symbolic-ref', '--short', 'HEAD')).toBe('main');
	});

	it('keeps the current checkout when the check before the swap throws', async () => {
		const remotePath = path.join(tmpRoot, 'remote.git');
		execFileSync('git', ['init', '--bare', '--quiet', remotePath]);
		const rootFolder = path.join(tmpRoot, 'checkout');
		const paths = {
			rootFolder,
			repositoryFolder: path.join(rootFolder, 'repository'),
			nextRepositoryFolder: path.join(rootFolder, 'repository-next'),
			sshDir: path.join(rootFolder, 'ssh'),
			trashFolder: path.join(tmpRoot, 'trash'),
		};
		const operation = {
			remoteUrl: pathToFileURL(remotePath).href,
			credentials: { authType: 'token', username: 'git-user', password: 'git-password' } as const,
			paths,
			branchName: 'main',
			environmentId: 'environment-1',
		};
		const gitService = new PromotionsGitService(mockLogger());
		await gitService.clone(operation);
		const marker = path.join(paths.repositoryFolder, 'marker');
		await writeFile(marker, 'current');

		await expect(
			gitService.clone({
				...operation,
				beforeSwap: () => {
					throw new PromotionLockLostError();
				},
			}),
		).rejects.toThrow(PromotionLockLostError);

		expect(await readFile(marker, 'utf8')).toBe('current');
		await expect(stat(paths.nextRepositoryFolder)).rejects.toThrow();
		await expect(readdir(paths.trashFolder)).resolves.toEqual([]);
	});

	it('moves the old checkout to trash and empties it after the swap', async () => {
		const remotePath = path.join(tmpRoot, 'remote.git');
		execFileSync('git', ['init', '--bare', '--quiet', remotePath]);
		const rootFolder = path.join(tmpRoot, 'checkout');
		const paths = {
			rootFolder,
			repositoryFolder: path.join(rootFolder, 'repository'),
			nextRepositoryFolder: path.join(rootFolder, 'repository-next'),
			sshDir: path.join(rootFolder, 'ssh'),
			trashFolder: path.join(tmpRoot, 'trash'),
		};
		const operation = {
			remoteUrl: pathToFileURL(remotePath).href,
			credentials: { authType: 'token', username: 'git-user', password: 'git-password' } as const,
			paths,
			branchName: 'main',
			environmentId: 'environment-1',
		};
		const gitService = new PromotionsGitService(mockLogger());
		await gitService.clone(operation);
		const marker = path.join(paths.repositoryFolder, 'marker');
		await writeFile(marker, 'previous');

		await gitService.clone(operation);

		await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
		const head = execFileSync(
			'git',
			['-C', paths.repositoryFolder, 'symbolic-ref', '--short', 'HEAD'],
			{
				encoding: 'utf8',
			},
		).trim();
		expect(head).toBe('main');
		await expect(stat(paths.nextRepositoryFolder)).rejects.toThrow();
		await expect(readdir(paths.trashFolder)).resolves.toEqual([]);
	});
});

describe('Promotion Git reads at a commit', () => {
	let tmpRoot: string;
	let repositoryFolder: string;
	let commitSha: string;
	const git = (...args: string[]) =>
		execFileSync('git', ['-C', repositoryFolder, ...args], { encoding: 'utf8' }).trim();

	beforeAll(async () => {
		tmpRoot = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-tree-'));
		repositoryFolder = path.join(tmpRoot, 'repository');
		execFileSync('git', ['init', '--quiet', '--initial-branch=main', repositoryFolder]);
		await mkdir(path.join(repositoryFolder, 'n8n'), { recursive: true });
		await writeFile(path.join(repositoryFolder, 'n8n', 'a.json'), '{}');
		await writeFile(path.join(repositoryFolder, 'n8n', 'b.json'), '{}');
		// Project beta holds a file over the size limit for one entry.
		const alpha = path.join(repositoryFolder, 'n8n', 'projects', 'alpha-p1');
		const betaWorkflow = path.join(
			repositoryFolder,
			'n8n',
			'projects',
			'beta-p2',
			'workflows',
			'big-w1',
		);
		await mkdir(alpha, { recursive: true });
		await mkdir(betaWorkflow, { recursive: true });
		await writeFile(path.join(alpha, 'project.json'), '{}');
		await writeFile(path.join(betaWorkflow, 'workflow.json'), 'x'.repeat(2048));
		git('add', '--all');
		git(
			'-c',
			'user.name=n8n',
			'-c',
			'user.email=n8n@example.com',
			'commit',
			'--quiet',
			'-m',
			'Add',
		);
		commitSha = git('rev-parse', 'HEAD');
	});

	afterAll(async () => {
		await rm(tmpRoot, { recursive: true, force: true });
	});

	const limits = {
		maxEntries: 5,
		maxEntryBytes: 1024,
		maxUncompressedBytes: 1024,
		maxPathLength: 100,
	};

	const readTree = async (options: { limits: typeof limits; projectId?: string }) =>
		await new PromotionsGitService(mockLogger()).readTreeAtCommit({
			remoteUrl: pathToFileURL(repositoryFolder).href,
			credentials: { authType: 'token', username: 'git-user', password: 'git-password' },
			paths: {
				rootFolder: tmpRoot,
				repositoryFolder,
				nextRepositoryFolder: path.join(tmpRoot, 'next'),
				sshDir: path.join(tmpRoot, 'ssh'),
				trashFolder: path.join(tmpRoot, 'trash'),
			},
			branchName: 'main',
			environmentId: 'environment-1',
			commitSha,
			directory: 'n8n',
			...options,
		});

	it('reads the slice of a project, and checks the limits only on the slice', async () => {
		await expect(readTree({ limits })).rejects.toThrow(
			'Package entry "projects/beta-p2/workflows/big-w1/workflow.json" exceeds the maximum allowed uncompressed size per entry',
		);

		const files = await readTree({ limits: { ...limits, maxEntries: 3 }, projectId: 'p1' });

		expect([...files.keys()].sort()).toEqual([
			'a.json',
			'b.json',
			'projects/alpha-p1/project.json',
		]);
	});

	it.each([
		{
			limit: 'file count',
			lowered: { maxEntries: 1 },
			error: /^Package contains too many entries$/,
		},
		{
			limit: 'path length',
			lowered: { maxPathLength: 5 },
			// The message names the path, so a person can find the file.
			error: /^Package entry path "a.json" exceeds the maximum allowed length$/,
		},
	])('rejects a package over the $limit limit, as Apply does', async ({ lowered, error }) => {
		await expect(
			new PromotionsGitService(mockLogger()).readTreeAtCommit({
				remoteUrl: pathToFileURL(repositoryFolder).href,
				credentials: { authType: 'token', username: 'git-user', password: 'git-password' },
				paths: {
					rootFolder: tmpRoot,
					repositoryFolder,
					nextRepositoryFolder: path.join(tmpRoot, 'next'),
					sshDir: path.join(tmpRoot, 'ssh'),
					trashFolder: path.join(tmpRoot, 'trash'),
				},
				branchName: 'main',
				environmentId: 'environment-1',
				commitSha,
				directory: 'n8n',
				limits: { ...limits, ...lowered },
			}),
		).rejects.toThrow(error);
	});
});

describe('Promotion Git lock files left by a stopped Git process', () => {
	let tmpRoot: string;
	let remote: TestRemote;
	let gitService: PromotionsGitService;
	let operation: Parameters<PromotionsGitService['clone']>[0];
	let movedSha: string;

	const trackingRefLock = () =>
		path.join(operation.paths.repositoryFolder, '.git', 'refs', 'remotes', 'origin', 'main.lock');

	const writeTrackingRefLock = async (ageMs: number) => {
		// A new clone keeps its refs in `packed-refs`, so the ref folder can be missing.
		await mkdir(path.dirname(trackingRefLock()), { recursive: true });
		await writeFile(trackingRefLock(), '');
		const modified = new Date(Date.now() - ageMs);
		await utimes(trackingRefLock(), modified, modified);
	};

	const commitOnRemote = async (message: string) => {
		await writeFile(path.join(remote.workingDir, 'README.md'), `${message}\n`);
		await remote.git.add(['README.md']);
		await remote.git.commit(message);
		return (await remote.git.revparse(['HEAD'])).trim();
	};

	beforeEach(async () => {
		tmpRoot = await mkdtemp(path.join(tmpdir(), 'n8n-promotions-locks-'));
		remote = await createGitRemoteSeed(tmpRoot);
		const rootFolder = path.join(tmpRoot, 'checkout');
		operation = {
			remoteUrl: pathToFileURL(remote.bareDir).href,
			credentials: { authType: 'token', username: 'git-user', password: 'git-password' },
			paths: {
				rootFolder,
				repositoryFolder: path.join(rootFolder, 'repository'),
				nextRepositoryFolder: path.join(rootFolder, 'repository-next'),
				sshDir: path.join(rootFolder, 'ssh'),
				trashFolder: path.join(tmpRoot, 'trash'),
			},
			branchName: 'main',
			environmentId: 'environment-1',
		};
		gitService = new PromotionsGitService(mockLogger());
		await gitService.clone(operation);

		// A fetch that stops before it updates the tracking ref leaves its lock file.
		// The branch then moves, so the next fetch must update that ref.
		movedSha = await commitOnRemote('Moved');
		await remote.git.push('origin', 'main');
	});

	afterEach(async () => {
		await rm(tmpRoot, { recursive: true, force: true });
	});

	it('removes an old lock file, so Promote resets to the moved branch and pushes', async () => {
		await writeTrackingRefLock(STALE_GIT_LOCK_AGE_MS + 60_000);

		const prepared = await gitService.prepareCheckoutForPromotion(operation);
		expect(prepared.commitSha).toBe(movedSha);

		await mkdir(path.join(operation.paths.repositoryFolder, 'n8n'), { recursive: true });
		await writeFile(path.join(operation.paths.repositoryFolder, 'n8n', 'manifest.json'), '{}');
		const { commitSha } = await gitService.commitAndPush({
			...operation,
			author: { name: 'n8n', email: 'n8n@example.com' },
			commitMessage: 'Promote',
			force: false,
			stagePathspec: 'n8n',
			onCheckoutRestored: async () => {},
		});

		expect(
			(await remote.git.raw(['ls-remote', remote.bareDir, 'refs/heads/main'])).split('\t')[0],
		).toBe(commitSha);
		await expect(stat(trackingRefLock())).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('explains a push to the moved branch from the output that simple-git gives', async () => {
		await mkdir(path.join(operation.paths.repositoryFolder, 'n8n'), { recursive: true });
		await writeFile(path.join(operation.paths.repositoryFolder, 'n8n', 'manifest.json'), '{}');

		const error = await gitService
			.commitAndPush({
				...operation,
				author: { name: 'n8n', email: 'n8n@example.com' },
				commitMessage: 'Promote',
				force: false,
				stagePathspec: 'n8n',
				onCheckoutRestored: async () => {},
			})
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(PromotionGitError);
		expect((error as Error).message).toBe(
			'The branch on the Git host has changes that n8n does not have yet. Try again to include them.',
		);
	});

	it('removes an old lock file, so Apply and the change list read the moved branch', async () => {
		await writeTrackingRefLock(STALE_GIT_LOCK_AGE_MS + 60_000);

		const { commitSha } = await gitService.listBranchTree({ ...operation, pathspecs: ['n8n'] });

		expect(commitSha).toBe(movedSha);
		await expect(stat(trackingRefLock())).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('removes an old lock file, so the review diff fetches the moved target branch', async () => {
		await remote.git.checkoutLocalBranch('review');
		const reviewSha = await commitOnRemote('Review');
		await remote.git.push('origin', 'review');
		await writeTrackingRefLock(STALE_GIT_LOCK_AGE_MS + 60_000);

		const { baselineCommitSha } = await gitService.fetchReviewCommits({
			...operation,
			headRef: 'refs/heads/review',
			headCommitSha: reviewSha,
			baseline: { targetBranchName: 'main' },
		});

		expect(baselineCommitSha).toBe(movedSha);
		await expect(stat(trackingRefLock())).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('keeps a recent lock file, which a running Git command on another main can hold', async () => {
		await writeTrackingRefLock(0);

		const error = await gitService
			.listBranchTree({ ...operation, pathspecs: ['n8n'] })
			.catch((e: unknown) => e);

		expect(error).toBeInstanceOf(PromotionGitError);
		expect((error as Error).message).toBe(
			'A Git lock file blocks the n8n checkout. Try again in a few minutes.',
		);
		await expect(stat(trackingRefLock())).resolves.toBeDefined();
	});
});
