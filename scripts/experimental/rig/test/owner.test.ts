import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareSync } from 'bcryptjs';
import { afterEach, describe, expect, it } from 'vitest';

import { parseTopology, saveTopology, type TopologyInput } from '../src/config/env-yaml';
import { envsDir } from '../src/config/paths';
import { PRESETS } from '../src/config/presets';
import { setEnvValue } from '../src/env/secret-store';
import { envPaths, RigEnv } from '../src/environment';
import { RigError } from '../src/errors';
import {
	DEFAULT_OWNER,
	OWNER_HASH_KEY,
	ownerCredentials,
	passwordMinLength,
	saveOwner,
} from '../src/runtime/owner';

const BIN = join(__dirname, '..', 'bin', 'rig.mjs');

function rig(args: string[], input: string) {
	return spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', input });
}

afterEach(() => {
	rmSync(envsDir(), { recursive: true, force: true });
});

function makeEnv(name: string, input: Omit<TopologyInput, 'name'> = {}): RigEnv {
	const paths = envPaths(name);
	mkdirSync(paths.layersDir, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot: 9, ...input }));
	writeFileSync(paths.secrets, '');
	return new RigEnv(name, paths);
}

function envOf(env: RigEnv, name: string): Record<string, string> {
	const component = env.component(name);
	if (!component) throw new Error(`no ${name}`);
	return env.resolve(component).env;
}

describe('owner setting', () => {
	it('should be off unless env.yaml turns it on', () => {
		expect(parseTopology({ name: 'a' }).owner).toBe(false);
		expect(parseTopology({ name: 'a', owner: true }).owner).toBe(true);
		expect(() => parseTopology({ name: 'a', owner: 'yes' })).toThrow(RigError);
	});

	it('should be on in every preset', () => {
		for (const preset of Object.values(PRESETS)) {
			expect(parseTopology({ name: 'a', ...preset.topology }).owner).toBe(true);
		}
	});
});

describe('owner credentials', () => {
	it('should use the defaults, then secrets.env, then the overrides', () => {
		const { paths } = makeEnv('creds');
		expect(ownerCredentials(paths)).toEqual({
			email: 'test@n8n.io',
			firstName: 'Test',
			lastName: 'User',
			password: 'Test1234',
		});

		writeFileSync(paths.secrets, 'RIG_OWNER_PASSWORD=saved\n');
		expect(ownerCredentials(paths)).toEqual({ ...DEFAULT_OWNER, password: 'saved' });
		expect(ownerCredentials(paths, { email: 'me@n8n.io' })).toEqual({
			...DEFAULT_OWNER,
			email: 'me@n8n.io',
			password: 'saved',
		});
	});

	it('should save the credentials encrypted in secrets.env, and only the changed ones', () => {
		const { paths } = makeEnv('saved');
		saveOwner(paths, { ...DEFAULT_OWNER, password: 'Other123' });
		const text = readFileSync(paths.secrets, 'utf8');

		expect(ownerCredentials(paths).password).toBe('Other123');
		expect(text).toContain('RIG_OWNER_PASSWORD=enc:v1:');
		expect(text).not.toContain('Other123');

		saveOwner(paths, { ...DEFAULT_OWNER, password: 'Other123' });
		expect(readFileSync(paths.secrets, 'utf8')).toBe(text);
	});
	it('should refuse empty values and save nothing', () => {
		const { paths } = makeEnv('empty');

		expect(() => saveOwner(paths, { ...DEFAULT_OWNER, email: '', lastName: ' ' })).toThrow(
			'The owner needs a value for email, last name. Nothing changed.',
		);
		expect(readFileSync(paths.secrets, 'utf8')).toBe('');
	});

	it('should refuse a password n8n would reject and save nothing', () => {
		const { paths } = makeEnv('weak');

		expect(() => saveOwner(paths, { ...DEFAULT_OWNER, password: 'test' })).toThrow(
			'The owner password must be 8 to 64 characters long, at least 1 number, at least 1 uppercase letter. Nothing changed.',
		);
		expect(readFileSync(paths.secrets, 'utf8')).toBe('');
	});
});

describe('owner password rules', () => {
	it('should apply the minimum length of N8N_PASSWORD_MIN_LENGTH within 8 to 64', () => {
		expect(passwordMinLength(undefined)).toBe(8);
		expect(passwordMinLength('x')).toBe(8);
		expect(passwordMinLength('4')).toBe(8);
		expect(passwordMinLength('12')).toBe(12);
		expect(passwordMinLength('100')).toBe(64);
	});

	it('should refuse a password shorter than the configured minimum', () => {
		const { paths } = makeEnv('long');

		expect(() => saveOwner(paths, DEFAULT_OWNER, 12)).toThrow(
			'The owner password must be 12 to 64 characters long. Nothing changed.',
		);
		expect(readFileSync(paths.secrets, 'utf8')).toBe('');
	});
});

describe('owner env', () => {
	it('should give the owner env vars to the mains only', () => {
		const env = makeEnv('mm', {
			db: 'postgres',
			queue: true,
			mains: 2,
			workers: 1,
			webhooks: 1,
			owner: true,
		});

		for (const main of ['main-1', 'main-2']) {
			const vars = envOf(env, main);
			expect(vars).toMatchObject({
				N8N_INSTANCE_OWNER_MANAGED_BY_ENV: 'true',
				N8N_INSTANCE_OWNER_EMAIL: 'test@n8n.io',
				N8N_INSTANCE_OWNER_FIRST_NAME: 'Test',
				N8N_INSTANCE_OWNER_LAST_NAME: 'User',
			});
			expect(compareSync('Test1234', vars.N8N_INSTANCE_OWNER_PASSWORD_HASH)).toBe(true);
			expect(Object.keys(vars).filter((key) => key.startsWith('RIG_OWNER_'))).toEqual([]);
		}
		for (const name of ['worker-1', 'webhook-1', 'launcher@worker-1']) {
			expect(Object.keys(envOf(env, name)).some((key) => key.includes('OWNER'))).toBe(false);
		}
	});

	it('should give no owner env vars when the setting is off', () => {
		const env = makeEnv('off');

		expect(Object.keys(envOf(env, 'main-1')).some((key) => key.includes('OWNER'))).toBe(false);
		expect(readFileSync(env.paths.secrets, 'utf8')).toBe('');
	});

	it('should keep the saved hash across resolves', () => {
		const env = makeEnv('stable', { owner: true });
		const first = envOf(env, 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH;

		expect(envOf(env.reload(), 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH).toBe(first);
		expect(readFileSync(env.paths.secrets, 'utf8')).toContain(`${OWNER_HASH_KEY}=enc:v1:`);
	});

	it('should save the hash when secrets.env is missing', () => {
		const env = makeEnv('missing', { owner: true });
		rmSync(env.paths.secrets);
		const first = envOf(env, 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH;

		expect(readFileSync(env.paths.secrets, 'utf8')).toContain(`${OWNER_HASH_KEY}=enc:v1:`);
		expect(envOf(env.reload(), 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH).toBe(first);
	});

	it('should hash again after the password changes', () => {
		const env = makeEnv('changed', { owner: true });
		const first = envOf(env, 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH;

		setEnvValue(env.paths.secrets, 'RIG_OWNER_PASSWORD', 'new');
		const second = envOf(env.reload(), 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH;

		expect(second).not.toBe(first);
		expect(compareSync('new', second)).toBe(true);
		expect(envOf(env.reload(), 'main-1').N8N_INSTANCE_OWNER_PASSWORD_HASH).toBe(second);
	});
});

describe('rig setup-owner', () => {
	it('should read the password from stdin', () => {
		const { paths } = makeEnv('piped');
		const result = rig(
			['setup-owner', '--env', 'piped', '--email', 'me@n8n.io', '--password', '--no-restart'],
			'Piped123\n',
		);

		expect(result.status).toBe(0);
		expect(ownerCredentials(paths)).toEqual({
			...DEFAULT_OWNER,
			email: 'me@n8n.io',
			password: 'Piped123',
		});
		expect(readFileSync(paths.secrets, 'utf8')).not.toContain('Piped123');
	}, 30_000);

	it('should refuse a password shorter than N8N_PASSWORD_MIN_LENGTH of the env layers', () => {
		const { paths } = makeEnv('min', { owner: true });
		writeFileSync(paths.layerFile('shared'), 'N8N_PASSWORD_MIN_LENGTH=12\n');
		const result = rig(['setup-owner', '--env', 'min', '--password', '--no-restart'], 'Piped123\n');

		expect(result.status).toBe(1);
		expect(result.stderr).toContain('12 to 64 characters long');
		expect(readFileSync(paths.secrets, 'utf8')).toBe('');
	}, 30_000);

	it('should refuse the password on the command line', () => {
		const { paths } = makeEnv('inline');

		for (const flag of [['--password', 'pw'], ['--password=pw']]) {
			const result = rig(['setup-owner', '--env', 'inline', ...flag, '--no-restart'], '');
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('rig does not take the owner password on the command line');
		}
		expect(readFileSync(paths.secrets, 'utf8')).toBe('');
	}, 30_000);
});
