import type { Logger } from '@n8n/backend-common';
import type { NodesConfig } from '@n8n/config';
import type { INode, INodeType, INodeTypeDescription, IVersionedNodeType } from 'n8n-workflow';
import { fail } from 'node:assert';
import { mock } from 'vitest-mock-extended';

import { DeprecatedNodesError } from '@/errors/response-errors/deprecated-nodes.error';
import type { NodeTypes } from '@/node-types';
import { DeprecatedNodesValidationService } from '@/workflows/deprecated-nodes-validation.service';

describe('DeprecatedNodesValidationService', () => {
	let validator: DeprecatedNodesValidationService;
	let nodesConfig: NodesConfig;
	let nodeTypes: ReturnType<typeof mock<NodeTypes>>;
	let logger: ReturnType<typeof mock<Logger>>;

	const nodeTypeFor = (type: string, deprecated?: boolean): INodeType =>
		Object.assign(mock<INodeType>(), {
			description: {
				name: type,
				displayName: 'Test Node',
				deprecated: deprecated ? true : undefined,
				properties: [
					{ displayName: 'Code', name: 'functionCode', type: 'string', default: '// default' },
				],
			},
		});

	beforeEach(() => {
		nodesConfig = { blockDeprecated: true } as NodesConfig;
		nodeTypes = mock<NodeTypes>();
		logger = mock<Logger>();

		nodeTypes.getByNameAndVersion.mockImplementation((type) => {
			if (type === 'n8n-nodes-base.function' || type === 'n8n-nodes-base.functionItem') {
				return nodeTypeFor(type, true);
			}
			return nodeTypeFor(type, false);
		});
		// Real shapes, so the version lookup runs instead of failing in the catch.
		nodeTypes.resolveBaseName.mockImplementation((type) => ({
			baseName: type,
			isSyntheticTool: false,
		}));
		nodeTypes.getByName.mockImplementation((type) => nodeTypes.getByNameAndVersion(type));
		nodeTypes.getSupportedVersions.mockReturnValue([1]);

		validator = new DeprecatedNodesValidationService(logger, nodesConfig, nodeTypes);
	});

	type ExpectedViolation = { kind: 'added' | 'edited'; nodeName: string; nodeType: string };

	const policyViolation = ({ kind, nodeName, nodeType }: ExpectedViolation) => ({
		kind: 'node-type-deprecated',
		checkId: 'deprecated-nodes',
		message: expect.stringContaining(
			`Cannot ${kind === 'added' ? 'use' : 'modify'} a "${nodeType}" node ("${nodeName}")`,
		),
		subject: nodeType,
		subjectType: 'nodeType',
		managedBy: 'n8n',
	});

	const expectViolations = (run: () => void, violations: ExpectedViolation[]) => {
		try {
			run();
			fail('expected to throw');
		} catch (error) {
			expect(error).toBeInstanceOf(DeprecatedNodesError);
			expect((error as DeprecatedNodesError).meta.violations).toEqual(
				violations.map(policyViolation),
			);
		}
	};

	const makeNode = (overrides: Partial<INode> & Pick<INode, 'id' | 'type'>): INode => ({
		name: overrides.id,
		typeVersion: 1,
		position: [0, 0],
		parameters: {},
		...overrides,
	});

	describe('validateOnCreate', () => {
		it('passes when no deprecated nodes are present', () => {
			const nodes = [makeNode({ id: 'a', type: 'n8n-nodes-base.set' })];
			expect(() => validator.validateOnCreate(nodes)).not.toThrow();
		});

		it('throws DeprecatedNodesError when any node type is deprecated', () => {
			const nodes = [
				makeNode({ id: 'a', type: 'n8n-nodes-base.set' }),
				makeNode({ id: 'b', type: 'n8n-nodes-base.function' }),
			];
			expect(() => validator.validateOnCreate(nodes)).toThrow(DeprecatedNodesError);
			expect(() => validator.validateOnCreate(nodes)).toThrow(/deprecated/);
		});

		it('exposes every deprecated node in error meta and message', () => {
			const nodes = [
				makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func A' }),
				makeNode({ id: 'b', type: 'n8n-nodes-base.functionItem', name: 'Func B' }),
			];
			try {
				validator.validateOnCreate(nodes);
				fail('expected to throw');
			} catch (error) {
				expect(error).toBeInstanceOf(DeprecatedNodesError);
				const typed = error as DeprecatedNodesError;
				expect(typed.meta.violations).toEqual([
					policyViolation({
						kind: 'added',
						nodeName: 'Func A',
						nodeType: 'n8n-nodes-base.function',
					}),
					policyViolation({
						kind: 'added',
						nodeName: 'Func B',
						nodeType: 'n8n-nodes-base.functionItem',
					}),
				]);
				expect(typed.message).toContain('Func A');
				expect(typed.message).toContain('Func B');
			}
		});

		it('does not treat an unknown node type as deprecated', () => {
			nodeTypes.getByNameAndVersion.mockImplementation(() => {
				throw new Error('Unrecognized node type');
			});
			const nodes = [makeNode({ id: 'a', type: 'community.unknown' })];
			expect(() => validator.validateOnCreate(nodes)).not.toThrow();
		});

		it('names the configured replacement node in the error message', () => {
			nodeTypes.getByNameAndVersion.mockImplementation((type) => {
				if (type === 'n8n-nodes-base.function') {
					return Object.assign(mock<INodeType>(), {
						description: {
							name: type,
							deprecated: true,
							replacedByNodeType: 'n8n-nodes-base.code',
						} as INodeTypeDescription,
					});
				}
				if (type === 'n8n-nodes-base.code') {
					return Object.assign(mock<INodeType>(), {
						description: { name: type, displayName: 'Code' } as INodeTypeDescription,
					});
				}
				return nodeTypeFor(type, false);
			});

			const nodes = [makeNode({ id: 'a', type: 'n8n-nodes-base.function' })];
			expect(() => validator.validateOnCreate(nodes)).toThrow(/Replace it with the Code node/);
		});

		it("names the replacement configured on the node's own deprecated version", () => {
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) => {
				if (type === 'n8n-nodes-base.set') {
					return Object.assign(mock<INodeType>(), {
						description: (version === 1
							? { name: type, deprecated: true, replacedByNodeType: 'n8n-nodes-base.code' }
							: { name: type }) as INodeTypeDescription,
					});
				}
				return Object.assign(mock<INodeType>(), {
					description: { name: type, displayName: 'Code' } as INodeTypeDescription,
				});
			});

			const nodes = [makeNode({ id: 'a', type: 'n8n-nodes-base.set', typeVersion: 1 })];
			expect(() => validator.validateOnCreate(nodes)).toThrow(/Replace it with the Code node/);
		});

		it('is a no-op when the config flag is off', () => {
			nodesConfig.blockDeprecated = false;
			const nodes = [makeNode({ id: 'a', type: 'n8n-nodes-base.function' })];
			expect(() => validator.validateOnCreate(nodes)).not.toThrow();
		});
	});

	describe('validateOnUpdate', () => {
		it('allows an unchanged deprecated node to pass through', () => {
			const node = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.function',
				parameters: { functionCode: 'return items;' },
			});
			expect(() => validator.validateOnUpdate([node], [node])).not.toThrow();
		});

		it('allows position-only changes to a deprecated node', () => {
			const before = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.function',
				name: 'Func',
				position: [0, 0],
			});
			const after = { ...before, position: [200, 100] as [number, number] };
			expect(() => validator.validateOnUpdate([after], [before])).not.toThrow();
		});

		it('allows a structurally equal copy of a deprecated node', () => {
			const before = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.function',
				parameters: { functionCode: 'return items;' },
				credentials: { someApi: { id: '1', name: 'Some API' } },
			});
			expect(() => validator.validateOnUpdate([structuredClone(before)], [before])).not.toThrow();
		});

		it('treats absent and default disabled and credentials as unchanged', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function' });
			const after = { ...before, disabled: false, credentials: {} };
			expect(() => validator.validateOnUpdate([after], [before])).not.toThrow();
		});

		it('allows the editor-saved shape of a deprecated node stored with explicit defaults', () => {
			const before: INode = {
				...makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' }),
				parameters: { functionCode: '// default' },
				notes: '',
				onError: 'stopWorkflow',
				continueOnFail: false,
			};
			const after = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			expect(() => validator.validateOnUpdate([after], [before])).not.toThrow();
		});

		it('blocks adding notes to an existing deprecated node', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, notes: 'changed' };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify.*Func/);
		});

		it('blocks disabling an existing deprecated node', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, disabled: true };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify.*Func/);
		});

		it('blocks changing the credentials of an existing deprecated node', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, credentials: { someApi: { id: '2', name: 'Other API' } } };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify.*Func/);
		});

		it('blocks changing the error handling of an existing deprecated node', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after: INode = { ...before, onError: 'continueRegularOutput' };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify.*Func/);
		});

		it('treats a deprecated node sent with a new id as added', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, id: 'b' };
			expectViolations(
				() => validator.validateOnUpdate([after], [before]),
				[{ kind: 'added', nodeName: 'Func', nodeType: 'n8n-nodes-base.function' }],
			);
		});

		it('treats a deprecated node sent without an id as added', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, id: undefined as unknown as string };
			expectViolations(
				() => validator.validateOnUpdate([after], [before]),
				[{ kind: 'added', nodeName: 'Func', nodeType: 'n8n-nodes-base.function' }],
			);
		});

		it('treats a deprecated node reusing the id of a non-deprecated node as added', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.set', name: 'Set' });
			const after = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Set' });
			expectViolations(
				() => validator.validateOnUpdate([after], [before]),
				[{ kind: 'added', nodeName: 'Set', nodeType: 'n8n-nodes-base.function' }],
			);
		});

		it('logs a warning with the workflow id when it rejects a save', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = { ...before, parameters: { functionCode: 'return [];' } };
			expect(() => validator.validateOnUpdate([after], [before], 'wf-1')).toThrow(
				DeprecatedNodesError,
			);
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
				workflowId: 'wf-1',
				violations: [{ kind: 'edited', nodeType: 'n8n-nodes-base.function' }],
			});
		});

		it('blocks adding a deprecated node that did not exist before', () => {
			const before = [makeNode({ id: 'a', type: 'n8n-nodes-base.set' })];
			const after = [
				...before,
				makeNode({ id: 'b', type: 'n8n-nodes-base.function', name: 'New Func' }),
			];
			expect(() => validator.validateOnUpdate(after, before)).toThrow(/Cannot use.*New Func/);
		});

		it('blocks editing the parameters of an existing deprecated node', () => {
			const before = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.function',
				name: 'Func',
				parameters: { functionCode: 'return items;' },
			});
			const after = { ...before, parameters: { functionCode: 'return [];' } };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify.*Func/);
		});

		it('blocks editing the name of an existing deprecated node', () => {
			const before = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.function',
				name: 'Func',
			});
			const after = { ...before, name: 'Renamed' };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(/Cannot modify/);
		});

		it('blocks bumping the typeVersion of a non-deprecated node down to a deprecated version', () => {
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) => {
				if (type === 'n8n-nodes-base.myNode' && version === 1) {
					return nodeTypeFor(type, true);
				}
				return nodeTypeFor(type, false);
			});

			nodeTypes.getSupportedVersions.mockReturnValue([1, 2]);

			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.myNode', typeVersion: 2 });
			const after = { ...before, typeVersion: 1 };
			expect(() => validator.validateOnUpdate([after], [before])).toThrow(
				/Version 1 of the Test Node node is deprecated/,
			);
		});

		it('allows migrating a deprecated typeVersion forward, including parameter changes', () => {
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) => {
				if (type === 'n8n-nodes-base.myNode' && version === 1) {
					return nodeTypeFor(type, true);
				}
				return nodeTypeFor(type, false);
			});

			const before = makeNode({
				id: 'a',
				type: 'n8n-nodes-base.myNode',
				typeVersion: 1,
				parameters: { mode: 'legacy' },
			});
			const after = {
				...before,
				typeVersion: 2,
				parameters: { mode: 'safe', extra: 'new-field' },
			};
			expect(() => validator.validateOnUpdate([after], [before])).not.toThrow();
		});

		it('allows replacing a deprecated node with a different node type at the same id', () => {
			const before = makeNode({ id: 'a', type: 'n8n-nodes-base.function', name: 'Func' });
			const after = makeNode({ id: 'a', type: 'n8n-nodes-base.code', name: 'Func' });
			expect(() => validator.validateOnUpdate([after], [before])).not.toThrow();
		});

		it('allows deleting a deprecated node', () => {
			const before = [
				makeNode({ id: 'a', type: 'n8n-nodes-base.set' }),
				makeNode({ id: 'b', type: 'n8n-nodes-base.function' }),
			];
			const after = [before[0]];
			expect(() => validator.validateOnUpdate(after, before)).not.toThrow();
		});

		it('allows edits to non-deprecated nodes alongside a frozen deprecated one', () => {
			const deprecated = makeNode({ id: 'a', type: 'n8n-nodes-base.function' });
			const otherBefore = makeNode({ id: 'b', type: 'n8n-nodes-base.set', parameters: { x: 1 } });
			const otherAfter = { ...otherBefore, parameters: { x: 2 } };
			expect(() =>
				validator.validateOnUpdate([deprecated, otherAfter], [deprecated, otherBefore]),
			).not.toThrow();
		});

		it('is a no-op when the config flag is off', () => {
			nodesConfig.blockDeprecated = false;
			const before = [makeNode({ id: 'a', type: 'n8n-nodes-base.set' })];
			const after = [...before, makeNode({ id: 'b', type: 'n8n-nodes-base.function' })];
			expect(() => validator.validateOnUpdate(after, before)).not.toThrow();
		});
	});

	describe('when the node can move to a supported version', () => {
		const MY_NODE = 'n8n-nodes-base.myNode';
		type VersionFlags = { deprecated?: boolean; hidden?: boolean; replacedByNodeType?: string };

		/** Sets up `myNode` with the given versions. Other node types resolve as in the outer setup. */
		const setUpVersions = (
			versions: Record<number, VersionFlags>,
			{ defaultVersion, toolType }: { defaultVersion?: number; toolType?: string } = {},
		) => {
			const versionType = (type: string, version = 1) => {
				const flags = versions[version];
				return Object.assign(mock<INodeType>(), {
					description: {
						name: type,
						displayName: 'My Node',
						deprecated: flags.deprecated ? true : undefined,
						hidden: flags.hidden ? true : undefined,
						replacedByNodeType: flags.replacedByNodeType,
						properties: [],
					} as unknown as INodeTypeDescription,
				});
			};
			const fallback = nodeTypes.getByNameAndVersion.getMockImplementation();
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) =>
				type === MY_NODE || type === toolType
					? versionType(type, version)
					: fallback!(type, version),
			);
			nodeTypes.resolveBaseName.mockImplementation((type) => ({
				baseName: type === toolType ? MY_NODE : type,
				isSyntheticTool: type === toolType,
			}));
			nodeTypes.getSupportedVersions.mockImplementation((type) =>
				type === MY_NODE || type === toolType ? Object.keys(versions).map(Number) : undefined,
			);
			// Like the real registry, `getByName` knows only the base node, not a synthetic tool.
			nodeTypes.getByName.mockImplementation((type) => {
				if (type !== MY_NODE) throw new Error(`Unrecognized node type: ${type}`);
				return {
					description: { name: MY_NODE, defaultVersion },
					nodeVersions: {},
					getNodeType: (version?: number) => versionType(MY_NODE, version),
				} as unknown as IVersionedNodeType;
			});
		};

		const versionViolation = (nodeName: string, nodeType = MY_NODE) => ({
			kind: 'node-type-deprecated',
			checkId: 'deprecated-node-version',
			message: `Version 1 of the My Node node is deprecated. Move "${nodeName}" to a supported version.`,
			subject: nodeType,
			subjectType: 'nodeType',
			managedBy: 'n8n',
		});

		const violationsOf = (run: () => void) => {
			try {
				run();
			} catch (error) {
				expect(error).toBeInstanceOf(DeprecatedNodesError);
				return (error as DeprecatedNodesError).meta.violations;
			}
			return fail('expected to throw');
		};

		const myNode = (overrides: Partial<INode> = {}) =>
			makeNode({ id: 'a', type: MY_NODE, name: 'Mine', ...overrides });

		it('asks to move a new node on a deprecated version to a supported one', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });

			expect(violationsOf(() => validator.validateOnCreate([myNode()]))).toEqual([
				versionViolation('Mine'),
			]);
		});

		it('asks to move an edited node on a deprecated version to a supported one', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });
			const before = myNode();
			const after = { ...before, notes: 'changed' };

			expect(violationsOf(() => validator.validateOnUpdate([after], [before]))).toEqual([
				versionViolation('Mine'),
			]);
		});

		it('asks to move the node even when the version names a replacement node', () => {
			setUpVersions({ 1: { deprecated: true, replacedByNodeType: 'n8n-nodes-base.code' }, 2: {} });

			expect(violationsOf(() => validator.validateOnCreate([myNode()]))).toEqual([
				versionViolation('Mine'),
			]);
		});

		it('refuses a restore from a supported version back to a deprecated one', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });
			const before = myNode({ typeVersion: 2 });
			const after = myNode({ typeVersion: 1 });

			expect(violationsOf(() => validator.validateOnUpdate([after], [before]))).toEqual([
				versionViolation('Mine'),
			]);
			expect(logger.warn).toHaveBeenCalledWith(expect.any(String), {
				workflowId: undefined,
				violations: [{ kind: 'added', nodeType: MY_NODE }],
			});
		});

		it('checks the versions of the base node for a tool variant', () => {
			const toolType = 'n8n-nodes-base.myNodeTool';
			setUpVersions({ 1: { deprecated: true }, 2: {} }, { toolType });

			expect(violationsOf(() => validator.validateOnCreate([myNode({ type: toolType })]))).toEqual([
				versionViolation('Mine', toolType),
			]);
		});

		it('uses the supported default version as latest, so a deprecated version above it cannot move', () => {
			setUpVersions({ 1.5: {}, 2: { deprecated: true }, 3: {} }, { defaultVersion: 1.5 });

			expect(violationsOf(() => validator.validateOnCreate([myNode({ typeVersion: 2 })]))).toEqual([
				{
					kind: 'node-type-deprecated',
					checkId: 'deprecated-nodes',
					message:
						'Cannot use a "n8n-nodes-base.myNode" node ("Mine"): this node type is deprecated. Replace it with a supported alternative or remove it from the workflow.',
					subject: MY_NODE,
					subjectType: 'nodeType',
					managedBy: 'n8n',
				},
			]);
		});

		it.each<[string, Record<number, VersionFlags>]>([
			['the newer version is deprecated', { 1: { deprecated: true }, 2: { deprecated: true } }],
			['the newer version is hidden', { 1: { deprecated: true }, 2: { hidden: true } }],
			['only an older version is supported', { 0.5: {}, 1: { deprecated: true } }],
		])('keeps the node type wording when %s', (_, versions) => {
			setUpVersions(versions);

			expect(violationsOf(() => validator.validateOnCreate([myNode()]))).toEqual([
				{
					kind: 'node-type-deprecated',
					checkId: 'deprecated-nodes',
					message:
						'Cannot use a "n8n-nodes-base.myNode" node ("Mine"): this node type is deprecated. Replace it with a supported alternative or remove it from the workflow.',
					subject: MY_NODE,
					subjectType: 'nodeType',
					managedBy: 'n8n',
				},
			]);
		});

		it('keeps the node type wording when the registry blocks the newer version', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });
			// Soft exclude marks a version only in the per-version lookup, not on the base node.
			const lookup = nodeTypes.getByNameAndVersion.getMockImplementation()!;
			nodeTypes.getByNameAndVersion.mockImplementation((type, version) => {
				const nodeType = lookup(type, version);
				return type === MY_NODE && version === 2
					? Object.assign(mock<INodeType>(), {
							description: { ...nodeType.description, deprecated: true },
						})
					: nodeType;
			});

			expect(violationsOf(() => validator.validateOnCreate([myNode()]))).toEqual([
				expect.objectContaining({ checkId: 'deprecated-nodes' }),
			]);
		});

		it('keeps the node type wording when the supported versions cannot be read', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });
			nodeTypes.getSupportedVersions.mockImplementation(() => {
				throw new Error('boom');
			});

			expect(violationsOf(() => validator.validateOnCreate([myNode()]))).toEqual([
				expect.objectContaining({
					checkId: 'deprecated-nodes',
					message: expect.stringContaining('this node type is deprecated'),
				}),
			]);
		});

		it('gives each node its own wording in a mixed save', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });
			const nodes = [
				myNode(),
				makeNode({ id: 'b', type: 'n8n-nodes-base.function', name: 'Func' }),
			];

			expect(violationsOf(() => validator.validateOnCreate(nodes))).toEqual([
				versionViolation('Mine'),
				{
					kind: 'node-type-deprecated',
					checkId: 'deprecated-nodes',
					message:
						'Cannot use a "n8n-nodes-base.function" node ("Func"): this node type is deprecated. Replace it with a supported alternative or remove it from the workflow.',
					subject: 'n8n-nodes-base.function',
					subjectType: 'nodeType',
					managedBy: 'n8n',
				},
			]);
		});

		it('keeps the agent tool wording', () => {
			setUpVersions({ 1: { deprecated: true }, 2: {} });

			expect(() => validator.validateAgentTool(myNode())).toThrow(
				'The "My Node" node is deprecated, so agents cannot run it. Remove this tool from the agent.',
			);
		});
	});
});
