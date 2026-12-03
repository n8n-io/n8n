import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

export interface Config {
	port: number;
	/** URL where users and n8n reach this server. Used for MCP URLs and the built-in registry. */
	publicUrl: string;
	dataDir: string;
	encryptionKey: string;
	/** Directory of the built UI. Not served when it does not exist. */
	uiDir: string;
	/** Timeout for outgoing HTTP requests, in milliseconds. */
	requestTimeoutMs: number;
	/** Maximum size of an outgoing HTTP response body, in bytes. */
	maxResponseBytes: number;
}

function loadEncryptionKey(dataDir: string): string {
	const fromEnv = process.env.CONNECTORS_ENCRYPTION_KEY;
	if (fromEnv) return fromEnv;
	// Like n8n, generate a key on first start and keep it in the data directory.
	const file = join(dataDir, 'encryption.key');
	if (existsSync(file)) return readFileSync(file, 'utf8').trim();
	const key = randomBytes(32).toString('base64');
	writeFileSync(file, key, { mode: 0o600 });
	return key;
}

export function loadConfig(): Config {
	const port = Number(process.env.CONNECTORS_PORT ?? 5680);
	const dataDir = resolve(process.env.CONNECTORS_DATA_DIR ?? join(homedir(), '.n8n-connectors'));
	mkdirSync(dataDir, { recursive: true });

	return {
		port,
		publicUrl: (process.env.CONNECTORS_PUBLIC_URL ?? `http://localhost:${port}`).replace(
			/\/+$/,
			'',
		),
		dataDir,
		encryptionKey: loadEncryptionKey(dataDir),
		uiDir: resolve(
			process.env.CONNECTORS_UI_DIR ?? join(__dirname, '..', '..', 'connectors-ui', 'dist'),
		),
		requestTimeoutMs: Number(process.env.CONNECTORS_REQUEST_TIMEOUT_MS ?? 30_000),
		maxResponseBytes: Number(process.env.CONNECTORS_MAX_RESPONSE_BYTES ?? 5 * 1024 * 1024),
	};
}
