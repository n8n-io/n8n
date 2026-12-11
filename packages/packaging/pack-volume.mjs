import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, link, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

import { validateVolume } from './validate-volume.mjs';

const exec = promisify(execFile);

async function findGnuTar() {
	const override = process.env.VOLUME_TAR;
	for (const command of override ? [override] : ['tar', 'gtar']) {
		try {
			const { stdout } = await exec(command, ['--version'], {
				env: { ...process.env, LC_ALL: 'C', TAR_OPTIONS: '' },
			});
			if (stdout.startsWith('tar (GNU tar)')) return command;
		} catch {
			continue;
		}
	}
	if (override) throw new Error(`VOLUME_TAR must point to an executable GNU tar: ${override}`);
	throw new Error(
		'GNU tar is required. On macOS, run `brew install gnu-tar`. Otherwise install GNU tar or set VOLUME_TAR to its path.',
	);
}

function start(command, args, options) {
	const child = spawn(command, args, options);
	const done = once(child, 'close').then(([code, signal]) => {
		if (code !== 0) throw new Error(`${command} failed (${signal ?? code})`);
	});
	return { child, done };
}

export async function run(command, args, options = {}) {
	await start(command, args, { stdio: ['ignore', 2, 2], ...options }).done;
}

export async function sha256(path) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest('hex');
}

async function archive(tarCommand, directory, destination) {
	const env = { ...process.env, LC_ALL: 'C', TAR_OPTIONS: '', GZIP: '' };
	const tar = start(
		tarCommand,
		[
			'--format=gnu',
			'--sort=name',
			'--mtime=@0',
			'--owner=0',
			'--group=0',
			'--numeric-owner',
			'--mode=a+rX,u+w,go-w,a-st',
			'--hard-dereference',
			'-cf',
			'-',
			'-C',
			directory,
			'.',
		],
		{ env, stdio: ['ignore', 'pipe', 'inherit'] },
	);
	const gzip = start('gzip', ['-n'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
	const results = await Promise.allSettled([
		tar.done,
		gzip.done,
		pipeline(tar.child.stdout, gzip.child.stdin),
		pipeline(gzip.child.stdout, createWriteStream(destination, { flags: 'wx' })),
	]);
	const failure = results.find((result) => result.status === 'rejected');
	if (failure) throw failure.reason;
}

export async function packVolume(
	recipe,
	{ version, architecture = 'amd64', inputDirectory, sourceImage, outputDirectory },
) {
	const name = recipe.name(version, architecture);
	if (!/^[a-z0-9][a-z0-9._-]*$/.test(name)) throw new Error(`Invalid volume name: ${name}`);
	const tarCommand = await findGnuTar();
	const output = resolve(outputDirectory);
	await mkdir(output, { recursive: true });
	const pending = await mkdtemp(join(output, '.volume-'));
	let work;
	try {
		work = await mkdtemp(join(tmpdir(), 'n8n-volume-'));
		const staged = join(work, 'staged');
		const extracted = join(work, 'extracted');
		const filename = `${name}.tar.gz`;
		const temporaryArchive = join(pending, filename);
		const path = join(output, filename);
		await mkdir(staged);
		await recipe.stage({
			directory: staged,
			inputDirectory,
			sourceImage,
			version,
			architecture,
			run,
		});
		await validateVolume(staged);
		await archive(tarCommand, staged, temporaryArchive);
		await mkdir(extracted);
		await run(tarCommand, ['-xf', temporaryArchive, '-C', extracted], {
			env: { ...process.env, TAR_OPTIONS: '', GZIP: '' },
		});
		await recipe.smokeTest({ directory: extracted, version, architecture, run });
		const digest = await sha256(temporaryArchive);
		await chmod(temporaryArchive, 0o644);
		await link(temporaryArchive, path);
		return { name, path, sha256: digest };
	} finally {
		await Promise.all([
			work && rm(work, { recursive: true, force: true }),
			rm(pending, { recursive: true, force: true }),
		]);
	}
}
