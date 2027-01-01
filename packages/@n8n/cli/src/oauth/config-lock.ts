import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

import { CONFIG_LOCK_FILE, ensureConfigDir } from '../config';

/** A lock this old belongs to a process that stopped. Work under the lock must be shorter. */
export const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 30_000;
const LOCK_RETRY_MS = 50;

function isErrorCode(error: unknown, code: string): boolean {
	return error instanceof Error && 'code' in error && error.code === code;
}

function tryAcquire(owner: string): boolean {
	try {
		fs.writeFileSync(CONFIG_LOCK_FILE, owner, { flag: 'wx', mode: 0o600 });
		return true;
	} catch (error) {
		if (isErrorCode(error, 'EEXIST')) return false;
		throw error;
	}
}

function removeStaleLock(): void {
	try {
		if (Date.now() - fs.statSync(CONFIG_LOCK_FILE).mtimeMs > LOCK_STALE_MS) {
			fs.rmSync(CONFIG_LOCK_FILE, { force: true });
		}
	} catch (error) {
		// The owner released the lock in the meantime.
		if (!isErrorCode(error, 'ENOENT')) throw error;
	}
}

function release(owner: string): void {
	try {
		// Another process owns the lock now if this one held it for too long.
		if (fs.readFileSync(CONFIG_LOCK_FILE, 'utf-8') === owner) fs.rmSync(CONFIG_LOCK_FILE);
	} catch (error) {
		if (!isErrorCode(error, 'ENOENT')) throw error;
	}
}

/** Run `fn` while no other CLI process changes the config. Use it for every config write. */
export async function withConfigLock<T>(fn: () => Promise<T>): Promise<T> {
	ensureConfigDir();
	const owner = randomUUID();
	const deadline = Date.now() + LOCK_WAIT_MS;

	while (!tryAcquire(owner)) {
		if (Date.now() > deadline) {
			throw new Error(`Could not lock the CLI config. Remove ${CONFIG_LOCK_FILE} and try again.`);
		}
		removeStaleLock();
		await sleep(LOCK_RETRY_MS);
	}

	try {
		return await fn();
	} finally {
		release(owner);
	}
}
