import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { parseTopology, saveTopology } from '../src/config/env-yaml';
import { envsDir } from '../src/config/paths';
import { PRESETS } from '../src/config/presets';
import { envPaths, RigEnv } from '../src/environment';
import { RigError } from '../src/errors';
import {
	DEFAULT_OWNER,
	ownerCredentials,
	ownerSetupUrl,
	requestOwnerSetup,
	saveOwner,
	setupEnvOwner,
	storedOwner,
} from '../src/runtime/owner';
import { processComponents } from '../src/topology/components';

let server: Server | undefined;

afterEach(async () => {
	await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
	server = undefined;
	rmSync(envsDir(), { recursive: true, force: true });
});

async function fakeN8n(
	status: number,
	body: unknown,
): Promise<{ url: string; requests: Array<{ path?: string; body: unknown }> }> {
	const requests: Array<{ path?: string; body: unknown }> = [];
	server = createServer((req, res) => {
		let text = '';
		req.on('data', (chunk: Buffer) => (text += chunk.toString()));
		req.on('end', () => {
			requests.push({ path: req.url, body: JSON.parse(text) });
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(JSON.stringify(body));
		});
	});
	await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/rest/owner/setup`, requests };
}

function makeEnv(name: string, input: Record<string, unknown> = {}): RigEnv {
	const paths = envPaths(name);
	mkdirSync(paths.layersDir, { recursive: true });
	saveTopology(paths.envYaml, parseTopology({ name, slot: 9, ...input }));
	writeFileSync(paths.secrets, '');
	return new RigEnv(name, paths);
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
	it('should use the defaults, then secrets.env, then the flags', () => {
		const { paths } = makeEnv('creds');
		expect(ownerCredentials(paths)).toEqual(DEFAULT_OWNER);

		writeFileSync(paths.secrets, 'RIG_OWNER_PASSWORD=Saved123\n');
		expect(ownerCredentials(paths)).toEqual({ ...DEFAULT_OWNER, password: 'Saved123' });
		expect(ownerCredentials(paths, { email: 'me@n8n.io' })).toEqual({
			...DEFAULT_OWNER,
			email: 'me@n8n.io',
			password: 'Saved123',
		});
	});

	it('should save the credentials encrypted in secrets.env', () => {
		const { paths } = makeEnv('saved');
		expect(storedOwner(paths)).toBeUndefined();

		saveOwner(paths, { ...DEFAULT_OWNER, password: 'Other123' });

		expect(storedOwner(paths)).toEqual({ ...DEFAULT_OWNER, password: 'Other123' });
		const text = readFileSync(paths.secrets, 'utf8');
		expect(text).toContain('RIG_OWNER_PASSWORD=enc:v1:');
		expect(text).not.toContain('Other123');
	});

	it('should not write secrets.env when the credentials did not change', () => {
		const { paths } = makeEnv('same');
		saveOwner(paths, DEFAULT_OWNER);
		const before = readFileSync(paths.secrets, 'utf8');

		saveOwner(paths, DEFAULT_OWNER);

		expect(readFileSync(paths.secrets, 'utf8')).toBe(before);
	});
});

describe('owner setup request', () => {
	it('should send the credentials and report a new owner', async () => {
		const n8n = await fakeN8n(200, { id: '1' });

		expect(await requestOwnerSetup(n8n.url, DEFAULT_OWNER)).toBe('created');
		expect(n8n.requests).toEqual([{ path: '/rest/owner/setup', body: DEFAULT_OWNER }]);
	});

	it('should report an instance that has an owner already', async () => {
		const n8n = await fakeN8n(400, { code: 400, message: 'Instance owner already setup' });

		expect(await requestOwnerSetup(n8n.url, DEFAULT_OWNER)).toBe('exists');
		expect(n8n.requests).toHaveLength(1);
	});

	it('should throw the message of n8n for another error', async () => {
		const n8n = await fakeN8n(400, {
			code: 400,
			message: 'Password must contain at least 1 uppercase letter.',
		});

		await expect(
			requestOwnerSetup(n8n.url, { ...DEFAULT_OWNER, password: 'test' }),
		).rejects.toThrow(
			'n8n refused the owner setup (HTTP 400): Password must contain at least 1 uppercase letter.',
		);
	});

	it('should use the port and the REST path of the resolved env', () => {
		const [main] = processComponents(parseTopology({ name: 'a', slot: 2 }));

		expect(ownerSetupUrl(main, {})).toBe('http://127.0.0.1:7678/rest/owner/setup');
		expect(ownerSetupUrl(main, { N8N_PORT: '9000', N8N_ENDPOINT_REST: '/api/' })).toBe(
			'http://127.0.0.1:9000/api/owner/setup',
		);
	});

	it('should fail with a hint when main-1 does not run', async () => {
		const env = makeEnv('down', { owner: true });

		await expect(setupEnvOwner(env)).rejects.toMatchObject({
			message: 'main-1 is not running or not ready.',
			hint: expect.stringContaining('up'),
		});
	});
});
