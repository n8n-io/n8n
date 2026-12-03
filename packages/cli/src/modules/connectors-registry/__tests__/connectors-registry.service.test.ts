import type { Logger } from '@n8n/backend-common';
import type { HttpTransport, OutboundHttp } from '@n8n/backend-network';
import type { PushProxy } from '@n8n/backend-services';
import { sha256Hex } from '@n8n/connectors-manifest';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { CONNECTORS_PACKAGE_NAME } from '../connectors-node-transform';
import { ConnectorsRegistryNodeLoader } from '../connectors-registry-node-loader';
import type { ConnectorsRegistryConfig } from '../connectors-registry.config';
import { ConnectorsRegistryService } from '../connectors-registry.service';
import { loadGithubManifest } from './github-manifest';

const N8N_REGISTRY = 'http://localhost:5680/registry/n8n';
const ACME_REGISTRY = 'http://registry.acme.test/acme/';

type Files = Map<string, string>;

async function addRegistry(
	files: Files,
	endpoint: string,
	name: string,
	entries: Array<{ slug: string; kind: 'manifest' | 'overlay'; data: unknown }>,
) {
	const base = endpoint.endsWith('/') ? endpoint : `${endpoint}/`;
	const integrations = [];
	for (const entry of entries) {
		const text = JSON.stringify(entry.data);
		const path = `${entry.slug}.json`;
		files.set(`${base}${path}`, text);
		integrations.push({
			slug: entry.slug,
			version: '0.1.0',
			path,
			sha256: await sha256Hex(text),
			kind: entry.kind,
		});
	}
	files.set(`${base}index.json`, JSON.stringify({ protocolVersion: 1, name, integrations }));
}

describe('ConnectorsRegistryService', () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	const push = mock<PushProxy>();
	const instanceSettings = mock<InstanceSettings>({ instanceType: 'main' });
	let files: Files;
	let urls: string[];
	let loader: ConnectorsRegistryNodeLoader;
	let loadNodesAndCredentials: LoadNodesAndCredentials;
	let service: ConnectorsRegistryService;

	beforeEach(async () => {
		vi.clearAllMocks();
		logger.scoped.mockReturnValue(logger);
		files = new Map();
		urls = [N8N_REGISTRY];
		await addRegistry(files, N8N_REGISTRY, 'n8n', [
			{ slug: 'github', kind: 'manifest', data: loadGithubManifest() },
		]);

		const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = input instanceof Request ? input.url : input.toString();
			if (url.startsWith('http://down.test')) throw new Error('connect ECONNREFUSED');
			const text = files.get(url);
			return new Response(text ?? 'Not found', { status: text === undefined ? 404 : 200 });
		});
		const outboundHttp = mock<OutboundHttp>();
		outboundHttp.transport.mockReturnValue(mock<HttpTransport>({ asCustomFetch: () => fakeFetch }));

		loader = new ConnectorsRegistryNodeLoader(logger);
		loadNodesAndCredentials = mock<LoadNodesAndCredentials>();
		loadNodesAndCredentials.loaders = { [CONNECTORS_PACKAGE_NAME]: loader };
		const config = mock<ConnectorsRegistryConfig>({ refreshIntervalSeconds: 0, timeoutMs: 1000 });
		Object.defineProperty(config, 'urls', { get: () => urls });

		service = new ConnectorsRegistryService(
			logger,
			config,
			loadNodesAndCredentials,
			outboundHttp,
			push,
			instanceSettings,
		);
	});

	it('loads the integrations and registers the generated types', async () => {
		await service.init();

		expect(Object.keys(loader.known.nodes)).toEqual(['connectorsGithub']);
		expect(loader.getIntegrations()[0].iconUrl).toBe(`${N8N_REGISTRY}/github.svg`);
		expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalledTimes(1);
		expect(loadNodesAndCredentials.releaseTypes).not.toHaveBeenCalled();
		expect(push.broadcast).not.toHaveBeenCalled();
	});

	it('applies the registries from the lowest to the highest priority', async () => {
		urls = [N8N_REGISTRY, ACME_REGISTRY];
		await addRegistry(files, ACME_REGISTRY, 'acme', [
			{
				slug: 'github',
				kind: 'overlay',
				data: { slug: 'github', mode: 'patch', removeActions: ['create_issue'] },
			},
		]);

		await service.init();

		const [integration] = loader.getIntegrations();
		expect(integration.manifest.actions.map(({ name }) => name)).not.toContain('create_issue');
		expect(integration.iconUrl).toBe(`${N8N_REGISTRY}/github.svg`);
	});

	it('logs a warning and continues when a registry is unreachable', async () => {
		urls = ['http://down.test/registry', N8N_REGISTRY];

		await expect(service.init()).resolves.toBeUndefined();

		expect(Object.keys(loader.known.nodes)).toEqual(['connectorsGithub']);
		expect(logger.warn).toHaveBeenCalledWith(
			expect.stringContaining('http://down.test/registry'),
			expect.objectContaining({ error: expect.any(Error) }),
		);
	});

	it('keeps the last result of a registry that becomes unreachable', async () => {
		await service.init();
		files.clear();

		await service.refresh();

		expect(Object.keys(loader.known.nodes)).toEqual(['connectorsGithub']);
		expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalledTimes(1);
	});

	it('reloads the types and notifies the editors when the integrations change', async () => {
		await service.init();
		const manifest = loadGithubManifest();
		manifest.title = 'GitHub Enterprise';
		await addRegistry(files, N8N_REGISTRY, 'n8n', [
			{ slug: 'github', kind: 'manifest', data: manifest },
		]);

		await service.refresh();

		expect(loader.types.nodes[0].displayName).toBe('GitHub Enterprise (Connectors)');
		expect(loadNodesAndCredentials.postProcessLoaders).toHaveBeenCalledTimes(2);
		expect(loadNodesAndCredentials.releaseTypes).toHaveBeenCalledTimes(1);
		expect(push.broadcast).toHaveBeenCalledWith({ type: 'nodeDescriptionUpdated', data: {} });
	});
});
