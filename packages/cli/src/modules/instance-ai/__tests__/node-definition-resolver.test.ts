import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { listNodeDiscriminators, resolveNodeTypeDefinition } from '../node-definition-resolver';

describe('resolveNodeTypeDefinition', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'node-defs-'));
		const setDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'set', 'v34');
		mkdirSync(setDir, { recursive: true });
		writeFileSync(join(setDir, 'mode_manual.ts'), '// manual mode def');
		writeFileSync(join(setDir, 'mode_raw.ts'), '// raw mode def');
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('returns a single definition when the mode discriminator is given', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.set', [defsDir], { mode: 'manual' });

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// manual mode def');
	});

	it('returns all mode variants instead of an error when the mode is omitted', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.set', [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toContain('definitions for all 2 modes');
		expect(result.content).toContain('// ── mode: manual ──');
		expect(result.content).toContain('// manual mode def');
		expect(result.content).toContain('// ── mode: raw ──');
		expect(result.content).toContain('// raw mode def');
	});

	it('still errors for an invalid explicit mode', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.set', [defsDir], { mode: 'nope' });

		expect(result.error).toContain("Invalid mode 'nope'");
	});
});

describe('resolveNodeTypeDefinition — resource/operation split', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'node-defs-ro-'));
		const msgDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'slack', 'v22', 'resource_message');
		mkdirSync(msgDir, { recursive: true });
		writeFileSync(join(msgDir, 'operation_post.ts'), '// slack post def');
		writeFileSync(join(msgDir, 'operation_update.ts'), '// slack update def');
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('errors with the full resource→operations index when discriminators are omitted', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.slack', [defsDir]);

		expect(result.error).toContain('requires resource and operation discriminators');
		expect(result.error).toContain('message (post, update)');
	});

	it('lists the resources and their operations as the discriminators of the node', () => {
		expect(listNodeDiscriminators('n8n-nodes-base.slack', [defsDir])).toEqual({
			resources: [{ name: 'message', operations: ['post', 'update'] }],
		});
	});

	it('returns the definition when both discriminators are given', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.slack', [defsDir], {
			resource: 'message',
			operation: 'post',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// slack post def');
	});
});

describe('resolveNodeTypeDefinition — operation split without resources', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'node-defs-op-'));
		const jwtDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'jwt', 'v1');
		mkdirSync(jwtDir, { recursive: true });
		writeFileSync(join(jwtDir, 'operation_sign.ts'), '// jwt sign def');
		writeFileSync(join(jwtDir, 'operation_decode.ts'), '// jwt decode def');

		const jwtDefaultDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'jwtWithDefault', 'v1');
		mkdirSync(jwtDefaultDir, { recursive: true });
		writeFileSync(
			join(jwtDefaultDir, 'index.ts'),
			'/**\n * JWT Node - Version 1\n * Re-exports all discriminator combinations.\n * Default operation: sign\n */\n',
		);
		writeFileSync(
			join(jwtDefaultDir, 'operation_sign.ts'),
			'export type JwtV1SignOutput = { token?: string };',
		);
		writeFileSync(join(jwtDefaultDir, 'operation_decode.ts'), '// jwt decode def');
		writeFileSync(join(jwtDefaultDir, 'operation_verify.ts'), '// jwt verify def');

		const totpDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'totp', 'v1');
		mkdirSync(totpDir, { recursive: true });
		writeFileSync(join(totpDir, 'operation_generate_secret.ts'), '// totp def');

		const chatDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'chat', 'v13');
		mkdirSync(chatDir, { recursive: true });
		writeFileSync(
			join(chatDir, 'operation_send.ts'),
			'/**\n * Chat Node - Version 1.3\n * Discriminator: operation=send\n */\n',
		);
		writeFileSync(
			join(chatDir, 'operation_send_and_wait.ts'),
			'/**\n * Chat Node - Version 1.3\n * Discriminator: operation=sendAndWait\n */\n',
		);
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('returns the definition when the operation is given', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.jwt', [defsDir], {
			operation: 'sign',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// jwt sign def');
	});

	it('returns the default operation when the operation is omitted', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.jwtWithDefault', [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toContain('export type JwtV1SignOutput');
		expect(result.content).toContain(
			'This is the `sign` operation. Other operations: decode, verify. Pass `operation` to get one of them.',
		);
	});

	it('returns the given operation of a node with a default operation without a note', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.jwtWithDefault', [defsDir], {
			operation: 'decode',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// jwt decode def');
	});

	it('lists the operations when the operation is omitted and no default is known', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.jwt', [defsDir]);

		expect(result.error).toContain('requires operation discriminator');
		expect(result.error).toContain('decode, sign');
	});

	it('errors for an invalid operation', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.jwt', [defsDir], {
			operation: 'nope',
		});

		expect(result.error).toContain("Invalid operation 'nope'");
	});

	it('returns the only operation when the operation is omitted', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.totp', [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// totp def');
	});

	it('lists the parameter values of the operations, not the file names', () => {
		expect(listNodeDiscriminators('n8n-nodes-base.chat', [defsDir])).toEqual({
			operations: ['send', 'sendAndWait'],
		});
	});

	it('names the parameter values of the operations when the operation is omitted', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.chat', [defsDir]);

		expect(result.error).toContain('Available operations: send, sendAndWait.');
	});

	it('returns the definition for the parameter value of an operation', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.chat', [defsDir], {
			operation: 'sendAndWait',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toContain('operation=sendAndWait');
	});

	it('lists the operations as the discriminators of the node', () => {
		expect(listNodeDiscriminators('n8n-nodes-base.jwt', [defsDir])).toEqual({
			operations: ['decode', 'sign'],
		});
	});
});

describe('resolveNodeTypeDefinition — latest version resolution', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'node-defs-versions-'));
		// Notion ships versions 1, 2, 2.1, 2.2 and 3, so on disk its version
		// dirs are v1, v2, v21, v22, v3 (the dot is dropped when naming).
		const notionDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'notion');
		for (const [version, content] of [
			['v1', '// notion v1 get def'],
			['v2', '// notion v2 get def'],
			['v21', '// notion v2.1 get def'],
			['v22', '// notion v2.2 get def'],
			['v3', '// notion v3 get def'],
		]) {
			const opDir = join(notionDir, version, 'resource_database_page');
			mkdirSync(opDir, { recursive: true });
			writeFileSync(join(opDir, 'operation_get.ts'), content);
		}
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('treats v3 as latest, not v2.2, when no version is requested', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.notion', [defsDir], {
			resource: 'databasePage',
			operation: 'get',
		});

		expect(result.error).toBeUndefined();
		expect(result.version).toBe('v3');
		expect(result.content).toBe('// notion v3 get def');
	});
});

describe('resolveNodeTypeDefinition — version segment handling', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'node-defs-versions-'));
		const nodesDir = join(defsDir, 'nodes', 'n8n-nodes-base');

		mkdirSync(join(nodesDir, 'set'), { recursive: true });
		writeFileSync(join(nodesDir, 'set', 'v2.ts'), '// set v2 def');

		mkdirSync(join(nodesDir, 'webhook'), { recursive: true });
		writeFileSync(join(nodesDir, 'webhook', 'v2.ts'), '// webhook v2 def');

		writeFileSync(join(defsDir, 'index.ts'), '// definitions root index');
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('resolves the definition for a plain version', () => {
		const result = resolveNodeTypeDefinition('n8n-nodes-base.set', [defsDir], { version: '2' });

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// set v2 def');
	});

	it.each(['v./../../webhook/v2', 'v./../../../../index', '../webhook/v2', '..', 'latest'])(
		'rejects the version value %j',
		(version) => {
			const result = resolveNodeTypeDefinition('n8n-nodes-base.set', [defsDir], { version });

			expect(result.error).toContain('not found for node');
			expect(result.content).toBe('');
		},
	);
});
