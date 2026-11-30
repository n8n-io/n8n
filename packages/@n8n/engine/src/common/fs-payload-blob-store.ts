import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type {
	BlobRef,
	PayloadBlobPutInput,
	PayloadBlobStore,
	PayloadRedactor,
} from './bounded-payload.types';

const SENSITIVE_KEY_PATTERN =
	/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|password|passwd|secret|client[-_]?secret|private[-_]?key|access[-_]?token|refresh[-_]?token|id[-_]?token|token)$/i;

const MAX_REDACTION_DEPTH = 64;

function redactValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
	if (value === null || typeof value !== 'object') return value;
	if (ArrayBuffer.isView(value)) return value;
	if (depth >= MAX_REDACTION_DEPTH) return '[TRUNCATED]';
	if (seen.has(value)) return '[CIRCULAR]';
	seen.add(value);

	try {
		if (Array.isArray(value)) {
			return value.map((item) => redactValue(item, depth + 1, seen));
		}
		const record = value as Record<string, unknown>;
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(record)) {
			out[key] = SENSITIVE_KEY_PATTERN.test(key)
				? '[REDACTED]'
				: redactValue(record[key], depth + 1, seen);
		}
		return out;
	} finally {
		seen.delete(value);
	}
}

/** Default zero-DI secret-scrubbing payload redactor for Engine v2. */
export const defaultPayloadRedactor: PayloadRedactor = {
	redact<T>(value: T): T {
		return redactValue(value, 0, new WeakSet<object>()) as T;
	},
};

export interface FileSystemPayloadBlobStoreOptions {
	/** Directory where content-addressed payload blobs are stored. */
	baseDir?: string;
}

/**
 * Production filesystem-backed `PayloadBlobStore` for Engine v2.
 *
 * Writes content-addressed blobs atomically (temp file + rename) and enforces
 * directory confinement when resolving `file://` URIs.
 */
export class FileSystemPayloadBlobStore implements PayloadBlobStore {
	private readonly baseDir: string;

	constructor(options: FileSystemPayloadBlobStoreOptions = {}) {
		this.baseDir = path.resolve(
			options.baseDir ?? path.join(os.tmpdir(), 'n8n-engine-payload-blobs'),
		);
	}

	async put(input: PayloadBlobPutInput): Promise<Omit<BlobRef, 'redacted'>> {
		await mkdir(this.baseDir, { recursive: true, mode: 0o700 });
		const sha256 = input.sha256 || createHash('sha256').update(input.body).digest('hex');
		const finalPath = path.join(this.baseDir, `${sha256}.blob`);
		const tempPath = path.join(
			this.baseDir,
			`.${sha256}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
		);

		await writeFile(tempPath, input.body, { mode: 0o600 });
		await rename(tempPath, finalPath);

		const ttlMs =
			Number.isFinite(input.ttlSeconds) && input.ttlSeconds > 0
				? input.ttlSeconds * 1000
				: 3600 * 1000;

		return {
			uri: pathToFileURL(finalPath).href,
			bytes: input.body.byteLength,
			sha256,
			contentType: input.contentType,
			expiresAt: new Date(Date.now() + ttlMs).toISOString(),
		};
	}

	async get(uri: string): Promise<Buffer> {
		const targetPath = path.resolve(fileURLToPath(uri));
		const relative = path.relative(this.baseDir, targetPath);
		if (relative.startsWith('..') || path.isAbsolute(relative)) {
			throw new RangeError('Blob URI resolves outside the configured blob store directory');
		}
		return await readFile(targetPath);
	}
}
