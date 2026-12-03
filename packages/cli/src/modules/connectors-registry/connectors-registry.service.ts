import { Logger } from '@n8n/backend-common';
import { OutboundHttp } from '@n8n/backend-network';
import { PushProxy } from '@n8n/backend-services';
import {
	fetchRegistry,
	mergeRegistryLayers,
	resolveRegistryUrl,
	type FetchedRegistry,
	type FetchFn,
	type RegistryLayer,
	type ResolvedIntegration,
} from '@n8n/connectors-manifest';
import { OnShutdown } from '@n8n/decorators';
import { Service } from '@n8n/di';
import { ensureError } from '@n8n/utils/errors/ensure-error';
import { InstanceSettings } from 'n8n-core';

import { LoadNodesAndCredentials } from '@/load-nodes-and-credentials';

import { CONNECTORS_PACKAGE_NAME, type ConnectorsIntegration } from './connectors-node-transform';
import { ConnectorsRegistryNodeLoader } from './connectors-registry-node-loader';
import { ConnectorsRegistryConfig } from './connectors-registry.config';

@Service()
export class ConnectorsRegistryService {
	/** The last registry that each endpoint returned. Kept when a later fetch fails. */
	private readonly fetched = new Map<string, FetchedRegistry>();

	private refreshTimer: NodeJS.Timeout | undefined;

	private lastSnapshot: string | undefined;

	constructor(
		private readonly logger: Logger,
		private readonly config: ConnectorsRegistryConfig,
		private readonly loadNodesAndCredentials: LoadNodesAndCredentials,
		private readonly outboundHttp: OutboundHttp,
		private readonly push: PushProxy,
		private readonly instanceSettings: InstanceSettings,
	) {
		this.logger = logger.scoped('connectors-registry');
	}

	get endpointUrls(): string[] {
		return this.config.urls.map((url) => url.trim()).filter(Boolean);
	}

	async init(): Promise<void> {
		await this.refresh();

		const intervalMs = this.config.refreshIntervalSeconds * 1000;
		if (intervalMs > 0) {
			// `refresh` logs its own errors.
			this.refreshTimer = setInterval(() => {
				this.refresh().catch(() => {});
			}, intervalMs);
			this.refreshTimer.unref();
		}
	}

	@OnShutdown()
	shutdown() {
		clearInterval(this.refreshTimer);
		this.refreshTimer = undefined;
	}

	/**
	 * Fetches every registry, merges them and reloads the generated node and credential
	 * types when the result changed. An unreachable registry keeps its last result.
	 */
	async refresh(): Promise<void> {
		try {
			const integrations = await this.loadIntegrations();
			const snapshot = JSON.stringify(integrations);
			if (snapshot === this.lastSnapshot) return;

			const isFirstLoad = this.lastSnapshot === undefined;
			this.lastSnapshot = snapshot;
			await this.reloadNodeTypes(integrations, !isFirstLoad);

			this.logger.info('Loaded n8n Connectors integrations', {
				integrations: integrations.map(({ manifest }) => manifest.slug),
			});
		} catch (error) {
			this.logger.warn('Failed to refresh the n8n Connectors registries', {
				error: ensureError(error),
			});
		}
	}

	private async loadIntegrations(): Promise<ConnectorsIntegration[]> {
		const urls = this.endpointUrls;
		const fetchFn = this.createFetch();

		await Promise.all(
			urls.map(async (url) => {
				try {
					const registry = await fetchRegistry(url, fetchFn);
					this.fetched.set(url, registry);
					for (const entryError of registry.errors) {
						this.logger.warn('Skipped an invalid n8n Connectors registry entry', {
							registry: url,
							slug: entryError.slug,
							reason: entryError.message,
						});
					}
				} catch (error) {
					this.logger.warn(
						`Could not load the n8n Connectors registry at ${url}. n8n keeps the integrations of the last successful load.`,
						{ error: ensureError(error) },
					);
				}
			}),
		);

		const layers: RegistryLayer[] = urls.flatMap((url, priority) => {
			const registry = this.fetched.get(url);
			if (!registry) return [];
			return [
				{ endpointId: url, endpointName: registry.index.name, priority, entries: registry.entries },
			];
		});

		const merged = mergeRegistryLayers(layers);
		for (const mergeError of merged.errors) {
			this.logger.warn('Skipped an n8n Connectors integration that failed to merge', {
				registry: mergeError.endpointId,
				slug: mergeError.slug,
				reason: mergeError.message,
			});
		}

		return merged.integrations.map(toConnectorsIntegration);
	}

	private createFetch(): FetchFn {
		// The registry URLs are set by the instance operator and usually point at a local service.
		const customFetch = this.outboundHttp
			.transport({ useDefaultSsrfPolicy: 'unsafe' })
			.asCustomFetch();
		const timeout = this.config.timeoutMs;
		return async (url) => await customFetch(url, { signal: AbortSignal.timeout(timeout) });
	}

	private async reloadNodeTypes(integrations: ConnectorsIntegration[], notify: boolean) {
		const loader = this.loadNodesAndCredentials.loaders[CONNECTORS_PACKAGE_NAME];
		if (!(loader instanceof ConnectorsRegistryNodeLoader)) {
			this.logger.warn('The n8n Connectors node loader is not registered');
			return;
		}

		loader.setIntegrations(integrations);
		await loader.loadAll();
		await this.loadNodesAndCredentials.postProcessLoaders();

		if (notify) {
			this.loadNodesAndCredentials.releaseTypes();
			if (this.instanceSettings.instanceType === 'main') {
				this.push.broadcast({ type: 'nodeDescriptionUpdated', data: {} });
			}
		}
	}
}

function toConnectorsIntegration(resolved: ResolvedIntegration): ConnectorsIntegration {
	const { manifest, source } = resolved;
	return {
		manifest,
		iconUrl: manifest.icon ? resolveRegistryUrl(source.endpointId, manifest.icon) : undefined,
	};
}
