import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { getNodeTypeDefinition, versionDirToNumber } from '../get';

describe('getNodeTypeDefinition — split-node discriminator handling', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'ai-utils-node-defs-'));
		const setDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'set', 'v34');
		mkdirSync(setDir, { recursive: true });
		writeFileSync(join(setDir, 'mode_manual.ts'), '// manual mode def');
		writeFileSync(join(setDir, 'mode_raw.ts'), '// raw mode def');

		const msgDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'slack', 'v22', 'resource_message');
		mkdirSync(msgDir, { recursive: true });
		writeFileSync(join(msgDir, 'operation_post.ts'), '// slack post def');
		writeFileSync(join(msgDir, 'operation_update.ts'), '// slack update def');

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
			"// Chat v1.3 — operation=send: Send a message into the chat\n// node('chat', name, params)\ntype Params = {\n\toperation: 'send'\n}",
		);
		writeFileSync(
			join(chatDir, 'operation_send_and_wait.ts'),
			"// Chat v1.3 — operation=sendAndWait\n// node('chat', name, params)\ntype Params = {\n\toperation: 'sendAndWait'\n}",
		);

		// Definitions in the format before the compact one
		const legacyChatDir = join(defsDir, 'nodes', 'n8n-nodes-base', 'chatLegacy', 'v13');
		mkdirSync(legacyChatDir, { recursive: true });
		writeFileSync(
			join(legacyChatDir, 'operation_send.ts'),
			'/**\n * Chat Node - Version 1.3\n * Discriminator: operation=send\n */\n',
		);
		writeFileSync(
			join(legacyChatDir, 'operation_send_and_wait.ts'),
			'/**\n * Chat Node - Version 1.3\n * Discriminator: operation=sendAndWait\n */\n',
		);
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it('returns a single definition when the mode discriminator is given', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.set', undefined, [defsDir], {
			mode: 'manual',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// manual mode def');
	});

	it('returns all mode variants instead of an error when the mode is omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.set', undefined, [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toContain('definitions for all 2 modes');
		expect(result.content).toContain('// ── mode: manual ──');
		expect(result.content).toContain('// raw mode def');
	});

	it('still errors for an invalid explicit mode', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.set', undefined, [defsDir], {
			mode: 'nope',
		});

		expect(result.error).toContain("Invalid mode 'nope'");
	});

	it('returns the operation definition of a node without resources', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.jwt', undefined, [defsDir], {
			operation: 'sign',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// jwt sign def');
	});

	it('returns the default operation of a node without resources when the operation is omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.jwtWithDefault', undefined, [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toContain('export type JwtV1SignOutput');
		expect(result.content).toContain(
			'This is the `sign` operation. Other operations: decode, verify. Pass `operation` to get one of them.',
		);
	});

	it('returns the given operation of a node with a default operation without a note', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.jwtWithDefault', undefined, [defsDir], {
			operation: 'decode',
		});

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// jwt decode def');
	});

	it('lists the operations of a node without resources and without a default when the operation is omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.jwt', undefined, [defsDir]);

		expect(result.error).toContain('requires operation discriminator');
		expect(result.error).toContain('decode, sign');
	});

	it('names the parameter values of the operations when the operation is omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.chat', undefined, [defsDir]);

		expect(result.error).toContain('Available operations: send, sendAndWait.');
	});

	it('names the parameter values of the operations of definitions in the earlier format', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.chatLegacy', undefined, [defsDir]);

		expect(result.error).toContain('Available operations: send, sendAndWait.');
	});

	it('errors for an invalid operation of a node without resources', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.jwt', undefined, [defsDir], {
			operation: 'nope',
		});

		expect(result.error).toContain("Invalid operation 'nope'");
	});

	it('returns the only operation of a node without resources when the operation is omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.totp', undefined, [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toBe('// totp def');
	});

	it('includes the resource→operations index when resource/operation are omitted', () => {
		const result = getNodeTypeDefinition('n8n-nodes-base.slack', undefined, [defsDir]);

		expect(result.error).toContain('requires resource and operation discriminators');
		expect(result.error).toContain('message (post, update)');
	});
});

describe('versionDirToNumber', () => {
	it('reads a two-digit suffix as major.minor, not a plain integer', () => {
		// The bug: v22 (2.2) must rank below v3 (3), not above it.
		expect(versionDirToNumber('v3')).toBeGreaterThan(versionDirToNumber('v22'));
		expect(versionDirToNumber('v22')).toBe(2.2);
		expect(versionDirToNumber('v21')).toBe(2.1);
		expect(versionDirToNumber('v3')).toBe(3);
		expect(versionDirToNumber('v1')).toBe(1);
	});

	it('leaves the known two-digit-major limitation documented', () => {
		// v10 is ambiguous under the dot-dropping encoding and reads as 1.0;
		// no node is near a two-digit major, so this is an accepted limitation.
		expect(versionDirToNumber('v10')).toBe(1);
	});
});

describe('getNodeTypeDefinition — latest version resolution', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'ai-utils-node-defs-versions-'));
		// Notion is a split (resource/operation) node shipping versions
		// 1, 2, 2.1, 2.2 and 3, so on disk its version dirs are
		// v1, v2, v21, v22, v3 (the dot is dropped when naming).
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
		const result = getNodeTypeDefinition('n8n-nodes-base.notion', undefined, [defsDir], {
			resource: 'databasePage',
			operation: 'get',
		});

		expect(result.error).toBeUndefined();
		expect(result.version).toBe('v3');
		expect(result.content).toBe('// notion v3 get def');
	});
});

describe('getNodeTypeDefinition — version segment handling', () => {
	let defsDir: string;

	beforeAll(() => {
		defsDir = mkdtempSync(join(tmpdir(), 'ai-utils-node-versions-'));
		const nodesDir = join(defsDir, 'nodes', 'n8n-nodes-base');

		mkdirSync(join(nodesDir, 'set'), { recursive: true });
		writeFileSync(join(nodesDir, 'set', 'v2.ts'), '// set v2 def');
		writeFileSync(join(nodesDir, 'set', 'v34.ts'), '// set v34 def');

		mkdirSync(join(nodesDir, 'webhook'), { recursive: true });
		writeFileSync(join(nodesDir, 'webhook', 'v2.ts'), '// webhook v2 def');

		writeFileSync(join(defsDir, 'index.ts'), '// definitions root index');
	});

	afterAll(() => {
		rmSync(defsDir, { recursive: true, force: true });
	});

	it.each([
		['2', '// set v2 def'],
		['v2', '// set v2 def'],
		['3.4', '// set v34 def'],
		['v3.4', '// set v34 def'],
	])('resolves the definition for version %s', (version, expected) => {
		const result = getNodeTypeDefinition('n8n-nodes-base.set', version, [defsDir]);

		expect(result.error).toBeUndefined();
		expect(result.content).toBe(expected);
	});

	it.each([
		'v./../../webhook/v2',
		'v./../../../../index',
		'v./../../../../../../nodes/n8n-nodes-base/webhook/v2',
		'v.\\..\\..\\webhook\\v2',
		'../webhook/v2',
		'2\0',
		'..',
		'latest',
	])('rejects the version value %j', (version) => {
		const result = getNodeTypeDefinition('n8n-nodes-base.set', version, [defsDir]);

		expect(result.error).toContain('not found for node');
		expect(result.content).toBe('');
	});
});
