<<<<<<< HEAD
import { mock } from 'jest-mock-extended';
=======
import { NodesConfig } from '@n8n/config';
import type { Logger } from '@n8n/backend-common';
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
import { RoutingNode, UnrecognizedNodeTypeError } from 'n8n-core';
import type {
	LoadedClass,
	INodeType,
	IVersionedNodeType,
	INodeTypeDescription,
} from 'n8n-workflow';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';
import { NodeTypes } from '@/node-types';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

describe('NodeTypes', () => {
	const loadNodesAndCredentials = mock<LoadNodesAndCredentials>({
		convertNodeToAiTool: LoadNodesAndCredentials.prototype.convertNodeToAiTool,
	});

<<<<<<< HEAD
	const nodeTypes: NodeTypes = new NodeTypes(loadNodesAndCredentials);
=======
	const nodeTypes: NodeTypes = new NodeTypes(
		logger,
		loadNodesAndCredentials,
		new NodeSoftExcludeService(mock(), new NodesConfig()),
	);
>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))

	const nonVersionedNode: LoadedClass<INodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-base.nonVersioned',
				usableAsTool: undefined,
			}),
			supplyData: undefined,
		},
	};
	const v1Node = mock<INodeType>({ supplyData: undefined });
	const v2Node = mock<INodeType>({ supplyData: undefined });
	const versionedNode: LoadedClass<IVersionedNodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-base.versioned',
			}),
			currentVersion: 2,
			nodeVersions: {
				1: v1Node,
				2: v2Node,
			},
			getNodeType(version) {
				if (version === 1) return v1Node;
				return v2Node;
			},
		},
	};
	const toolNode: LoadedClass<INodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-base.toolNode',
				displayName: 'TestNode',
				properties: [],
			}),
			supplyData: jest.fn(),
		},
	};
	const toolSupportingNode: LoadedClass<INodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-base.testNode',
				displayName: 'TestNode',
				usableAsTool: true,
				properties: [],
			}),
			supplyData: undefined,
		},
	};
	const declarativeNode: LoadedClass<INodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-base.declarativeNode',
				displayName: 'Declarative Node',
				usableAsTool: true,
				properties: [],
			}),
			execute: undefined,
			poll: undefined,
			trigger: undefined,
			webhook: undefined,
			methods: undefined,
			supplyData: undefined,
		},
	};
	const communityNode: LoadedClass<INodeType> = {
		sourcePath: '',
		type: {
			description: mock<INodeTypeDescription>({
				name: 'n8n-nodes-community.testNode',
				displayName: 'TestNode',
				usableAsTool: true,
				properties: [],
			}),
			supplyData: undefined,
		},
	};

	loadNodesAndCredentials.getNode.mockImplementation((fullNodeType) => {
		const [packageName, nodeType] = fullNodeType.split('.');
		if (packageName === 'n8n-nodes-base') {
			if (nodeType === 'nonVersioned') return nonVersionedNode;
			if (nodeType === 'versioned') return versionedNode;
			if (nodeType === 'testNode') return toolSupportingNode;
			if (nodeType === 'declarativeNode') return declarativeNode;
			if (nodeType === 'toolNode') return toolNode;
		} else if (fullNodeType === 'n8n-nodes-community.testNode') return communityNode;
		throw new UnrecognizedNodeTypeError(packageName, nodeType);
	});

	beforeEach(() => {
		jest.clearAllMocks();
		loadNodesAndCredentials.loaded.nodes = {};
	});

	describe('getByName', () => {
		it('should return node type when it exists', () => {
			const result = nodeTypes.getByName('n8n-nodes-base.nonVersioned');
			expect(result).toBe(nonVersionedNode.type);
		});
	});

	describe('getByNameAndVersion', () => {
		it('should throw an error if the package does not exist', () => {
			expect(() => nodeTypes.getByNameAndVersion('invalid-package.unknownNode')).toThrow(
				'Unrecognized node type: invalid-package.unknownNode',
			);
		});

		it('should throw an error if the node-type does not exist', () => {
			expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.unknownNode')).toThrow(
				'Unrecognized node type: n8n-nodes-base.unknownNode',
			);
		});

		it('should return a regular node-type without version', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.nonVersioned');
			expect(result).toBe(nonVersionedNode.type);
		});

		it('should return a regular node-type with version', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.versioned');
			expect(result).toBe(v2Node);
		});

		it('should throw when a node-type is requested as tool, but does not support being used as one', () => {
			expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.nonVersionedTool')).toThrow(
				'Node cannot be used as a tool',
			);
		});

		it('should throw when a node-type is requested as tool, but the original node is already a tool', () => {
			expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.toolNodeTool')).toThrow(
				'Node already has a `supplyData` method',
			);
		});

		it('should return the tool node-type when requested as tool', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.testNodeTool');
			expect(result).not.toEqual(toolSupportingNode.type);
			expect(result.description.name).toEqual('n8n-nodes-base.testNodeTool');
			expect(result.description.displayName).toEqual('TestNode Tool');
			expect(result.description.codex?.categories).toContain('AI');
			expect(result.description.inputs).toEqual([]);
			expect(result.description.outputs).toEqual(['ai_tool']);
		});

		it('should return a tool node-type from a community node,  when requested as tool', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-community.testNodeTool');
			expect(result).not.toEqual(toolSupportingNode.type);
			expect(result.description.name).toEqual('n8n-nodes-community.testNodeTool');
			expect(result.description.displayName).toEqual('TestNode Tool');
			expect(result.description.codex?.categories).toContain('AI');
			expect(result.description.inputs).toEqual([]);
			expect(result.description.outputs).toEqual(['ai_tool']);
		});

		it('should return a declarative node-type with an `.execute` method', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.declarativeNode');
			expect(result).toBe(declarativeNode.type);
			expect(result.execute).toBeDefined();

			const runNodeSpy = jest.spyOn(RoutingNode.prototype, 'runNode').mockResolvedValue([]);
			result.execute!.call(mock());
			expect(runNodeSpy).toHaveBeenCalled();
		});

		it('should return a declarative node-type as a tool with an `.execute` method', () => {
			const result = nodeTypes.getByNameAndVersion('n8n-nodes-base.declarativeNodeTool');
			expect(result).not.toEqual(declarativeNode.type);
			expect(result.description.name).toEqual('n8n-nodes-base.declarativeNodeTool');
			expect(result.description.displayName).toEqual('Declarative Node Tool');
			expect(result.description.codex?.categories).toContain('AI');
			expect(result.description.inputs).toEqual([]);
			expect(result.description.outputs).toEqual(['ai_tool']);
			expect(result.execute).toBeDefined();

			const runNodeSpy = jest.spyOn(RoutingNode.prototype, 'runNode').mockResolvedValue([]);
			result.execute!.call(mock());
			expect(runNodeSpy).toHaveBeenCalled();
		});
	});

<<<<<<< HEAD
=======
	describe('tool variants listed in NODES_EXCLUDE', () => {
		beforeEach(() => {
			loadNodesAndCredentials.excludeNodes = ['n8n-nodes-base.testNodeTool'];
		});

		afterEach(() => {
			loadNodesAndCredentials.excludeNodes = [];
		});

		it('should not resolve the excluded tool variant', () => {
			expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.testNodeTool')).toThrow(
				UnrecognizedNodeTypeError,
			);
		});

		it('should still resolve the base node', () => {
			expect(() => nodeTypes.getByNameAndVersion('n8n-nodes-base.testNode')).not.toThrow();
		});

		it('should not list versions for the excluded tool variant', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.testNodeTool')).toBeUndefined();
		});

		it('should not describe the excluded tool variant', () => {
			expect(() =>
				nodeTypes.getNodeTypeDescriptions([{ name: 'n8n-nodes-base.testNodeTool', version: 1 }]),
			).toThrow(UnrecognizedNodeTypeError);
		});

		it('should resolve the excluded tool variant to itself', () => {
			expect(nodeTypes.resolveBaseName('n8n-nodes-base.testNodeTool')).toEqual({
				baseName: 'n8n-nodes-base.testNodeTool',
				isSyntheticTool: false,
			});
		});
	});

	describe('soft-excluded node versions', () => {
		const description = {
			name: 'n8n-nodes-base.sharedDescription',
			displayName: 'Shared Description',
			version: [1, 2],
			usableAsTool: true,
			properties: [],
		} as unknown as INodeTypeDescription;
		const sharedNode: LoadedClass<INodeType> = {
			sourcePath: '',
			type: { description, supplyData: undefined },
		};
		const loader = mock<LoadNodesAndCredentials>({ excludeNodes: [] });
		loader.getNode.mockReturnValue(sharedNode);
		loader.recognizesNode.mockReturnValue(false);

		const softExclude = new NodeSoftExcludeService(mock(), new NodesConfig());
		softExclude.registerSource({
			id: 'test',
			load: async () => [
				{
					nodeType: 'n8n-nodes-base.sharedDescription',
					version: 1,
					mode: 'blocked',
					reason: { message: 'Blocked' },
				},
			],
		});
		const blockingNodeTypes = new NodeTypes(logger, loader, softExclude);

		beforeAll(async () => {
			await softExclude.load();
		});

		beforeEach(() => {
			loader.loaded.nodes = {};
		});

		it('should mark only the blocked version when versions share one description', () => {
			const blocked = blockingNodeTypes.getByNameAndVersion('n8n-nodes-base.sharedDescription', 1);
			const open = blockingNodeTypes.getByNameAndVersion('n8n-nodes-base.sharedDescription', 2);

			expect(blocked.description.deprecated).toBe(true);
			expect(blocked.description.hidden).toBe(true);
			expect(open.description.deprecated).toBeUndefined();
			expect(description.deprecated).toBeUndefined();
		});

		it('should mark the blocked version of a generated tool', () => {
			const tool = blockingNodeTypes.getByNameAndVersion('n8n-nodes-base.sharedDescriptionTool', 1);

			expect(tool.description.deprecated).toBe(true);
			expect(tool.description.name).toBe('n8n-nodes-base.sharedDescriptionTool');
			// The tool parameters, not the base node parameters, which have none.
			expect(Array.from(tool.description.properties, ({ name }) => name)).toEqual([
				'toolDescription',
			]);
		});
	});

	describe('getSupportedVersions', () => {
		it('should return the single version of a plain node type', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.hitlNode')).toEqual([1]);
		});

		it('should return every version of a plain node type with a version array', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.multiVersion')).toEqual([1, 1.1, 2]);
		});

		it('should return the nodeVersions keys of a versioned node type', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.versioned')).toEqual([1, 2]);
		});

		it('should return undefined for an unknown node type', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.unknownNode')).toBeUndefined();
			expect(nodeTypes.getSupportedVersions('invalid-package.unknownNode')).toBeUndefined();
		});

		it('should resolve a Tool-suffixed name against its base node', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.plainToolNodeTool')).toEqual([1]);
		});

		it('should not count versions that cannot be used as a tool for a Tool-suffixed name', () => {
			// The base node exists at version 1 but is not usableAsTool, so no
			// version can satisfy the synthetic tool wrapper …
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.hitlNodeTool')).toEqual([]);
			// … while HitlTool wrappers have no usability requirement.
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.hitlNodeHitlTool')).toEqual([1]);
		});

		it('should keep only tool-capable versions of a versioned node for a Tool-suffixed name', () => {
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.partiallyToolCapableTool')).toEqual([
				2,
			]);
			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.partiallyToolCapable')).toEqual([1, 2]);
		});

		it('should warn and return undefined when the node fails to load for another reason', () => {
			loadNodesAndCredentials.getNode.mockImplementationOnce(() => {
				throw new TypeError('boom');
			});

			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.hitlNode')).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to resolve node type while listing supported versions',
				{ nodeType: 'n8n-nodes-base.hitlNode', error: 'boom' },
			);
		});

		it('should warn and return undefined when name resolution surfaces a non-node value', () => {
			// A hostile name can make `getNode` return a prototype-chain value
			// instead of throwing; the reads after it must still fail closed.
			loadNodesAndCredentials.getNode.mockReturnValueOnce(Object as never);

			expect(nodeTypes.getSupportedVersions('n8n-nodes-base.poisoned')).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to resolve node type while listing supported versions',
				expect.objectContaining({ nodeType: 'n8n-nodes-base.poisoned' }),
			);
		});

		it('should warn and return undefined when the tool-name check itself throws', () => {
			loadNodesAndCredentials.recognizesNode.mockImplementationOnce(() => {
				throw new TypeError('boom');
			});

			expect(nodeTypes.getSupportedVersions('constructor.anythingTool')).toBeUndefined();
			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to resolve node type while listing supported versions',
				{ nodeType: 'constructor.anythingTool', error: 'boom' },
			);
		});
	});

>>>>>>> ae8007d47 (feat(core): Disable or block the Git node with node soft exclude (#47200))
	describe('getWithSourcePath', () => {
		it('should return description and source path for existing node', () => {
			const result = nodeTypes.getWithSourcePath('n8n-nodes-base.nonVersioned', 1);
			expect(result).toHaveProperty('description');
			expect(result).toHaveProperty('sourcePath');
			expect(result.sourcePath).toBe(nonVersionedNode.sourcePath);
		});

		it('should throw error for non-existent node', () => {
			expect(() => nodeTypes.getWithSourcePath('n8n-nodes-base.nonExistent', 1)).toThrow(
				'Unrecognized node type: n8n-nodes-base.nonExistent',
			);
		});
	});

	describe('getKnownTypes', () => {
		it('should return known node types', () => {
			// @ts-expect-error readonly property
			loadNodesAndCredentials.knownNodes = ['n8n-nodes-base.nonVersioned'];
			const result = nodeTypes.getKnownTypes();
			expect(result).toEqual(['n8n-nodes-base.nonVersioned']);
		});
	});

	describe('getNodeTypeDescriptions', () => {
		it('should return descriptions for valid node types', () => {
			const result = nodeTypes.getNodeTypeDescriptions([
				{ name: 'n8n-nodes-base.nonVersioned', version: 1 },
			]);

			expect(result).toHaveLength(1);
			expect(result[0].name).toBe('n8n-nodes-base.nonVersioned');
		});

		it('should throw error for invalid node type', () => {
			expect(() =>
				nodeTypes.getNodeTypeDescriptions([{ name: 'n8n-nodes-base.nonExistent', version: 1 }]),
			).toThrow('Unrecognized node type: n8n-nodes-base.nonExistent');
		});
	});
});
