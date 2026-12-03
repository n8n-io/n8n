import type { Logger } from '@n8n/backend-common';
import { UnrecognizedCredentialTypeError, UnrecognizedNodeTypeError } from 'n8n-core';
import type { INodeType } from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import { CONNECTORS_PACKAGE_NAME } from '../connectors-node-transform';
import { ConnectorsRegistryNodeLoader } from '../connectors-registry-node-loader';
import { loadGithubManifest } from './github-manifest';

describe('ConnectorsRegistryNodeLoader', () => {
	const logger = mock<Logger>();
	let loader: ConnectorsRegistryNodeLoader;

	beforeEach(() => {
		vi.clearAllMocks();
		loader = new ConnectorsRegistryNodeLoader(logger);
	});

	it('uses the Connectors package name', () => {
		expect(loader.packageName).toBe(CONNECTORS_PACKAGE_NAME);
	});

	it('loads nothing before the registries are fetched', async () => {
		await loader.loadAll();

		expect(loader.known).toEqual({ nodes: {}, credentials: {} });
		expect(loader.types).toEqual({ nodes: [], credentials: [] });
	});

	it('registers a node and its credential types for each integration', async () => {
		loader.setIntegrations([{ manifest: loadGithubManifest() }]);

		await loader.loadAll();

		expect(loader.known.nodes).toEqual({
			connectorsGithub: { className: 'ConnectorsNode', sourcePath: '' },
		});
		expect(loader.known.credentials).toEqual({
			connectorsGithubPatApi: {
				className: 'ConnectorsCredential',
				sourcePath: '',
				supportedNodes: ['connectorsGithub'],
			},
		});
		expect(loader.types.nodes.map(({ name }) => name)).toEqual(['connectorsGithub']);
		expect(loader.types.credentials.map(({ name }) => name)).toEqual(['connectorsGithubPatApi']);

		const node = loader.getNode('connectorsGithub').type as INodeType;
		expect(node.description.requestDefaults).toBeDefined();
		expect(node.execute).toBeUndefined();
		expect(loader.getCredential('connectorsGithubPatApi').type.displayName).toBe(
			'GitHub Personal access token (Connectors)',
		);
	});

	it('throws for unknown types', async () => {
		await loader.loadAll();

		expect(() => loader.getNode('connectorsGithub')).toThrow(UnrecognizedNodeTypeError);
		expect(() => loader.getCredential('connectorsGithubPatApi')).toThrow(
			UnrecognizedCredentialTypeError,
		);
	});

	it('rebuilds the types after they are released', async () => {
		loader.setIntegrations([{ manifest: loadGithubManifest() }]);
		await loader.loadAll();

		loader.releaseTypes();
		expect(loader.types.nodes).toEqual([]);
		expect(loader.getNode('connectorsGithub')).toBeDefined();

		await loader.ensureTypesLoaded();
		expect(loader.types.nodes).toHaveLength(1);
	});

	it('skips an integration that cannot be converted and keeps the others', async () => {
		const github = loadGithubManifest();
		github.actions[0].request.path = '/{{input.}}';
		const valid = loadGithubManifest();
		valid.slug = 'other';

		loader.setIntegrations([{ manifest: github }, { manifest: valid }]);
		await loader.loadAll();

		expect(Object.keys(loader.known.nodes)).toEqual(['connectorsOther']);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('"github"'),
			expect.objectContaining({ error: expect.any(Error) }),
		);
	});
});
