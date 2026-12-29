import { NodesConfig } from '@n8n/config';
import type { Logger } from '@n8n/backend-common';
import type {
	INode,
	INodeType,
	INodeTypeBaseDescription,
	INodeTypeDescription,
	IVersionedNodeType,
	LoadedClass,
} from 'n8n-workflow';
import { NodeVersionNotFoundError, VersionedNodeType } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';
import type { SoftExcludeEntry } from '@/node-soft-exclude/node-soft-exclude.types';
import { NodeTypes } from '@/node-types';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

const reason = { message: 'Risky node' };

const description = (name: string, displayName: string, version: number | number[]) =>
	({ name, displayName, version, properties: [] }) as unknown as INodeTypeDescription;

describe('NodeTypes with soft exclude', () => {
	let nodeTypes: NodeTypes;
	let softExclude: NodeSoftExcludeService;
	let v1: INodeType;
	let v2: INodeType;
	let plain: INodeType;

	const setUp = async (entries: SoftExcludeEntry[], nodesConfig = new NodesConfig()) => {
		softExclude = new NodeSoftExcludeService(mock<Logger>(), nodesConfig);
		softExclude.registerSource({ id: 'test', load: async () => entries });
		await softExclude.load();

		v1 = { description: description('n8n-nodes-base.risky', 'Risky', 1) };
		v2 = { description: description('n8n-nodes-base.risky', 'Risky', 2) };
		// One class and one description object for both versions.
		plain = { description: description('n8n-nodes-base.plain', 'Plain', [1, 2]) };
		const nodes: Record<string, LoadedClass<INodeType | IVersionedNodeType>> = {
			'n8n-nodes-base.risky': {
				sourcePath: '',
				type: new VersionedNodeType(
					{ 1: v1, 2: v2 },
					mock<INodeTypeBaseDescription>({
						name: 'n8n-nodes-base.risky',
						displayName: 'Risky',
						defaultVersion: 2,
					}),
				),
			},
			// A real node whose name ends in `Tool`, not a generated variant of `risky`.
			'n8n-nodes-base.riskyTool': {
				sourcePath: '',
				type: { description: description('n8n-nodes-base.riskyTool', 'Risky Tool', [1, 2]) },
			},
			'n8n-nodes-base.plain': { sourcePath: '', type: plain },
		};

		const loadNodesAndCredentials = mock<LoadNodesAndCredentials>({
			excludeNodes: [],
			loadedNodes: {},
		});
		loadNodesAndCredentials.getNode.mockImplementation((name) => nodes[name]);
		loadNodesAndCredentials.recognizesNode.mockImplementation(
			(name) => name === 'n8n-nodes-base.riskyTool',
		);
		nodeTypes = new NodeTypes(mock<Logger>(), loadNodesAndCredentials, softExclude);
	};

	it('throws for an excluded version, as for a version that does not exist', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'excluded', reason }]);

		expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 1)).toThrow(
			NodeVersionNotFoundError,
		);
		expect(nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 2)).toBe(v2);
	});

	it('leaves an excluded version out of the supported versions', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'excluded', reason }]);

		expect(nodeTypes.getSupportedVersions('n8n-nodes-base.risky')).toEqual([2]);
	});

	it('marks a blocked version as deprecated and hidden', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'blocked', reason }]);

		const blocked = nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 1);
		const open = nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 2);

		expect(blocked.description).toEqual(
			expect.objectContaining({ deprecated: true, hidden: true }),
		);
		expect(open.description.deprecated).toBeUndefined();
	});

	it('marks a blocked node in the descriptions that the editor reads', async () => {
		await setUp([{ nodeType: 'n8n-nodes-base.risky', mode: 'blocked', reason }]);

		const { description } = nodeTypes.getWithSourcePath('n8n-nodes-base.risky', 2);

		expect(description).toEqual(expect.objectContaining({ deprecated: true, hidden: true }));
	});

	describe('N8N_DEPRECATED_NODE_VERSIONS', () => {
		const withList = (...entries: string[]) => {
			const nodesConfig = new NodesConfig();
			nodesConfig.deprecatedNodeVersions = entries;
			return nodesConfig;
		};

		it('marks only the listed version when two versions share one description object', async () => {
			await setUp([], withList('n8n-nodes-base.plain@1'));

			const listed = nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 1);
			const open = nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 2);

			expect(listed.description.deprecated).toBe(true);
			expect(listed.description.hidden).toBeUndefined();
			expect(open.description.deprecated).toBeUndefined();
			expect(plain.description.deprecated).toBeUndefined();
		});

		it('marks a listed version in the descriptions that the editor reads', async () => {
			await setUp([], withList('n8n-nodes-base.plain@1'));

			const { description: listed } = nodeTypes.getWithSourcePath('n8n-nodes-base.plain', 1);

			expect(listed.deprecated).toBe(true);
			expect(listed.hidden).toBeUndefined();
		});

		it('lists only the versions with the same mark in a description that the editor reads', async () => {
			await setUp([], withList('n8n-nodes-base.plain@1'));

			// The editor stores a description under every version it lists.
			expect(nodeTypes.getWithSourcePath('n8n-nodes-base.plain', 1).description.version).toEqual([
				1,
			]);
			expect(nodeTypes.getWithSourcePath('n8n-nodes-base.plain', 2).description.version).toEqual([
				2,
			]);
		});

		it('marks the generated variant of a listed base version', async () => {
			await setUp([], withList('n8n-nodes-base.risky@1'));

			const listed = nodeTypes.getByNameAndVersion('n8n-nodes-base.riskyHitlTool', 1);
			const open = nodeTypes.getByNameAndVersion('n8n-nodes-base.riskyHitlTool', 2);

			expect(listed.description.deprecated).toBe(true);
			expect(open.description.deprecated).toBeUndefined();
		});

		it('matches a real node that ends in `Tool` by its own name only', async () => {
			await setUp([], withList('n8n-nodes-base.risky@1', 'n8n-nodes-base.riskyTool@2'));

			const open = nodeTypes.getByNameAndVersion('n8n-nodes-base.riskyTool', 1);
			const listed = nodeTypes.getByNameAndVersion('n8n-nodes-base.riskyTool', 2);

			expect(open.description.deprecated).toBeUndefined();
			expect(listed.description.deprecated).toBe(true);
			expect(listed.description.hidden).toBeUndefined();
		});

		it('keeps a version hidden when soft exclude blocks it and the list names it', async () => {
			await setUp(
				[{ nodeType: 'n8n-nodes-base.risky', version: 1, mode: 'blocked', reason }],
				withList('n8n-nodes-base.risky@1'),
			);

			expect(nodeTypes.getByNameAndVersion('n8n-nodes-base.risky', 1).description).toEqual(
				expect.objectContaining({ deprecated: true, hidden: true }),
			);
		});

		it('treats a version that the node does not declare as deprecated when the node declares a listed version', async () => {
			await setUp([], withList('n8n-nodes-base.plain@1'));
			expect(
				nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 0.5).description.deprecated,
			).toBe(true);

			await setUp([], withList());
			expect(
				nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 0.5).description.deprecated,
			).toBeUndefined();

			// The node does not declare the listed version.
			await setUp([], withList('n8n-nodes-base.plain@9'));
			expect(
				nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 0.5).description.deprecated,
			).toBeUndefined();
			expect(
				nodeTypes.getByNameAndVersion('n8n-nodes-base.plain', 9).description.deprecated,
			).toBeUndefined();
		});

		it('refuses a new or changed node on a listed version, and accepts a move to another version', async () => {
			const nodesConfig = withList('n8n-nodes-base.plain@1');
			await setUp([], nodesConfig);
			const validator = new DeprecatedNodesValidationService(
				mock<Logger>(),
				nodesConfig,
				nodeTypes,
			);
			const stored: INode = {
				id: '1',
				name: 'Stored',
				type: 'n8n-nodes-base.plain',
				typeVersion: 1,
				position: [0, 0],
				parameters: {},
			};
			const { typeVersion: _, ...withoutVersion } = stored;

			expect(() => validator.validateOnUpdate([{ ...stored, disabled: true }], [stored])).toThrow(
				'Version 1 of the Plain node is deprecated. Move "Stored" to a supported version.',
			);
			expect(() =>
				validator.validateOnUpdate([{ ...stored, typeVersion: 2, disabled: true }], [stored]),
			).not.toThrow();
			expect(() => validator.validateOnUpdate([stored], [stored])).not.toThrow();
			// A node class that holds several versions does not run such a node as the default version.
			expect(() =>
				validator.validateOnUpdate(
					[stored, { ...withoutVersion, id: '2', name: 'New' } as INode],
					[stored],
				),
			).toThrow(
				'"New" has no version, and some versions of the Plain node are deprecated. Set "New" to a supported version.',
			);
			expect(() =>
				validator.validateOnUpdate([stored, { ...stored, id: '3', typeVersion: 0 }], [stored]),
			).toThrow('has no version');
			// A node with no listed version is not affected.
			expect(() =>
				validator.validateOnCreate([{ ...withoutVersion, type: 'n8n-nodes-base.risky' } as INode]),
			).not.toThrow();
		});
	});
});
