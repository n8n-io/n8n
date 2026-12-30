import { NodesConfig } from '@n8n/config';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '@n8n/backend-common';
import { Container, Service } from '@n8n/di';
import watcher from '@parcel/watcher';
import fs from 'fs/promises';
import {
	CUSTOM_NODES_PACKAGE_NAME,
	CustomDirectoryLoader,
	DirectoryLoader,
	UnrecognizedNodeTypeError,
} from 'n8n-core';
import type {
	ICredentialType,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	KnownNodesAndCredentials,
	NodeLoader,
} from 'n8n-workflow';
import { UserError } from '@n8n/errors';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { CUSTOM_API_CALL_KEY, CUSTOM_API_CALL_NAME } from '@/constants';
import { CredentialTypeConflictError } from '@/errors/response-errors/credential-type-conflict.error';

import { LoadNodesAndCredentials } from '../load-nodes-and-credentials';
import { NodeSoftExcludeService } from '@/node-soft-exclude/node-soft-exclude.service';

vi.mock('lodash/debounce', () => ({ default: (fn: () => void) => fn }));

vi.mock('@parcel/watcher', () => {
	const subscribe = vi.fn().mockResolvedValue(undefined);
	return { default: { subscribe }, subscribe };
});

vi.mock('fs/promises');

vi.mock('@/push', () => {
	@Service()
	class Push {
		broadcast = vi.fn();
	}

	return { Push };
});

vi.mock('@/tool-generation', () => ({
	createAiTools: vi.fn(),
	createHitlTools: vi.fn(),
}));

/**
 * Regression test for https://github.com/n8n-io/n8n/issues/24191
 *
 * LoadNodesAndCredentials.init() sets process.env.NODE_PATH to module.paths
 * for node/credential resolution. It must PRESERVE any existing NODE_PATH
 * (e.g. set by Docker ENV for global npm packages) so the task runner
 * subprocess can resolve externally installed modules.
 *
 * The init() method cannot be called directly in tests (guarded by inTest),
 * so this test validates the NODE_PATH preservation logic directly.
 */
describe('NODE_PATH preservation (issue #24191)', () => {
	const originalNodePath = process.env.NODE_PATH;
	// `module` (the CJS wrapper) is not available under Vitest's ESM runtime, so
	// derive the equivalent node_modules resolution paths the same way Node does.
	const modulePaths = (
		Module as unknown as { _nodeModulePaths: (p: string) => string[] }
	)._nodeModulePaths(process.cwd());

	afterEach(() => {
		if (originalNodePath === undefined) {
			delete process.env.NODE_PATH;
		} else {
			process.env.NODE_PATH = originalNodePath;
		}
	});

	it('should preserve existing NODE_PATH when setting module paths', () => {
		const existingPath = '/opt/nodejs/node-v24.14.1/lib/node_modules';
		process.env.NODE_PATH = existingPath;

		// This is the exact logic from LoadNodesAndCredentials.init()
		const delimiter = process.platform === 'win32' ? ';' : ':';
		process.env.NODE_PATH = [modulePaths.join(delimiter), process.env.NODE_PATH]
			.filter(Boolean)
			.join(delimiter);

		expect(process.env.NODE_PATH).toContain(existingPath);
		expect(process.env.NODE_PATH?.endsWith(existingPath)).toBe(true);
	});

	it('should work when no existing NODE_PATH is set', () => {
		delete process.env.NODE_PATH;

		const delimiter = process.platform === 'win32' ? ';' : ':';
		process.env.NODE_PATH = [modulePaths.join(delimiter), process.env.NODE_PATH]
			.filter(Boolean)
			.join(delimiter);

		expect(process.env.NODE_PATH).toBe(modulePaths.join(delimiter));
		expect(process.env.NODE_PATH).not.toContain('undefined');
	});
});

describe('LoadNodesAndCredentials', () => {
	describe('resolveIcon', () => {
		let instance: LoadNodesAndCredentials;
		let instanceCustom: LoadNodesAndCredentials;
		let instanceCustomWin: LoadNodesAndCredentials;

		const packageName = 'package1';
		const packageNameCustom = CUSTOM_NODES_PACKAGE_NAME;

		const dir = '/home/user/.n8n/nodes';
		const dirCustom = '/home/user/.n8n-custom-nodes';
		const dirCustomWin = 'C:/Users/name/.n8n-custom-nodes';

		const pathPrefix = `/icons/${packageName}`;
		const pathPrefixCustom = `/icons/${packageNameCustom}`;
		const pathPrefixAbsolute = `${pathPrefixCustom}/${dirCustom}`;
		const pathPrefixAbsoluteWin = `${pathPrefixCustom}/${dirCustomWin}`;

		beforeEach(() => {
			const mockInstance = (pkg: string, directory: string) => {
				const mi = new LoadNodesAndCredentials(
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					new NodeSoftExcludeService(mock(), new NodesConfig()),
				);
				const mockLoader = mock<DirectoryLoader>({ directory } as never);
				Object.setPrototypeOf(mockLoader, DirectoryLoader.prototype);
				mi.loaders[pkg] = mockLoader;
				return mi;
			};
			instance = mockInstance(packageName, dir);
			instanceCustom = mockInstance(packageNameCustom, dirCustom);
			instanceCustomWin = mockInstance(packageNameCustom, dirCustomWin);
		});

		it('should return undefined if the loader for the package is not found', () => {
			const result = instance.resolveIcon('unknownPackage', '/icons/unknownPackage/icon.png');
			expect(result).toBeUndefined();
		});

		it('should return undefined if the resolved file path is outside the loader directory', () => {
			const result = instance.resolveIcon('package1', '/some/other/path/icon.png');
			expect(result).toBeUndefined();
		});

		it('should return the file path if the file is within the loader directory', () => {
			const result = instance.resolveIcon('package1', `${pathPrefix}/icon.png`);
			expect(result).toBe(`${dir}/icon.png`);
		});

		it('should return undefined if the URL is outside the package directory', () => {
			const result = instance.resolveIcon('package1', `${pathPrefix}/../../../etc/passwd`);
			expect(result).toBeUndefined();
		});

		it('keeps percent-encoded dot segments literal', () => {
			const result = instance.resolveIcon('package1', `${pathPrefix}/dist/%2e%2e/%2e%2e/icon.svg`);
			expect(result).toBe(`${dir}/dist/%2e%2e/%2e%2e/icon.svg`);
		});

		it('resolves the path without the query string', () => {
			const result = instance.resolveIcon('package1', `${pathPrefix}/dist/x.svg?v=1`);
			expect(result).toBe(`${dir}/dist/x.svg`);
		});

		it('resolves the path without the fragment', () => {
			const result = instance.resolveIcon('package1', `${pathPrefix}/dist/x.svg#v1`);
			expect(result).toBe(`${dir}/dist/x.svg`);
		});

		describe('N8N_CUSTOM_EXTENSIONS', () => {
			it('should return file path if url contains a relative custom file path', () => {
				const result = instanceCustom.resolveIcon(
					packageNameCustom,
					`${pathPrefixCustom}/node_modules/custom-node/icon.png`,
				);
				expect(result).toBe(`${dirCustom}/node_modules/custom-node/icon.png`);
			});

			it('should return file path if url contains "//" with absolute custom file path', () => {
				const result = instanceCustom.resolveIcon(
					packageNameCustom,
					`${pathPrefixAbsolute}/icon.png`,
				);
				expect(result).toBe(`${dirCustom}/icon.png`);
			});

			it('should return file path if url contains "C:" with absolute custom windows file path', () => {
				const winIconPath = `${dirCustomWin}/icon.png`;
				const result = instanceCustomWin.resolveIcon(
					packageNameCustom,
					`${pathPrefixAbsoluteWin}/icon.png`,
				);
				expect(result).toBe(winIconPath);
			});
		});
	});

	describe('resolveNodeSourcePath', () => {
		let instance: LoadNodesAndCredentials;

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			const loader = mock<DirectoryLoader>({ directory: '/nodes/package1' } as never);
			Object.setPrototypeOf(loader, DirectoryLoader.prototype);
			instance.loaders.package1 = loader;
		});

		it('should resolve a package-relative source path against the loader directory', () => {
			const result = instance.resolveNodeSourcePath(
				'package1.test',
				'dist/nodes/Test/Test.node.js',
			);
			expect(result).toBe('/nodes/package1/dist/nodes/Test/Test.node.js');
		});

		it('should return the source path unchanged if the loader for the package is not found', () => {
			const result = instance.resolveNodeSourcePath(
				'unknownPackage.test',
				'dist/nodes/Test/Test.node.js',
			);
			expect(result).toBe('dist/nodes/Test/Test.node.js');
		});
	});

	describe('loaderDirectories', () => {
		it('returns the folder of each directory loader, and ignores a loader without a folder', () => {
			const instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			const directoryLoader = mock<DirectoryLoader>({ directory: '/nodes/package1' } as never);
			Object.setPrototypeOf(directoryLoader, DirectoryLoader.prototype);
			instance.loaders.package1 = directoryLoader;
			instance.loaders.package2 = mock<DirectoryLoader>();

			expect(instance.loaderDirectories).toEqual(['/nodes/package1']);
		});
	});

	describe('recognizesNode and getNode', () => {
		let instance: LoadNodesAndCredentials;
		const loadedNode = { sourcePath: 'Test.node.js', type: mock<INodeType>() };

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.loaders.package1 = mock<DirectoryLoader>({
				known: {
					nodes: { testNode: { className: 'TestNode', sourcePath: 'Test.node.js' } },
					credentials: {},
				},
				getNode: vi.fn((nodeType: string) => {
					if (nodeType === 'testNode') return loadedNode;
					throw new UnrecognizedNodeTypeError('package1', nodeType);
				}),
			});
		});

		it('should resolve a node type made of a package name and a node name', () => {
			expect(instance.recognizesNode('package1.testNode')).toBe(true);
			expect(instance.getNode('package1.testNode')).toBe(loadedNode);
		});

		it.each(['package1', 'package1.', 'package1.unknownNode', 'unknownPackage.testNode'])(
			'should not resolve the unknown node type %s',
			(type) => {
				expect(instance.recognizesNode(type)).toBe(false);
				expect(() => instance.getNode(type)).toThrow(UnrecognizedNodeTypeError);
			},
		);

		it.each(['package1.testNode.v2', 'package1.testNode.Tool', 'package1.testNode.'])(
			'should treat every segment after the package name as the node name in %s',
			(type) => {
				expect(instance.recognizesNode(type)).toBe(false);
				expect(() => instance.getNode(type)).toThrow(UnrecognizedNodeTypeError);
			},
		);
	});

	describe('getPackageCredentialTypes', () => {
		let instance: LoadNodesAndCredentials;

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.loaders.package1 = mock<DirectoryLoader>({
				known: {
					nodes: {},
					credentials: {
						exampleApi: { className: 'ExampleApi', sourcePath: 'ExampleApi.credentials.js' },
					},
				},
			});
		});

		it('should return the credential types the package ships', () => {
			expect(instance.getPackageCredentialTypes('package1')).toEqual(['exampleApi']);
		});

		it('should return an empty list for a package without a loader', () => {
			expect(instance.getPackageCredentialTypes('unknownPackage')).toEqual([]);
		});
	});

	describe('resolveSchema', () => {
		let instance: LoadNodesAndCredentials;

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.knownNodes['n8n-nodes-base.test'] = {
				className: 'Test',
				sourcePath: '/nodes-base/dist/nodes/Test/Test.node.js',
			};
		});

		it('should return undefined if the node is not known', () => {
			const result = instance.resolveSchema({
				node: 'n8n-nodes-base.doesNotExist',
				version: '1.0.0',
				resource: 'account',
				operation: 'get',
			});
			expect(result).toBeUndefined();
		});

		it('should return the correct path if the node is known', () => {
			const result = instance.resolveSchema({
				node: 'n8n-nodes-base.test',
				version: '1.0.0',
				resource: 'account',
				operation: 'get',
			});
			expect(result).toEqual('/nodes-base/dist/nodes/Test/__schema__/v1.0.0/account/get.json');
		});

		it('should return the correct path if there is no resource or operation', () => {
			const result = instance.resolveSchema({
				node: 'n8n-nodes-base.test',
				version: '1.0.0',
			});
			expect(result).toEqual('/nodes-base/dist/nodes/Test/__schema__/v1.0.0.json');
		});

		it('should use the schemaPath that the node declares', () => {
			const type = { description: { properties: [], schemaPath: 'Test/TestTrigger' } };
			vi.spyOn(instance, 'getNode').mockReturnValue({
				sourcePath: 'Test.node.js',
				type: type as unknown as INodeType,
			});

			const result = instance.resolveSchema({
				node: 'n8n-nodes-base.test',
				version: '1.0.0',
				resource: 'account',
				operation: 'get',
			});
			expect(result).toEqual(
				'/nodes-base/dist/nodes/Test/TestTrigger/__schema__/v1.0.0/account/get.json',
			);
		});

		it('should ignore a schemaPath that leaves the package nodes folder', () => {
			const type = { description: { properties: [], schemaPath: '../../elsewhere' } };
			vi.spyOn(instance, 'getNode').mockReturnValue({
				sourcePath: 'Test.node.js',
				type: type as unknown as INodeType,
			});

			const result = instance.resolveSchema({
				node: 'n8n-nodes-base.test',
				version: '1.0.0',
				resource: 'account',
				operation: 'get',
			});
			expect(result).toEqual('/nodes-base/dist/nodes/Test/__schema__/v1.0.0/account/get.json');
		});
	});

	describe('createOutputSchemaLookup', () => {
		let instance: LoadNodesAndCredentials;
		let nodesDir: string;

		beforeEach(() => {
			nodesDir = mkdtempSync(join(tmpdir(), 'n8n-lookup-'));
			const schemaDir = join(nodesDir, 'Test', '__schema__', 'v1.0.0', 'account');
			mkdirSync(schemaDir, { recursive: true });
			writeFileSync(join(schemaDir, 'get.json'), JSON.stringify({ type: 'object' }));

			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.knownNodes['n8n-nodes-base.test'] = {
				className: 'Test',
				sourcePath: join(nodesDir, 'Test', 'Test.node.js'),
			};
		});

		afterEach(() => {
			rmSync(nodesDir, { recursive: true, force: true });
		});

		it('should load the schema for a known node', () => {
			const lookup = instance.createOutputSchemaLookup();
			expect(
				lookup({
					type: 'n8n-nodes-base.test',
					typeVersion: 1,
					resource: 'account',
					operation: 'get',
				}),
			).toEqual({ type: 'object' });
		});

		it('should fall back to an available older version', () => {
			const lookup = instance.createOutputSchemaLookup();
			expect(
				lookup({
					type: 'n8n-nodes-base.test',
					typeVersion: 3,
					resource: 'account',
					operation: 'get',
				}),
			).toEqual({ type: 'object' });
		});

		describe('parameter variants', () => {
			const rawSchema = { type: 'object', title: 'raw' };
			const plainSchema = { type: 'object' };
			const lookupRef = {
				type: 'n8n-nodes-base.test',
				typeVersion: 1,
				resource: 'account',
				operation: 'get',
			};

			const provideNode = (nodeType: Partial<INodeType>) => {
				const type = { description: { properties: [] }, ...nodeType } as INodeType;
				vi.spyOn(instance, 'getNode').mockReturnValue({ sourcePath: 'Test.node.js', type });
			};

			beforeEach(() => {
				const accountDir = join(nodesDir, 'Test', '__schema__', 'v1.0.0', 'account');
				writeFileSync(join(accountDir, 'get.simple-false.json'), JSON.stringify(rawSchema));
				writeFileSync(
					join(accountDir, 'get.custom.json'),
					JSON.stringify({ type: 'object', title: 'custom' }),
				);
			});

			it('should pick the variant file that matches the node parameters', () => {
				provideNode({});

				expect(
					instance.createOutputSchemaLookup()({ ...lookupRef, parameters: { simple: false } }),
				).toEqual(rawSchema);
			});

			it('should use the property default when the parameter is absent', () => {
				provideNode({
					description: {
						properties: [
							{
								name: 'simple',
								type: 'boolean',
								default: false,
								displayOptions: { show: { resource: ['account'], operation: ['get'] } },
							},
						],
					} as unknown as INodeTypeDescription,
				});

				expect(instance.createOutputSchemaLookup()({ ...lookupRef, parameters: {} })).toEqual(
					rawSchema,
				);
			});

			it('should use the plain file when the parameter keeps its default', () => {
				provideNode({
					description: {
						properties: [{ name: 'simple', type: 'boolean', default: true }],
					} as unknown as INodeTypeDescription,
				});

				expect(instance.createOutputSchemaLookup()({ ...lookupRef, parameters: {} })).toEqual(
					plainSchema,
				);
			});

			it('should still resolve the plain schema when the node cannot be loaded', () => {
				vi.spyOn(instance, 'getNode').mockImplementation(() => {
					throw new Error('not loadable');
				});

				expect(
					instance.createOutputSchemaLookup()({ ...lookupRef, parameters: { simple: true } }),
				).toEqual(plainSchema);
			});
		});

		describe('default resource and operation', () => {
			const triggerSchema = { type: 'object', title: 'trigger output' };
			const actionNode = {
				description: {
					properties: [
						{ name: 'resource', type: 'options', default: 'account' },
						{
							name: 'operation',
							type: 'options',
							default: 'get',
							displayOptions: { show: { resource: ['account'] } },
						},
					],
				},
			} as unknown as INodeType;

			beforeEach(() => {
				// A trigger that shares the folder stores its schema as output.json.
				writeFileSync(
					join(nodesDir, 'Test', '__schema__', 'v1.0.0', 'output.json'),
					JSON.stringify(triggerSchema),
				);
				vi.spyOn(instance, 'getNode').mockReturnValue({
					sourcePath: 'Test.node.js',
					type: actionNode,
				});
			});

			it('should use the default resource and operation when the node does not set them', () => {
				expect(
					instance.createOutputSchemaLookup()({
						type: 'n8n-nodes-base.test',
						typeVersion: 1,
						parameters: {},
					}),
				).toEqual({ type: 'object' });
			});

			it('should use the default operation of the resource that the node sets', () => {
				expect(
					instance.createOutputSchemaLookup()({
						type: 'n8n-nodes-base.test',
						typeVersion: 1,
						resource: 'account',
						parameters: { resource: 'account' },
					}),
				).toEqual({ type: 'object' });
			});
		});

		it('should load the schema from the schemaPath folder that the node declares', () => {
			const packageNodes = join(nodesDir, 'pkg', 'dist', 'nodes');
			const triggerSchemaDir = join(
				packageNodes,
				'Shared',
				'SharedTrigger',
				'__schema__',
				'v1.0.0',
			);
			mkdirSync(triggerSchemaDir, { recursive: true });
			writeFileSync(
				join(triggerSchemaDir, 'output.json'),
				JSON.stringify({ type: 'object', title: 'trigger' }),
			);
			mkdirSync(join(packageNodes, 'Shared', '__schema__', 'v1.0.0'), { recursive: true });
			writeFileSync(
				join(packageNodes, 'Shared', '__schema__', 'v1.0.0', 'output.json'),
				JSON.stringify({ type: 'object', title: 'sibling' }),
			);
			instance.knownNodes['n8n-nodes-base.sharedTrigger'] = {
				className: 'SharedTrigger',
				sourcePath: join(packageNodes, 'Shared', 'SharedTrigger.node.js'),
			};
			const type = { description: { properties: [], schemaPath: 'Shared/SharedTrigger' } };
			vi.spyOn(instance, 'getNode').mockReturnValue({
				sourcePath: 'SharedTrigger.node.js',
				type: type as unknown as INodeType,
			});

			expect(
				instance.createOutputSchemaLookup()({
					type: 'n8n-nodes-base.sharedTrigger',
					typeVersion: 1,
				}),
			).toEqual({ type: 'object', title: 'trigger' });
		});

		it('should return undefined for unknown nodes or missing schemas', () => {
			const lookup = instance.createOutputSchemaLookup();
			expect(
				lookup({ type: 'n8n-nodes-base.unknown', typeVersion: 1, operation: 'get' }),
			).toBeUndefined();
			expect(
				lookup({
					type: 'n8n-nodes-base.test',
					typeVersion: 1,
					resource: 'account',
					operation: 'delete',
				}),
			).toBeUndefined();
		});
	});

	describe('injectContextEstablishmentHooks', () => {
		let instance: LoadNodesAndCredentials;
		let mockLogger: { debug: Mock };
		let mockExecutionContextHookRegistry: { getHookForTriggerType: Mock };

		beforeEach(() => {
			// Enable the feature flag for tests
			process.env.N8N_ENV_FEAT_DYNAMIC_CREDENTIALS = 'true';

			mockLogger = {
				debug: vi.fn(),
			};
			mockExecutionContextHookRegistry = {
				getHookForTriggerType: vi.fn(),
			};
			instance = new LoadNodesAndCredentials(
				mockLogger as never,
				mock(),
				mock(),
				mock(),
				mock(),
				mockExecutionContextHookRegistry as never,
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
		});

		afterEach(() => {
			// Clean up the environment variable after each test
			delete process.env.N8N_ENV_FEAT_DYNAMIC_CREDENTIALS;
		});

		it('should not inject hooks when feature flag is disabled', () => {
			// Disable the feature flag
			delete process.env.N8N_ENV_FEAT_DYNAMIC_CREDENTIALS;

			const triggerNode: INodeTypeDescription = {
				name: 'webhookTrigger',
				displayName: 'Webhook Trigger',
				group: ['trigger'],
				description: 'A webhook trigger',
				version: 1,
				defaults: {},
				inputs: [],
				outputs: ['main'],
				properties: [],
			};

			instance.types.nodes = [triggerNode];

			const mockHook = {
				hookDescription: {
					name: 'credentials.bearerToken',
					displayName: 'Bearer Token',
					options: [],
				},
			};

			mockExecutionContextHookRegistry.getHookForTriggerType.mockReturnValue([mockHook]);

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectContextEstablishmentHooks();

			expect(triggerNode.properties).toHaveLength(0);
			expect(mockLogger.debug).toHaveBeenCalledWith(
				'Context establishment hooks feature is disabled',
			);

			// Re-enable for other tests
			process.env.N8N_ENV_FEAT_DYNAMIC_CREDENTIALS = 'true';
		});

		it('should not inject hooks if no hooks exist', () => {
			const triggerNode: INodeTypeDescription = {
				name: 'manualTrigger',
				displayName: 'Manual Trigger',
				group: ['trigger'],
				description: 'A manual trigger',
				version: 1,
				defaults: {},
				inputs: [],
				outputs: ['main'],
				properties: [],
			};

			instance.types.nodes = [triggerNode];

			mockExecutionContextHookRegistry.getHookForTriggerType.mockReturnValue([]);

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectContextEstablishmentHooks();

			expect(triggerNode.properties).toHaveLength(0);
		});

		it('should not inject hooks when isApplicableToTriggerNode returns false', () => {
			const manualTriggerNode: INodeTypeDescription = {
				name: 'manualTrigger',
				displayName: 'Manual Trigger',
				group: ['trigger'],
				description: 'A manual trigger',
				version: 1,
				defaults: {},
				inputs: [],
				outputs: ['main'],
				properties: [],
			};

			instance.types.nodes = [manualTriggerNode];

			const mockNonApplicableHook = {
				hookDescription: {
					name: 'credentials.bearerToken',
					displayName: 'Bearer Token',
					options: [
						{
							displayName: 'Remove from Item',
							name: 'removeFromItem',
							type: 'boolean',
							default: true,
						},
					],
				},
				isApplicableToTriggerNode: vi.fn((nodeType: string) => {
					// Only applicable to webhook trigger
					return nodeType === 'webhookTrigger';
				}),
			};

			// Mock getHookForTriggerType to simulate real filtering behavior
			mockExecutionContextHookRegistry.getHookForTriggerType.mockImplementation((nodeType) => {
				const allHooks = [mockNonApplicableHook];
				// Filter hooks based on isApplicableToTriggerNode
				return allHooks.filter((hook) => hook.isApplicableToTriggerNode(nodeType));
			});

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectContextEstablishmentHooks();

			// Verify isApplicableToTriggerNode was called, but no properties added
			expect(mockNonApplicableHook.isApplicableToTriggerNode).toHaveBeenCalledWith('manualTrigger');
			expect(manualTriggerNode.properties).toHaveLength(0);
		});

		it('should inject hooks with multiple hook types and options', () => {
			const triggerNode: INodeTypeDescription = {
				name: 'webhookTrigger',
				displayName: 'Webhook Trigger',
				group: ['trigger'],
				description: 'A webhook trigger',
				version: 1,
				defaults: {},
				inputs: [],
				outputs: ['main'],
				properties: [],
			};

			instance.types.nodes = [triggerNode];

			// Hook 1: With 2 options (one with existing displayOptions)
			const mockHookWithOptions = {
				hookDescription: {
					name: 'credentials.bearerToken',
					displayName: 'Bearer Token',
					options: [
						{
							displayName: 'Remove from Item',
							name: 'removeFromItem',
							type: 'boolean',
							default: true,
						},
						{
							displayName: 'Advanced Option',
							name: 'advancedOption',
							type: 'string',
							default: '',
							displayOptions: {
								show: {
									someOtherField: ['value'],
								},
							},
						},
					],
				},
			};

			// Hook 2: Without options
			const mockHookWithoutOptions = {
				hookDescription: {
					name: 'credentials.apiKey',
					displayName: 'API Key',
					options: [],
				},
			};

			mockExecutionContextHookRegistry.getHookForTriggerType.mockReturnValue([
				mockHookWithOptions,
				mockHookWithoutOptions,
			]);

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectContextEstablishmentHooks();

			// Verify three properties are injected
			expect(triggerNode.properties).toHaveLength(3);
			expect(triggerNode.properties[0].name).toBe('executionsHooksVersion');
			expect(triggerNode.properties[0].type).toBe('hidden');
			expect(triggerNode.properties[1].name).toBe('contextEstablishmentHooks');
			expect(triggerNode.properties[1].type).toBe('fixedCollection');
			expect(triggerNode.properties[2].name).toBe('contextHooksNotice');
			expect(triggerNode.properties[2].type).toBe('notice');

			// Verify the hook collection structure
			const hookProperty = triggerNode.properties[1];
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const hookValues = (hookProperty as any).options?.[0]?.values as INodeProperties[];

			// Should have: hookName selector + 2 options from first hook = 3 values
			expect(hookValues).toHaveLength(3);

			// Verify hookName selector with both hook options
			expect(hookValues[0].name).toBe('hookName');
			expect(hookValues[0].type).toBe('options');
			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			const hookNameOptions = (hookValues[0] as any).options;
			expect(hookNameOptions).toHaveLength(2);
			expect(hookNameOptions[0].value).toBe('credentials.bearerToken');
			expect(hookNameOptions[1].value).toBe('credentials.apiKey');

			// Verify first option has display condition
			expect(hookValues[1].name).toBe('removeFromItem');
			expect(hookValues[1].displayOptions).toEqual({
				show: {
					hookName: ['credentials.bearerToken'],
				},
			});

			// Verify second option merges existing displayOptions with hookName
			expect(hookValues[2].name).toBe('advancedOption');
			expect(hookValues[2].displayOptions).toEqual({
				show: {
					someOtherField: ['value'],
					hookName: ['credentials.bearerToken'],
				},
			});
		});
	});

	describe('injectCustomApiCallOptions', () => {
		let instance: LoadNodesAndCredentials;

		const makeNode = (credentialName: string): INodeTypeDescription => ({
			name: 'n8n-nodes-base.test',
			displayName: 'Test',
			group: ['transform'],
			description: 'Test node',
			version: 1,
			defaults: {},
			inputs: [],
			outputs: ['main'],
			properties: [
				{
					displayName: 'Resource',
					name: 'resource',
					type: 'options',
					options: [{ name: 'Page', value: 'page' }],
					default: 'page',
				},
			],
			credentials: [{ name: credentialName }],
		});

		const makeCredential = (name: string, extendsTypes?: string[]): ICredentialType => ({
			name,
			displayName: name,
			properties: [],
			...(extendsTypes ? { extends: extendsTypes } : {}),
		});

		const injectedOption = { name: CUSTOM_API_CALL_NAME, value: CUSTOM_API_CALL_KEY };

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
		});

		it('should inject the option when a credential extends a base OAuth type directly', () => {
			const node = makeNode('slackOAuth2Api');
			instance.types.nodes = [node];
			instance.types.credentials = [makeCredential('slackOAuth2Api', ['oAuth2Api'])];

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectCustomApiCallOptions();

			expect(node.properties[0].options).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
		});

		it('should inject the option when a credential reaches a base OAuth type through an intermediate', () => {
			const node = makeNode('confluenceCloudOAuth2Api');
			instance.types.nodes = [node];
			instance.types.credentials = [
				makeCredential('confluenceCloudOAuth2Api', ['atlassianOAuth2Api']),
				makeCredential('atlassianOAuth2Api', ['oAuth2Api']),
			];

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectCustomApiCallOptions();

			expect(node.properties[0].options).toEqual([{ name: 'Page', value: 'page' }, injectedOption]);
		});

		it('should not inject the option when the extends chain never reaches a base OAuth type', () => {
			const node = makeNode('someApi');
			instance.types.nodes = [node];
			instance.types.credentials = [
				makeCredential('someApi', ['intermediateApi']),
				makeCredential('intermediateApi'),
			];

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectCustomApiCallOptions();

			expect(node.properties[0].options).toEqual([{ name: 'Page', value: 'page' }]);
		});

		it('should not loop on a cyclic extends chain', () => {
			const node = makeNode('cyclicApi');
			instance.types.nodes = [node];
			instance.types.credentials = [
				makeCredential('cyclicApi', ['otherCyclicApi']),
				makeCredential('otherCyclicApi', ['cyclicApi']),
			];

			// eslint-disable-next-line @typescript-eslint/no-explicit-any
			(instance as any).injectCustomApiCallOptions();

			expect(node.properties[0].options).toEqual([{ name: 'Page', value: 'page' }]);
		});
	});

	describe('setupHotReload', () => {
		let instance: LoadNodesAndCredentials;

		const mockLoader = mock<DirectoryLoader>({
			packageName: CUSTOM_NODES_PACKAGE_NAME,
			directory: '/some/custom/path',
			isLazyLoaded: false,
			reset: vi.fn(),
			loadAll: vi.fn(),
		} as never);
		Object.setPrototypeOf(mockLoader, DirectoryLoader.prototype);

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.loaders = { CUSTOM: mockLoader };

			// Allow access to directory
			(fs.access as Mock).mockResolvedValue(undefined);

			// Simulate custom node dir structure
			(fs.readdir as Mock).mockResolvedValue([
				{ name: 'test-node', isDirectory: () => true, isSymbolicLink: () => false },
			]);

			// Simulate symlink resolution
			(fs.realpath as Mock).mockResolvedValue('/resolved/test-node');
		});

		afterEach(() => {
			vi.clearAllMocks();
		});

		it('should subscribe to file changes and reload on changes', async () => {
			const postProcessSpy = vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);
			const subscribe = vi.mocked(watcher.subscribe);

			await instance.setupHotReload();

			expect(subscribe).toHaveBeenCalledTimes(2);
			expect(subscribe).toHaveBeenCalledWith('/some/custom/path', expect.any(Function), {
				ignore: ['**/node_modules/**/node_modules/**'],
			});
			expect(subscribe).toHaveBeenCalledWith('/resolved/test-node', expect.any(Function), {
				ignore: ['**/node_modules/**/node_modules/**'],
			});

			const [watchPath, onFileUpdate] = subscribe.mock.calls[0];

			expect(watchPath).toBe('/some/custom/path');

			// Simulate file change
			const fakeModule = '/some/custom/path/some-module.js';
			require.cache[fakeModule] = mock<NodeJS.Module>({ filename: fakeModule });
			await onFileUpdate(null, [{ type: 'update', path: fakeModule }]);

			expect(require.cache[fakeModule]).toBeUndefined(); // cache should be cleared
			expect(mockLoader.reset).toHaveBeenCalled();
			expect(mockLoader.loadAll).toHaveBeenCalled();
			expect(postProcessSpy).toHaveBeenCalled();
		});

		it('should serialize a watcher reload against a concurrent endpoint reload', async () => {
			vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			let active = 0;
			let maxActive = 0;
			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/some/custom/path',
				isLazyLoaded: false,
				reset: vi.fn(),
				loadAll: vi.fn(async () => {
					active++;
					maxActive = Math.max(maxActive, active);
					await new Promise((resolve) => setTimeout(resolve, 5));
					active--;
				}),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await instance.setupHotReload();
			const [, onFileUpdate] = vi.mocked(watcher.subscribe).mock.calls[0];

			// Both fire on the same save with `pnpm dev:be` + `n8n-node dev`.
			await Promise.all([
				onFileUpdate(null, [{ type: 'update', path: '/some/custom/path/X.node.js' }]),
				instance.reloadCustomNodes(),
			]);

			expect(customLoader.loadAll).toHaveBeenCalledTimes(2);
			expect(maxActive).toBe(1);
		});

		it('should not reject into the watcher callback when a reload fails', async () => {
			vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/some/custom/path',
				isLazyLoaded: false,
				reset: vi.fn(),
				loadAll: vi.fn().mockRejectedValue(new Error('broken node constructor')),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await instance.setupHotReload();
			const [, onFileUpdate] = vi.mocked(watcher.subscribe).mock.calls[0];

			await expect(
				onFileUpdate(null, [{ type: 'update', path: '/some/custom/path/X.node.js' }]),
			).resolves.not.toThrow();
		});
	});

	describe('reloadCustomNodes', () => {
		it('should reload only custom-directory loaders', async () => {
			const instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			const postProcessSpy = vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/home/node/.n8n/custom',
				reset: vi.fn(),
				loadAll: vi.fn(),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);

			const baseLoader = mock<DirectoryLoader>({
				packageName: 'n8n-nodes-base',
				directory: '/app/nodes-base',
				reset: vi.fn(),
				loadAll: vi.fn(),
			} as never);
			Object.setPrototypeOf(baseLoader, DirectoryLoader.prototype);

			instance.loaders = { CUSTOM: customLoader, 'n8n-nodes-base': baseLoader };

			await expect(instance.reloadCustomNodes()).resolves.toEqual([CUSTOM_NODES_PACKAGE_NAME]);

			// reset() drops the require cache for the loader's own files — covered by
			// DirectoryLoader's own tests, since `reset` is mocked out here.
			expect(customLoader.reset).toHaveBeenCalled();
			expect(customLoader.loadAll).toHaveBeenCalled();
			expect(baseLoader.reset).not.toHaveBeenCalled();
			expect(postProcessSpy).toHaveBeenCalled();
		});

		it('should throw a UserError when a loader fails, so the endpoint reports failure', async () => {
			const instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/home/node/.n8n/custom',
				reset: vi.fn(),
				loadAll: vi.fn().mockRejectedValue(new Error('broken node constructor')),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await expect(instance.reloadCustomNodes()).rejects.toThrow(UserError);
			await expect(instance.reloadCustomNodes()).rejects.toThrow(
				`Hot reload failed for ${CUSTOM_NODES_PACKAGE_NAME}`,
			);
		});

		it('should keep serializing after a failed reload', async () => {
			const instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/home/node/.n8n/custom',
				reset: vi.fn(),
				loadAll: vi.fn().mockRejectedValueOnce(new Error('broken')).mockResolvedValue(undefined),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await expect(instance.reloadCustomNodes()).rejects.toThrow(UserError);
			await expect(instance.reloadCustomNodes()).resolves.toEqual([CUSTOM_NODES_PACKAGE_NAME]);
		});

		it('should serialize concurrent reloads instead of interleaving them', async () => {
			const instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			vi.spyOn(instance, 'postProcessLoaders').mockResolvedValue(undefined);

			let active = 0;
			let maxActive = 0;
			const customLoader = mock<CustomDirectoryLoader>({
				packageName: CUSTOM_NODES_PACKAGE_NAME,
				directory: '/home/node/.n8n/custom',
				reset: vi.fn(),
				loadAll: vi.fn(async () => {
					active++;
					maxActive = Math.max(maxActive, active);
					await new Promise((resolve) => setTimeout(resolve, 5));
					active--;
				}),
			} as never);
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await Promise.all([
				instance.reloadCustomNodes(),
				instance.reloadCustomNodes(),
				instance.reloadCustomNodes(),
			]);

			expect(customLoader.loadAll).toHaveBeenCalledTimes(3);
			expect(maxActive).toBe(1);
		});
	});

	describe('postProcessLoaders', () => {
		let instance: LoadNodesAndCredentials;
		let createAiTools: Mock;
		let createHitlTools: Mock;

		beforeEach(async () => {
			// Import the mocked functions
			const toolGeneration = await import('@/tool-generation/index.js');
			createAiTools = toolGeneration.createAiTools as Mock;
			createHitlTools = toolGeneration.createHitlTools as Mock;

			// Clear mock calls before each test
			createAiTools.mockClear();
			createHitlTools.mockClear();

			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.excludeNodes = [];
		});

		it('should keep types in memory after post-processing for post-processors to read', async () => {
			const mockLoader = mock<DirectoryLoader>({
				packageName: 'test-package',
				directory: '/test/dir',
				known: { nodes: {}, credentials: {} },
				types: {
					nodes: [{ name: 'TestNode', displayName: 'Test' } as never],
					credentials: [],
				},
				credentialTypes: {},
				isLazyLoaded: false,
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
			} as never);

			instance.loaders = { 'test-package': mockLoader };

			await instance.postProcessLoaders();

			expect(instance.types.nodes).toHaveLength(1);
			expect(instance.types.nodes[0].name).toBe('test-package.TestNode');
		});

		it('should call createAiTools and createHitlTools', async () => {
			// Setup a mock loader
			const mockLoader = mock<DirectoryLoader>({
				packageName: 'test-package',
				directory: '/test/dir',
				known: { nodes: {}, credentials: {} },
				types: { nodes: [], credentials: [] },
				credentialTypes: {},
				isLazyLoaded: false,
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
			} as never);

			instance.loaders = { 'test-package': mockLoader };

			await instance.postProcessLoaders();

			// Verify both are called
			expect(createAiTools).toHaveBeenCalledTimes(1);
			expect(createHitlTools).toHaveBeenCalledTimes(1);

			// Verify they are called with the same arguments structure
			const expectedKnown = expect.objectContaining({
				nodes: expect.any(Object),
				credentials: expect.any(Object),
			});
			expect(createAiTools).toHaveBeenCalledWith(instance.types, expectedKnown);
			expect(createHitlTools).toHaveBeenCalledWith(instance.types, expectedKnown);
		});

		it('should drop generated tool types that NODES_EXCLUDE lists', async () => {
			createAiTools.mockImplementationOnce(
				(types: { nodes: INodeTypeDescription[] }, known: KnownNodesAndCredentials) => {
					for (const name of ['test-package.testNodeTool', 'test-package.otherNodeTool']) {
						types.nodes.push({ name } as INodeTypeDescription);
						known.nodes[name] = { className: 'TestNode', sourcePath: 'Test.node.js' };
					}
					known.credentials.testApi = {
						className: 'TestApi',
						sourcePath: 'TestApi.credentials.js',
						supportedNodes: [
							'test-package.testNode',
							'test-package.testNodeTool',
							'test-package.otherNodeTool',
						],
					};
				},
			);
			instance.excludeNodes = ['test-package.testNodeTool'];
			instance.loaders = {
				'test-package': mock<NodeLoader>({
					packageName: 'test-package',
					known: {
						nodes: { testNode: { className: 'TestNode', sourcePath: 'Test.node.js' } },
						credentials: {},
					},
					types: { nodes: [{ name: 'testNode' }], credentials: [] },
					ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
				}),
			};

			await instance.postProcessLoaders();

			expect(instance.types.nodes.map(({ name }) => name)).toEqual([
				'test-package.testNode',
				'test-package.otherNodeTool',
			]);
			expect(Object.keys(instance.knownNodes)).toEqual([
				'test-package.testNode',
				'test-package.otherNodeTool',
			]);
			expect(instance.knownCredentials.testApi.supportedNodes).toEqual([
				'test-package.testNode',
				'test-package.otherNodeTool',
			]);
		});

		it.each([
			['excluded', []],
			['blocked', ['test-package.testNode', 'test-package.testNodeTool']],
		] as const)(
			'keeps a %s node and its tool variant out of the node panel',
			async (mode, hiddenNames) => {
				const softExclude = new NodeSoftExcludeService(mock(), new NodesConfig());
				softExclude.registerSource({
					id: 'test',
					load: async () => [
						{ nodeType: 'test-package.testNode', mode, reason: { message: 'Deprecated' } },
					],
				});
				await softExclude.load();
				instance = new LoadNodesAndCredentials(
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					softExclude,
				);
				instance.excludeNodes = [];
				createAiTools.mockImplementationOnce((types: { nodes: INodeTypeDescription[] }) => {
					types.nodes.push({
						name: 'test-package.testNodeTool',
						version: 1,
					} as INodeTypeDescription);
				});
				instance.loaders = {
					'test-package': mock<NodeLoader>({
						packageName: 'test-package',
						known: { nodes: {}, credentials: {} },
						types: {
							nodes: [
								{ name: 'testNode', version: 1 },
								{ name: 'otherNode', version: 1 },
							],
							credentials: [],
						},
						ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
					}),
				};

				await instance.postProcessLoaders();

				const listed = instance.types.nodes.map(({ name, hidden, deprecated }) => ({
					name,
					hidden: hidden === true,
					deprecated: deprecated === true,
				}));
				expect(listed).toEqual(
					expect.arrayContaining([
						...hiddenNames.map((name) => ({ name, hidden: true, deprecated: true })),
						{ name: 'test-package.otherNode', hidden: false, deprecated: false },
					]),
				);
				expect(listed).toHaveLength(hiddenNames.length + 1);
			},
		);

		it('marks the generated tool variant of a version that N8N_DEPRECATED_NODE_VERSIONS lists', async () => {
			const nodesConfig = new NodesConfig();
			nodesConfig.deprecatedNodeVersions = ['test-package.testNode@1'];
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), nodesConfig),
			);
			instance.excludeNodes = [];
			const actual = await vi.importActual<typeof import('@/tool-generation')>('@/tool-generation');
			createAiTools.mockImplementationOnce(actual.createAiTools);
			// A plain object: `mock()` adds a `toJSON` to nested objects, which breaks the deep copy.
			instance.loaders = {
				'test-package': {
					packageName: 'test-package',
					known: { nodes: {}, credentials: {} },
					types: {
						nodes: [
							{
								name: 'testNode',
								displayName: 'Test Node',
								group: ['input'],
								description: 'A test node',
								usableAsTool: true,
								properties: [],
								version: [1, 2],
							},
						],
						credentials: [],
					},
					ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
				} as unknown as NodeLoader,
			};

			await instance.postProcessLoaders();

			const tools = instance.types.nodes
				.filter(({ name }) => name === 'test-package.testNodeTool')
				.map(({ version, deprecated }) => ({ version, deprecated }));
			expect(tools).toEqual([{ version: [2] }, { version: [1], deprecated: true }]);
		});

		it('lists the nodes of a custom extension as supported nodes of its credential', async () => {
			const customLoader = mock<CustomDirectoryLoader>({
				packageName: 'CUSTOM',
				directory: '/custom',
				known: {
					nodes: { gatewayChatModel: { className: 'GatewayChatModel', sourcePath: 'a.node.js' } },
					credentials: {
						gatewayApi: {
							className: 'GatewayApi',
							sourcePath: 'a.credentials.js',
							supportedNodes: ['gatewayChatModel'],
						},
					},
				},
				types: { nodes: [{ name: 'gatewayChatModel' }], credentials: [] },
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
			});
			Object.setPrototypeOf(customLoader, CustomDirectoryLoader.prototype);
			instance.loaders = { CUSTOM: customLoader };

			await instance.postProcessLoaders();

			expect(instance.knownCredentials.gatewayApi.supportedNodes).toEqual([
				'CUSTOM.gatewayChatModel',
			]);
		});

		describe('atomic registry swap (known, loaded, types)', () => {
			const createLoader = () =>
				mock<NodeLoader>({
					packageName: 'testPackage',
					known: {
						nodes: { TestNode: { className: 'TestNode', sourcePath: 'Test.node.js' } },
						credentials: {},
					},
					types: { nodes: [{ name: 'TestNode' }], credentials: [] },
					ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
				});

			it('should keep serving the previous registry while a loader reloads its types', async () => {
				const loader = createLoader();
				instance.loaders = { testPackage: loader };
				await instance.postProcessLoaders();

				// ensureTypesLoaded reloads from disk, so the registry is observed from inside it
				let isKnownDuringReload: boolean | undefined;
				// eslint-disable-next-line @typescript-eslint/require-await
				(loader.ensureTypesLoaded as Mock).mockImplementation(async () => {
					isKnownDuringReload = instance.isKnownNode('testPackage.TestNode');
				});

				await instance.postProcessLoaders();

				expect(isKnownDuringReload).toBe(true);
				expect(instance.types.nodes).toHaveLength(1);
			});

			it('should leave the previous registry intact when a loader fails to reload', async () => {
				const loader = createLoader();
				instance.loaders = { testPackage: loader };
				await instance.postProcessLoaders();

				(loader.ensureTypesLoaded as Mock).mockRejectedValue(new Error('reload failed'));

				await expect(instance.postProcessLoaders()).rejects.toThrow('reload failed');
				expect(instance.isKnownNode('testPackage.TestNode')).toBe(true);
				expect(instance.types.nodes).toHaveLength(1);
			});
		});
	});

	describe('credential domain restriction fields', () => {
		const createCredentialLoader = (credentialType: ICredentialType) =>
			mock<NodeLoader>({
				packageName: 'test-package',
				known: {
					nodes: {},
					credentials: {
						[credentialType.name]: {
							className: 'TestApi',
							sourcePath: 'TestApi.credentials.js',
							supportedNodes: [],
						},
					},
				},
				types: { nodes: [], credentials: [] },
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
				getCredential: vi.fn().mockReturnValue({
					type: credentialType,
					sourcePath: 'TestApi.credentials.js',
				}),
			});

		let instance: LoadNodesAndCredentials;

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.excludeNodes = [];
		});

		it('should not load credential classes when post-processing loaders', async () => {
			const loader = createCredentialLoader({
				name: 'testApi',
				displayName: 'Test API',
				properties: [],
				authenticate: { type: 'generic', properties: {} },
			});
			instance.loaders = { 'test-package': loader };

			await instance.postProcessLoaders();

			expect(loader.getCredential).not.toHaveBeenCalled();
		});

		it('should add domain restriction fields when a credential is accessed', () => {
			instance.loaders = {
				'test-package': createCredentialLoader({
					name: 'testApi',
					displayName: 'Test API',
					properties: [{ displayName: 'API Key', name: 'apiKey', type: 'string', default: '' }],
					authenticate: { type: 'generic', properties: {} },
				}),
			};

			const names = instance.getCredential('testApi').type.properties.map(({ name }) => name);

			expect(names).toContain('apiKey');
			expect(names).toContain('allowedHttpRequestDomains');
		});

		it('should add domain restriction fields only once across repeated access', () => {
			instance.loaders = {
				'test-package': createCredentialLoader({
					name: 'testApi',
					displayName: 'Test API',
					properties: [],
					authenticate: { type: 'generic', properties: {} },
				}),
			};

			instance.getCredential('testApi');
			const { properties } = instance.getCredential('testApi').type;

			expect(properties.filter(({ name }) => name === 'allowedHttpRequestDomains')).toHaveLength(1);
		});
	});

	describe('collectTypes', () => {
		let instance: LoadNodesAndCredentials;

		beforeEach(() => {
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.excludeNodes = [];
		});

		it('should return a snapshot of types with package-namespaced node names', async () => {
			const mockLoader = mock<DirectoryLoader>({
				packageName: 'n8n-nodes-base',
				directory: '/test/dir',
				known: { nodes: {}, credentials: {} },
				types: {
					nodes: [{ name: 'httpRequest', displayName: 'HTTP Request' } as never],
					credentials: [{ name: 'httpBasicAuth', displayName: 'HTTP Basic Auth' }],
				},
				credentialTypes: {},
				isLazyLoaded: false,
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
			} as never);

			instance.loaders = { 'n8n-nodes-base': mockLoader };

			const types = await instance.collectTypes();

			expect(types.nodes).toHaveLength(1);
			expect(types.nodes[0].name).toBe('n8n-nodes-base.httpRequest');
			expect(types.nodes[0].displayName).toBe('HTTP Request');
			expect(types.credentials).toHaveLength(1);
		});

		it('should release loader types after collecting', async () => {
			const mockLoader = mock<DirectoryLoader>({
				packageName: 'test-package',
				directory: '/test/dir',
				known: { nodes: {}, credentials: {} },
				types: {
					nodes: [{ name: 'TestNode', displayName: 'Test' } as never],
					credentials: [],
				},
				credentialTypes: {},
				isLazyLoaded: false,
				ensureTypesLoaded: vi.fn().mockResolvedValue(undefined),
			} as never);

			instance.loaders = { 'test-package': mockLoader };

			await instance.collectTypes();

			expect(mockLoader.releaseTypes).toHaveBeenCalled();
		});
	});

	describe('concurrent rebuilds', () => {
		class TwoStepLoader extends DirectoryLoader {
			packageName = 'testPackage';

			betweenSteps = async () => await new Promise<void>((resolve) => setImmediate(resolve));

			override async loadAll() {
				this.types.nodes = [
					{ name: 'testNode', properties: [] } as unknown as INodeTypeDescription,
				];
				await this.betweenSteps();
				this.types.credentials = [
					{ name: 'testApi', properties: [] } as unknown as ICredentialType,
				];
			}
		}

		let instance: LoadNodesAndCredentials;
		let loader: TwoStepLoader;
		let snapshots: Array<{ nodes: number; credentials: number }>;

		const fullSnapshot = { nodes: 1, credentials: 1 };

		beforeEach(() => {
			Container.set(Logger, mock<Logger>());
			instance = new LoadNodesAndCredentials(
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.excludeNodes = [];
			loader = new TwoStepLoader('/test/two-step');
			instance.loaders = { testPackage: loader };

			snapshots = [];
			instance.addPostProcessor(async () => {
				snapshots.push({
					nodes: instance.types.nodes.length,
					credentials: instance.types.credentials.length,
				});
			});

			instance.releaseTypes();
		});

		it('should give each concurrent rebuild the full set of types', async () => {
			await Promise.all([instance.postProcessLoaders(), instance.postProcessLoaders()]);

			expect(snapshots).toEqual([fullSnapshot, fullSnapshot]);
		});

		it('should keep the full set of types when types are released during a rebuild', async () => {
			loader.betweenSteps = async () => instance.releaseTypes();

			await instance.postProcessLoaders();

			expect(snapshots).toEqual([fullSnapshot]);
		});

		it('should not deadlock when a post-processor calls collectTypes() during a rebuild', async () => {
			instance.addPostProcessor(async () => {
				await instance.collectTypes();
			});

			const types = await instance.collectTypes();

			expect(types.nodes).toHaveLength(1);
			expect(types.credentials).toHaveLength(1);
		});
	});

	describe('credential type conflicts', () => {
		const createLoader = (packageName: string, credentialTypes: string[]) =>
			mock<NodeLoader>({
				packageName,
				known: {
					nodes: {},
					credentials: Object.fromEntries(
						credentialTypes.map((name) => [
							name,
							{ className: name, sourcePath: `${name}.credentials.js` },
						]),
					),
				},
			});

		let instance: LoadNodesAndCredentials;
		let logger: ReturnType<typeof mock<Logger>>;

		beforeEach(() => {
			logger = mock<Logger>();
			instance = new LoadNodesAndCredentials(
				logger,
				mock(),
				mock(),
				mock(),
				mock(),
				mock(),
				new NodeSoftExcludeService(mock(), new NodesConfig()),
			);
			instance.loaders = {
				'n8n-nodes-base': createLoader('n8n-nodes-base', ['awsAssumeRole', 'slackApi']),
			};
		});

		describe('when conflicts are only logged', () => {
			it('should not throw, so a package that is already installed keeps loading', () => {
				const loader = createLoader('community-package', ['awsAssumeRole', 'uniqueApi']);

				expect(() => instance['assertNoCredentialTypeConflicts'](loader, false)).not.toThrow();
			});

			it('should log a warning that names the conflicting types and their owners', () => {
				const loader = createLoader('community-package', ['awsAssumeRole', 'uniqueApi']);

				instance['assertNoCredentialTypeConflicts'](loader, false);

				expect(logger.warn).toHaveBeenCalledTimes(1);
				expect(logger.warn).toHaveBeenCalledWith(
					expect.stringContaining('"awsAssumeRole" (provided by "n8n-nodes-base")'),
				);
				expect(logger.warn).toHaveBeenCalledWith(expect.not.stringContaining('uniqueApi'));
			});

			it('should not log a warning for a package with unique credential types', () => {
				instance['assertNoCredentialTypeConflicts'](
					createLoader('community-package', ['uniqueApi']),
					false,
				);

				expect(logger.warn).not.toHaveBeenCalled();
			});
		});

		it('should reject a package that reuses the credential type of a loaded package', () => {
			const loader = createLoader('community-package', ['awsAssumeRole', 'uniqueApi']);

			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
				CredentialTypeConflictError,
			);
			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
				'"awsAssumeRole" (provided by "n8n-nodes-base")',
			);
		});

		it('should report every conflicting credential type', () => {
			const loader = createLoader('community-package', ['awsAssumeRole', 'slackApi']);

			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
				/"awsAssumeRole".*"slackApi"/,
			);
		});

		it('should accept a package with unique credential types', () => {
			const loader = createLoader('community-package', ['uniqueApi']);

			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).not.toThrow();
		});

		it('should not treat inherited object keys as credential types', () => {
			const loader = createLoader('community-package', ['constructor', 'toString']);

			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).not.toThrow();
		});

		it('should ignore the loader itself, so a reload of the same package is accepted', () => {
			const loader = createLoader('n8n-nodes-base', ['awsAssumeRole']);

			expect(() => instance['assertNoCredentialTypeConflicts'](loader)).not.toThrow();
		});

		describe('allowed credential type overrides', () => {
			const BRAVE_PACKAGE = '@brave/n8n-nodes-brave-search';

			beforeEach(() => {
				instance.loaders['@n8n/n8n-nodes-langchain'] = createLoader('@n8n/n8n-nodes-langchain', [
					'braveSearchApi',
				]);
			});

			it('should accept the Brave Search package although it reuses the built-in braveSearchApi', () => {
				const loader = createLoader(BRAVE_PACKAGE, ['braveSearchApi']);

				expect(() => instance['assertNoCredentialTypeConflicts'](loader)).not.toThrow();
			});

			it('should not log a warning for an allowed override', () => {
				instance['assertNoCredentialTypeConflicts'](
					createLoader(BRAVE_PACKAGE, ['braveSearchApi']),
					false,
				);

				expect(logger.warn).not.toHaveBeenCalled();
			});

			it('should reject another package that reuses braveSearchApi', () => {
				const loader = createLoader('community-package', ['braveSearchApi']);

				expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
					'"braveSearchApi" (provided by "@n8n/n8n-nodes-langchain")',
				);
			});

			it('should reject the Brave Search package when another package owns braveSearchApi', () => {
				instance.loaders = {
					'community-package': createLoader('community-package', ['braveSearchApi']),
				};
				const loader = createLoader(BRAVE_PACKAGE, ['braveSearchApi']);

				expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
					'"braveSearchApi" (provided by "community-package")',
				);
			});

			it('should reject the Brave Search package when core and another package own braveSearchApi', () => {
				instance.loaders['community-package'] = createLoader('community-package', [
					'braveSearchApi',
				]);
				const loader = createLoader(BRAVE_PACKAGE, ['braveSearchApi']);

				expect(() => instance['assertNoCredentialTypeConflicts'](loader)).toThrow(
					'"braveSearchApi" (provided by "community-package")',
				);
			});

			it('should still reject the other conflicting credential types of the Brave Search package', () => {
				const loader = createLoader(BRAVE_PACKAGE, ['braveSearchApi', 'slackApi']);

				const error = (() => {
					try {
						instance['assertNoCredentialTypeConflicts'](loader);
					} catch (e) {
						return e as Error;
					}
					return undefined;
				})();

				expect(error).toBeInstanceOf(CredentialTypeConflictError);
				expect(error?.message).toContain('"slackApi"');
				expect(error?.message).not.toContain('braveSearchApi');
			});
		});

		describe('runDirectoryLoader', () => {
			const conflictingLoaderClass = () => {
				const conflicting = createLoader('community-package', ['awsAssumeRole']);
				conflicting.loadAll.mockResolvedValue(undefined);
				return class {
					constructor() {
						return conflicting;
					}
				} as never;
			};

			it('should reject a conflicting loader without registering it', async () => {
				await expect(
					instance['runDirectoryLoader'](conflictingLoaderClass(), '/downloads/community-package', {
						credentialTypeConflicts: 'reject',
					}),
				).rejects.toThrow(CredentialTypeConflictError);

				expect(instance.loaders).not.toHaveProperty('community-package');
			});

			it('should register a conflicting loader and log a warning in warn mode', async () => {
				await instance['runDirectoryLoader'](
					conflictingLoaderClass(),
					'/downloads/community-package',
					{ credentialTypeConflicts: 'warn' },
				);

				expect(instance.loaders).toHaveProperty('community-package');
				expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('awsAssumeRole'));
			});

			it('should register a conflicting loader without a check when no mode is set', async () => {
				await instance['runDirectoryLoader'](
					conflictingLoaderClass(),
					'/downloads/community-package',
				);

				expect(instance.loaders).toHaveProperty('community-package');
				expect(logger.warn).not.toHaveBeenCalled();
			});
		});

		describe('loadPackage', () => {
			let runDirectoryLoader: Mock;

			beforeEach(() => {
				instance = new LoadNodesAndCredentials(
					logger,
					mock(),
					mock({ nodesDownloadDir: '/downloads' }),
					mock(),
					mock(),
					mock(),
					new NodeSoftExcludeService(mock(), new NodesConfig()),
				);
				runDirectoryLoader = vi.fn().mockResolvedValue(mock());
				instance['runDirectoryLoader'] = runDirectoryLoader;
			});

			it('should only warn on conflicts by default, so installed packages keep loading', async () => {
				await instance.loadPackage('community-package');

				expect(runDirectoryLoader).toHaveBeenCalledWith(
					expect.anything(),
					join('/downloads', 'node_modules', 'community-package'),
					{ credentialTypeConflicts: 'warn' },
				);
			});

			it('should reject conflicts when the caller asks for it', async () => {
				await instance.loadPackage('community-package', { rejectCredentialTypeConflicts: true });

				expect(runDirectoryLoader).toHaveBeenCalledWith(expect.anything(), expect.any(String), {
					credentialTypeConflicts: 'reject',
				});
			});
		});
	});
});
