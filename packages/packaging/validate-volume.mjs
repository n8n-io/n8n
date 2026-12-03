import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

const MAX_LOGICAL_BYTES = 8 * 1024 ** 3;

function isWithin(root, path) {
	const target = relative(root, path);
	return target !== '..' && !target.startsWith(`..${sep}`) && !isAbsolute(target);
}

export async function validateVolume(directory) {
	const root = await realpath(directory);
	let logicalBytes = 0;

	async function walk(parent) {
		for (const name of await readdir(parent)) {
			const path = join(parent, name);
			const info = await lstat(path);
			if (info.isDirectory()) {
				await walk(path);
			} else if (info.isSymbolicLink()) {
				const target = await readlink(path);
				if (
					isAbsolute(target) ||
					!isWithin(root, join(parent, target)) ||
					!isWithin(root, await realpath(path))
				) {
					throw new Error(`Symlink leaves the bundle: ${path}`);
				}
			} else if (info.isFile()) {
				logicalBytes += info.size;
				if (logicalBytes > MAX_LOGICAL_BYTES) {
					throw new Error('Volume exceeds the 8 GiB total logical file size limit');
				}
			} else {
				throw new Error(`Unsupported file type: ${path}`);
			}
		}
	}

	await walk(root);
}
