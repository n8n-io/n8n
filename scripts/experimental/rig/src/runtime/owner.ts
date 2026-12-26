import { compareSync, hashSync } from 'bcryptjs';

import type { EnvPaths } from '../config/paths';
import { readEnvFile, setEnvValue } from '../env/secret-store';
import { RigError } from '../errors';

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

export const OWNER_HASH_KEY = `${OWNER_KEY_PREFIX}PASSWORD_HASH`;

const FIELDS = Object.keys(OWNER_KEYS) as Array<keyof OwnerCredentials>;

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 64;

/** The minimum length n8n applies for a `N8N_PASSWORD_MIN_LENGTH` value: from 8 to 64. */
export function passwordMinLength(value: string | undefined): number {
	const parsed = Number.parseInt(value ?? '', 10);
	if (!Number.isFinite(parsed)) return PASSWORD_MIN_LENGTH;
	return Math.min(Math.max(parsed, PASSWORD_MIN_LENGTH), PASSWORD_MAX_LENGTH);
}

/** The rules n8n checks when a user sets a password, so the password stays valid if n8n stops managing the owner. */
function passwordRules(minLength: number): Array<[RegExp, string]> {
	return [
		[
			new RegExp(`^.{${minLength},${PASSWORD_MAX_LENGTH}}$`, 's'),
			`${minLength} to ${PASSWORD_MAX_LENGTH} characters long`,
		],
		[/\d/, 'at least 1 number'],
		[/[A-Z]/, 'at least 1 uppercase letter'],
	];
}

const FIELD_LABELS: Record<keyof OwnerCredentials, string> = {
	email: 'email',
	firstName: 'first name',
	lastName: 'last name',
	password: 'password',
};

export function isOwnerKey(key: string): boolean {
	return key.startsWith(OWNER_KEY_PREFIX);
}

function storedValues(paths: EnvPaths): Map<string, string> {
	return new Map(readEnvFile(paths.secrets).map((entry) => [entry.key, entry.value]));
}

/** The credentials for the owner: the overrides, then secrets.env, then the defaults. */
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
export function saveOwner(
	paths: EnvPaths,
	credentials: OwnerCredentials,
	minLength = PASSWORD_MIN_LENGTH,
): void {
	const empty = FIELDS.filter((field) => credentials[field].trim() === '');
	if (empty.length > 0) {
		throw new RigError(
			`The owner needs a value for ${empty.map((field) => FIELD_LABELS[field]).join(', ')}. Nothing changed.`,
		);
	}
	const broken = passwordRules(minLength).filter(([rule]) => !rule.test(credentials.password));
	if (broken.length > 0) {
		throw new RigError(
			`The owner password must be ${broken.map(([, rule]) => rule).join(', ')}. Nothing changed.`,
		);
	}
	const values = storedValues(paths);
	for (const field of FIELDS) {
		if (values.get(OWNER_KEYS[field]) !== credentials[field]) {
			setEnvValue(paths.secrets, OWNER_KEYS[field], credentials[field]);
		}
	}
}

const verified = new Set<string>();

function matches(password: string, hash: string): boolean {
	const key = `${hash}\0${password}`;
	if (verified.has(key)) return true;
	if (!compareSync(password, hash)) return false;
	verified.add(key);
	return true;
}

/**
 * The saved bcrypt hash of the password. bcrypt salts are random, so a new
 * hash on every resolve would show drift: rig hashes again only when the
 * password changed.
 */
function passwordHash(paths: EnvPaths, password: string, values: Map<string, string>): string {
	const saved = values.get(OWNER_HASH_KEY);
	if (saved && matches(password, saved)) return saved;
	const hash = hashSync(password, 10);
	setEnvValue(paths.secrets, OWNER_HASH_KEY, hash);
	verified.add(`${hash}\0${password}`);
	return hash;
}

/** The env vars that make n8n create or update the owner when a main starts. */
export function ownerEnv(paths: EnvPaths): Record<string, string> {
	const values = storedValues(paths);
	const owner = ownerCredentials(paths, {}, values);
	return {
		N8N_INSTANCE_OWNER_MANAGED_BY_ENV: 'true',
		N8N_INSTANCE_OWNER_EMAIL: owner.email,
		N8N_INSTANCE_OWNER_FIRST_NAME: owner.firstName,
		N8N_INSTANCE_OWNER_LAST_NAME: owner.lastName,
		N8N_INSTANCE_OWNER_PASSWORD_HASH: passwordHash(paths, owner.password, values),
	};
}

export function describeOwner(credentials: OwnerCredentials): string {
	return `email ${credentials.email}, password ${credentials.password}`;
}
