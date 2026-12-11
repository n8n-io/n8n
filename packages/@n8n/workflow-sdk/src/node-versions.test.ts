import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
	registerNodeVersions,
	resetNodeVersions,
	resolveLatestNodeVersion,
	resolveNodeType,
	setNodeVersionResolver,
	shortenNodeType,
} from './node-versions';
import {
	getSchemaBaseDirs,
	setSchemaBaseDirs,
} from './validation/node-parameter-schema/schema-validator';

describe('node-versions', () => {
	let originalSchemaDirs: string[];
	const tempDirs: string[] = [];

	/** Create a node definitions dir with the given entries (files or dirs) per node. */
	function createDefinitionsDir(nodes: Record<string, string[]>): string {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-versions-test-'));
		tempDirs.push(dir);
		for (const [nodePath, entries] of Object.entries(nodes)) {
			const nodeDir = path.join(dir, 'nodes', nodePath);
			fs.mkdirSync(nodeDir, { recursive: true });
			for (const entry of entries) {
				if (entry.endsWith('/')) fs.mkdirSync(path.join(nodeDir, entry));
				else fs.writeFileSync(path.join(nodeDir, entry), '');
			}
		}
		return dir;
	}

	/** Write the `index.ts` of a node as the definition generator writes its header. */
	function writeNodeIndex(dir: string, nodePath: string, headerLine: string): void {
		fs.writeFileSync(
			path.join(dir, 'nodes', nodePath, 'index.ts'),
			[
				'/**',
				' * Test Node Types',
				' *',
				' * Re-exports all version-specific types and provides combined union type.',
				headerLine,
				' */',
				'',
			].join('\n'),
		);
	}

	beforeEach(() => {
		originalSchemaDirs = getSchemaBaseDirs();
		setSchemaBaseDirs([]);
		resetNodeVersions();
	});

	afterEach(() => {
		setSchemaBaseDirs(originalSchemaDirs);
		resetNodeVersions();
		for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
	});

	describe('resolveNodeType', () => {
		it('expands a bare name to a base node', () => {
			expect(resolveNodeType('httpRequest')).toBe('n8n-nodes-base.httpRequest');
			expect(resolveNodeType('manualTrigger')).toBe('n8n-nodes-base.manualTrigger');
		});

		it('expands the langchain alias', () => {
			expect(resolveNodeType('langchain.agent')).toBe('@n8n/n8n-nodes-langchain.agent');
			expect(resolveNodeType('langchain.lmChatOpenAi')).toBe(
				'@n8n/n8n-nodes-langchain.lmChatOpenAi',
			);
		});

		it('keeps a full id', () => {
			expect(resolveNodeType('n8n-nodes-base.httpRequest')).toBe('n8n-nodes-base.httpRequest');
			expect(resolveNodeType('@n8n/n8n-nodes-langchain.agent')).toBe(
				'@n8n/n8n-nodes-langchain.agent',
			);
			expect(resolveNodeType('n8n-nodes-community.custom')).toBe('n8n-nodes-community.custom');
		});

		it('returns an empty or non-string type as it is', () => {
			expect(resolveNodeType('')).toBe('');
			expect(resolveNodeType(undefined as unknown as string)).toBeUndefined();
			expect(resolveNodeType(42 as unknown as string)).toBe(42);
		});
	});

	describe('shortenNodeType', () => {
		it('shortens base and langchain nodes', () => {
			expect(shortenNodeType('n8n-nodes-base.httpRequest')).toBe('httpRequest');
			expect(shortenNodeType('@n8n/n8n-nodes-langchain.agent')).toBe('langchain.agent');
		});

		it('keeps a type that has no shorthand', () => {
			expect(shortenNodeType('n8n-nodes-community.custom')).toBe('n8n-nodes-community.custom');
			// A dot in the name would read as a package separator.
			expect(shortenNodeType('n8n-nodes-base.a.b')).toBe('n8n-nodes-base.a.b');
			expect(shortenNodeType('n8n-nodes-base.')).toBe('n8n-nodes-base.');
		});

		it.each([
			'n8n-nodes-base.httpRequest',
			'n8n-nodes-base.if',
			'n8n-nodes-base.gmailTool',
			'n8n-nodes-base.a.b',
			'n8n-nodes-base.',
			'@n8n/n8n-nodes-langchain.agent',
			'@n8n/n8n-nodes-langchain.lmChatOpenAi',
			'@n8n/n8n-nodes-langchain.a.b',
			'n8n-nodes-community.custom',
			'@scope/n8n-nodes-thing.node',
		])('is the inverse of resolveNodeType for %s', (type) => {
			expect(resolveNodeType(shortenNodeType(type))).toBe(type);
		});
	});

	describe('resolveLatestNodeVersion', () => {
		it('returns undefined for an unknown type', () => {
			expect(resolveLatestNodeVersion('n8n-nodes-base.unknown')).toBeUndefined();
		});

		it('uses the registered versions, by full id or by shorthand', () => {
			registerNodeVersions({
				'n8n-nodes-base.httpRequest': 4.3,
				'@n8n/n8n-nodes-langchain.agent': 3.1,
			});

			expect(resolveLatestNodeVersion('n8n-nodes-base.httpRequest')).toBe(4.3);
			expect(resolveLatestNodeVersion('httpRequest')).toBe(4.3);
			expect(resolveLatestNodeVersion('langchain.agent')).toBe(3.1);
		});

		it('adds later registrations to earlier ones', () => {
			registerNodeVersions({ 'n8n-nodes-base.set': 3.3, 'n8n-nodes-base.if': 2.2 });
			registerNodeVersions({ 'n8n-nodes-base.set': 3.4 });

			expect(resolveLatestNodeVersion('set')).toBe(3.4);
			expect(resolveLatestNodeVersion('if')).toBe(2.2);
		});

		it('ignores registered values that are not finite numbers', () => {
			registerNodeVersions({
				'n8n-nodes-base.a': Number.NaN,
				'n8n-nodes-base.b': '2' as unknown as number,
			});

			expect(resolveLatestNodeVersion('a')).toBeUndefined();
			expect(resolveLatestNodeVersion('b')).toBeUndefined();
		});

		it('asks the host resolver first, with the full id', () => {
			const resolver = vi.fn((type: string) =>
				type === 'n8n-nodes-base.httpRequest' ? 9 : undefined,
			);
			setNodeVersionResolver(resolver);
			registerNodeVersions({ 'n8n-nodes-base.httpRequest': 4.3, 'n8n-nodes-base.set': 3.4 });

			expect(resolveLatestNodeVersion('httpRequest')).toBe(9);
			expect(resolver).toHaveBeenCalledWith('n8n-nodes-base.httpRequest');
			// The resolver does not know this type, so the registered version applies.
			expect(resolveLatestNodeVersion('set')).toBe(3.4);
		});

		it('stops using the host resolver when it is removed', () => {
			setNodeVersionResolver(() => 9);
			setNodeVersionResolver(undefined);

			expect(resolveLatestNodeVersion('httpRequest')).toBeUndefined();
		});

		it('forgets everything on resetNodeVersions', () => {
			setNodeVersionResolver(() => 9);
			registerNodeVersions({ 'n8n-nodes-base.set': 3.4 });
			resetNodeVersions();

			expect(resolveLatestNodeVersion('set')).toBeUndefined();
		});

		it('uses the default version that the index file of a node names', () => {
			const dir = createDefinitionsDir({
				// A later version that is opt-in: the default is not the highest.
				'n8n-nodes-langchain/agent': ['v3.ts', 'v31.ts', 'v4.ts'],
				'n8n-nodes-base/set': ['v2.ts', 'v3/', 'v34/'],
			});
			writeNodeIndex(dir, 'n8n-nodes-langchain/agent', ' * Default version: 3.1');
			writeNodeIndex(dir, 'n8n-nodes-base/set', ' * Default version: 3');
			setSchemaBaseDirs([dir]);

			expect(resolveLatestNodeVersion('langchain.agent')).toBe(3.1);
			expect(resolveLatestNodeVersion('set')).toBe(3);
		});

		it('uses the highest version when the index file has no valid default version', () => {
			const dir = createDefinitionsDir({
				'n8n-nodes-base/set': ['v2.ts', 'v33/', 'v34/'],
				'n8n-nodes-base/if': ['v2.ts', 'v23.ts'],
			});
			writeNodeIndex(dir, 'n8n-nodes-base/set', ' * Default version: latest');
			writeNodeIndex(dir, 'n8n-nodes-base/if', ' * Default operation: 2');
			setSchemaBaseDirs([dir]);

			expect(resolveLatestNodeVersion('set')).toBe(3.4);
			expect(resolveLatestNodeVersion('if')).toBe(2.3);
		});

		it('gives a tool variant the default version of its base node', () => {
			const dir = createDefinitionsDir({ 'n8n-nodes-base/airtop': ['v1.ts', 'v11.ts'] });
			writeNodeIndex(dir, 'n8n-nodes-base/airtop', ' * Default version: 1');
			setSchemaBaseDirs([dir]);

			expect(resolveLatestNodeVersion('airtopTool')).toBe(1);
		});

		it('prefers registered versions over the default version of the index file', () => {
			const dir = createDefinitionsDir({ 'n8n-nodes-base/set': ['v33.ts', 'v34.ts'] });
			writeNodeIndex(dir, 'n8n-nodes-base/set', ' * Default version: 3.3');
			setSchemaBaseDirs([dir]);
			registerNodeVersions({ 'n8n-nodes-base.set': 3.4 });

			expect(resolveLatestNodeVersion('set')).toBe(3.4);
		});

		it('scans the node definition dirs for the highest version when no index file names a default', () => {
			const dir = createDefinitionsDir({
				// Flat layout: one file for each version.
				'n8n-nodes-base/httpRequest': ['index.ts', 'v1.ts', 'v3.ts', 'v42.ts', 'v43.ts', 'v4.ts'],
				// Split layout: one dir for each version.
				'n8n-nodes-base/set': ['index.ts', 'v2.ts', 'v3/', 'v34/', 'v33/'],
				'n8n-nodes-langchain/agent': ['v1.ts', 'v19.ts', 'v2.ts', 'v31.ts', 'v3.ts'],
			});
			setSchemaBaseDirs([dir]);

			expect(resolveLatestNodeVersion('httpRequest')).toBe(4.3);
			expect(resolveLatestNodeVersion('n8n-nodes-base.set')).toBe(3.4);
			expect(resolveLatestNodeVersion('langchain.agent')).toBe(3.1);
			expect(resolveLatestNodeVersion('n8n-nodes-base.missing')).toBeUndefined();
		});

		it('searches every definition dir', () => {
			const first = createDefinitionsDir({ 'n8n-nodes-base/set': ['v34.ts'] });
			const second = createDefinitionsDir({ 'n8n-nodes-langchain/agent': ['v3.ts'] });
			setSchemaBaseDirs([first, second]);

			expect(resolveLatestNodeVersion('set')).toBe(3.4);
			expect(resolveLatestNodeVersion('langchain.agent')).toBe(3);
		});

		it('scans again when the definition dirs change', () => {
			setSchemaBaseDirs([createDefinitionsDir({ 'n8n-nodes-base/set': ['v33.ts'] })]);
			expect(resolveLatestNodeVersion('set')).toBe(3.3);

			setSchemaBaseDirs([createDefinitionsDir({ 'n8n-nodes-base/set': ['v34.ts'] })]);
			expect(resolveLatestNodeVersion('set')).toBe(3.4);
		});

		it('prefers registered versions over the definition dirs', () => {
			setSchemaBaseDirs([createDefinitionsDir({ 'n8n-nodes-base/set': ['v34.ts'] })]);
			registerNodeVersions({ 'n8n-nodes-base.set': 3.2 });

			expect(resolveLatestNodeVersion('set')).toBe(3.2);
		});

		it('gives a tool variant the version of its base node', () => {
			setSchemaBaseDirs([
				createDefinitionsDir({
					'n8n-nodes-base/gmail': ['v2.ts', 'v21.ts'],
					'n8n-nodes-base/slack': ['v24.ts'],
				}),
			]);

			expect(resolveLatestNodeVersion('gmailTool')).toBe(2.1);
			expect(resolveLatestNodeVersion('n8n-nodes-base.slackHitlTool')).toBe(2.4);
		});

		it('prefers the definitions of a tool node over its base node', () => {
			setSchemaBaseDirs([
				createDefinitionsDir({
					'n8n-nodes-langchain/agent': ['v31.ts'],
					'n8n-nodes-langchain/agentTool': ['v22.ts'],
				}),
			]);

			expect(resolveLatestNodeVersion('langchain.agentTool')).toBe(2.2);
		});

		it('gives a tool variant the registered version of its base node', () => {
			registerNodeVersions({ 'n8n-nodes-base.gmail': 2.1 });

			expect(resolveLatestNodeVersion('gmailTool')).toBe(2.1);

			registerNodeVersions({ 'n8n-nodes-base.gmailTool': 2 });
			expect(resolveLatestNodeVersion('gmailTool')).toBe(2);
		});

		it('does not leave the definition dirs for a type with path separators', () => {
			const dir = createDefinitionsDir({ 'n8n-nodes-base/set': ['v34.ts'] });
			fs.mkdirSync(path.join(dir, 'secret'));
			fs.writeFileSync(path.join(dir, 'secret', 'v9.ts'), '');
			setSchemaBaseDirs([dir]);

			expect(resolveLatestNodeVersion('n8n-nodes-base.../../secret')).toBeUndefined();
			expect(resolveLatestNodeVersion('n8n-nodes-base...')).toBeUndefined();
		});
	});
});
