import type { INodeTypeDescription } from 'n8n-workflow';

import { createNodeVersionResolver, indexDefaultNodeVersions } from '../node-version-resolver';

const description = (name: string, version: unknown, defaultVersion?: number) =>
	({ name, version, defaultVersion }) as INodeTypeDescription;

describe('indexDefaultNodeVersions', () => {
	test('uses the highest version of a description that has no default version', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-base.httpRequest', [4.2, 4, 4.3, 4.1]),
			description('n8n-nodes-base.noOp', 1),
		]);

		expect(Object.fromEntries(defaults)).toEqual({
			'n8n-nodes-base.httpRequest': 4.3,
			'n8n-nodes-base.noOp': 1,
		});
	});

	test('uses the highest version of all descriptions of a versioned node', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-base.set', [3, 3.4]),
			description('n8n-nodes-base.set', [1, 2]),
		]);

		expect(defaults.get('n8n-nodes-base.set')).toBe(3.4);
	});

	test('uses the default version when a newer version is opt-in', () => {
		const defaults = indexDefaultNodeVersions([
			description('@n8n/n8n-nodes-langchain.agent', [3, 3.1, 4], 3.1),
		]);

		expect(defaults.get('@n8n/n8n-nodes-langchain.agent')).toBe(3.1);
	});

	test('uses the default version from the description that serves it', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-base.messageAnAgent', 1, 3.1),
			description('n8n-nodes-base.messageAnAgent', 4, 3.1),
			description('n8n-nodes-base.messageAnAgent', [2, 3, 3.1], 3.1),
		]);

		expect(defaults.get('n8n-nodes-base.messageAnAgent')).toBe(3.1);
	});

	test('uses the highest version when no description serves the default version', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-base.stale', [1, 2], 5),
			description('n8n-nodes-base.stale', [3, 3.2], 5),
		]);

		expect(defaults.get('n8n-nodes-base.stale')).toBe(3.2);
	});

	test('skips a description that has no valid version', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-base.empty', []),
			description('n8n-nodes-base.missing', undefined),
			description('n8n-nodes-base.text', '2'),
			description('n8n-nodes-base.nan', Number.NaN),
		]);

		expect(defaults.size).toBe(0);
	});

	test('reads the valid descriptions of a node that also has a description without a version', () => {
		const defaults = indexDefaultNodeVersions([
			description('n8n-nodes-community.thing', undefined),
			description('n8n-nodes-community.thing', [1, 2]),
		]);

		expect(defaults.get('n8n-nodes-community.thing')).toBe(2);
	});
});

describe('createNodeVersionResolver', () => {
	const resolve = createNodeVersionResolver(
		new Map([
			['n8n-nodes-base.gmail', 2.1],
			['n8n-nodes-base.slack', 2.4],
			['n8n-nodes-base.slackTool', 2.3],
			['@n8n/n8n-nodes-langchain.toolCode', 1.3],
			['n8n-nodes-community.thing', 7],
		]),
	);

	test('returns the default version of a known node type', () => {
		expect(resolve('n8n-nodes-base.gmail')).toBe(2.1);
		expect(resolve('n8n-nodes-community.thing')).toBe(7);
		// A node whose own name ends in `Tool` or starts with `tool`.
		expect(resolve('@n8n/n8n-nodes-langchain.toolCode')).toBe(1.3);
	});

	test('returns undefined for an unknown node type, so the SDK uses its next source', () => {
		expect(resolve('n8n-nodes-base.unknown')).toBeUndefined();
		expect(resolve('n8n-nodes-base.unknownTool')).toBeUndefined();
		expect(resolve('')).toBeUndefined();
	});

	test('gives a tool variant the version of its base node when it has no entry', () => {
		expect(resolve('n8n-nodes-base.gmailTool')).toBe(2.1);
		expect(resolve('n8n-nodes-base.gmailHitlTool')).toBe(2.1);
	});

	test('prefers the entry of a tool variant to the entry of its base node', () => {
		expect(resolve('n8n-nodes-base.slackTool')).toBe(2.3);
	});
});
