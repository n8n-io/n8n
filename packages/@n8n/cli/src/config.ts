import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const CONFIG_DIR = path.join(os.homedir(), '.n8n-cli');
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
export const CONFIG_LOCK_FILE = path.join(CONFIG_DIR, 'config.lock');

/** A browser sign-in. The tokens are valid for `resource` only. */
export interface OAuthSession {
	/** Public API URL that the tokens were issued for, for example `https://n8n.example.com/api/v1`. */
	resource: string;
	issuer: string;
	clientId: string;
	tokenEndpoint: string;
	revocationEndpoint?: string;
	accessToken: string;
	refreshToken: string;
	/** When the access token expires, in milliseconds. */
	expiresAt: number;
	/** ID of the user, if the access token shows it. */
	userId?: string;
	/** Email of the user, if the token can read it. */
	email?: string;
}

export interface CliConfig {
	url?: string;
	apiKey?: string;
	apiEndpoint?: string;
	oauth?: OAuthSession;
	/** Registered OAuth client IDs by issuer. They outlive a session, so a new login reuses them. */
	oauthClients?: Record<string, string>;
}

export function ensureConfigDir(): void {
	if (!fs.existsSync(CONFIG_DIR)) {
		fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
	}
}

export function readConfig(): CliConfig {
	try {
		const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
		return JSON.parse(raw) as CliConfig;
	} catch {
		return {};
	}
}

/**
 * Replaces the config file in one step, so a parallel command never reads a partial file.
 * The new file also gets mode `0600` when the old file had a wider mode.
 */
export function writeConfig(config: CliConfig): void {
	ensureConfigDir();
	const temporaryFile = `${CONFIG_FILE}.${process.pid}.tmp`;
	try {
		fs.writeFileSync(temporaryFile, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
		fs.renameSync(temporaryFile, CONFIG_FILE);
	} catch (error) {
		fs.rmSync(temporaryFile, { force: true });
		throw error;
	}
}

/** Resolve URL, credential and API endpoint from flags > env > config file */
export function resolveConnection(flags: {
	url?: string;
	apiKey?: string;
	apiEndpoint?: string;
}): { url?: string; apiKey?: string; apiEndpoint?: string; oauth?: OAuthSession } {
	const config = flags.url && flags.apiKey && flags.apiEndpoint ? {} : readConfig();
	const explicitApiKey = flags.apiKey ?? process.env.N8N_API_KEY;
	return {
		url: flags.url ?? process.env.N8N_URL ?? config.url,
		apiKey: explicitApiKey ?? config.apiKey,
		apiEndpoint: flags.apiEndpoint ?? process.env.N8N_PUBLIC_API_ENDPOINT ?? config.apiEndpoint,
		oauth: explicitApiKey === undefined ? config.oauth : undefined,
	};
}
