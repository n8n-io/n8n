import type { EnvPaths } from '../config/paths';
import { readEnvFile, setEnvValue } from '../env/secret-store';
import type { RigEnv } from '../environment';
import { RigError } from '../errors';
import { RIG } from '../meta';
import type { ProcessComponent } from '../topology/components';
import { effectivePort, isReady, readinessProbe } from './health';
import { liveState } from './state';

export interface OwnerCredentials {
	email: string;
	firstName: string;
	lastName: string;
	password: string;
}

export const DEFAULT_OWNER: OwnerCredentials = {
	email: 'test@n8n.io',
	firstName: 'Test',
	lastName: 'User',
	password: 'Test1234',
};

export const OWNER_KEY_PREFIX = 'RIG_OWNER_';

/** The secrets.env keys of the owner credentials. */
export const OWNER_KEYS: Record<keyof OwnerCredentials, string> = {
	email: `${OWNER_KEY_PREFIX}EMAIL`,
	firstName: `${OWNER_KEY_PREFIX}FIRST_NAME`,
	lastName: `${OWNER_KEY_PREFIX}LAST_NAME`,
	password: `${OWNER_KEY_PREFIX}PASSWORD`,
};

const FIELDS = Object.keys(OWNER_KEYS) as Array<keyof OwnerCredentials>;

export function isOwnerKey(key: string): boolean {
	return key.startsWith(OWNER_KEY_PREFIX);
}

function storedValues(paths: EnvPaths): Map<string, string> {
	return new Map(readEnvFile(paths.secrets).map((entry) => [entry.key, entry.value]));
}

/** The credentials of the last owner setup. Undefined before the first setup. */
export function storedOwner(paths: EnvPaths): OwnerCredentials | undefined {
	const values = storedValues(paths);
	if (!values.has(OWNER_KEYS.email)) return undefined;
	return ownerCredentials(paths, {}, values);
}

/** The credentials for a setup: the flags, then secrets.env, then the defaults. */
export function ownerCredentials(
	paths: EnvPaths,
	overrides: Partial<OwnerCredentials> = {},
	values = storedValues(paths),
): OwnerCredentials {
	const pick = (field: keyof OwnerCredentials) =>
		overrides[field] ?? values.get(OWNER_KEYS[field]) ?? DEFAULT_OWNER[field];
	return {
		email: pick('email'),
		firstName: pick('firstName'),
		lastName: pick('lastName'),
		password: pick('password'),
	};
}

/** Writes only the changed values, so secrets.env stays as it is on a rerun. */
export function saveOwner(paths: EnvPaths, credentials: OwnerCredentials): void {
	const values = storedValues(paths);
	for (const field of FIELDS) {
		if (values.get(OWNER_KEYS[field]) !== credentials[field]) {
			setEnvValue(paths.secrets, OWNER_KEYS[field], credentials[field]);
		}
	}
}

/** The owner setup endpoint of a main, on the host port of the main. */
export function ownerSetupUrl(main: ProcessComponent, env: Record<string, string>): string {
	const port = effectivePort(env.N8N_PORT, main.ports.http);
	const rest = (env.N8N_ENDPOINT_REST ?? 'rest').replace(/^\/+|\/+$/g, '');
	return `http://127.0.0.1:${port}/${rest}/owner/setup`;
}

/** The `message` of an n8n error body, or the body as it is. */
function errorMessage(text: string): string {
	try {
		const body: unknown = JSON.parse(text);
		return body && typeof body === 'object' && 'message' in body && typeof body.message === 'string'
			? body.message
			: text;
	} catch {
		return text;
	}
}

/** Sends one owner setup request. `exists` when the instance has an owner already. */
export async function requestOwnerSetup(
	url: string,
	credentials: OwnerCredentials,
): Promise<'created' | 'exists'> {
	let response: Response;
	try {
		response = await fetch(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(credentials),
			signal: AbortSignal.timeout(10_000),
		});
	} catch (error) {
		throw new RigError(
			`Cannot reach ${url}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
	if (response.ok) return 'created';
	const message = errorMessage(await response.text());
	if (response.status === 400 && /owner already setup/i.test(message)) return 'exists';
	throw new RigError(`n8n refused the owner setup (HTTP ${response.status}): ${message}`);
}

/** Sets up the owner of `main-1`, and saves the credentials after a new setup. */
export async function setupEnvOwner(
	env: RigEnv,
	overrides: Partial<OwnerCredentials> = {},
): Promise<{ result: 'created' | 'exists'; credentials: OwnerCredentials }> {
	const main = env.component('main-1');
	if (main?.kind !== 'process') throw new RigError('This environment has no main-1.');
	const { env: resolved } = env.resolve(main);
	if (!liveState(env.paths, main.name) || !(await isReady(readinessProbe(main, resolved)))) {
		throw new RigError('main-1 is not running or not ready.', `Start it with \`${RIG} up\`.`);
	}
	const credentials = ownerCredentials(env.paths, overrides);
	const result = await requestOwnerSetup(ownerSetupUrl(main, resolved), credentials);
	if (result === 'created') saveOwner(env.paths, credentials);
	return { result, credentials };
}

export function describeOwner(credentials: OwnerCredentials): string {
	return `email ${credentials.email}, password ${credentials.password}`;
}
