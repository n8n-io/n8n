import { CommaSeparatedStringArray, Config, Env } from '@n8n/config';
import { z } from 'zod';

/** n8n Connectors registry settings. */
@Config
export class ConnectorsRegistryConfig {
	/**
	 * Comma-separated list of n8n Connectors registry URLs that n8n loads integration nodes and
	 * credential types from. List them from the lowest to the highest priority. A later registry
	 * overrides or patches the integrations of an earlier one. For example
	 * `http://localhost:5680/registry/n8n,https://registry.example.com/acme`.
	 */
	@Env('N8N_CONNECTORS_REGISTRY_URLS')
	urls: CommaSeparatedStringArray<string> = ['http://localhost:5680/registry/n8n'];

	/**
	 * How often n8n reloads the n8n Connectors registries, in seconds. Set to 0 to load them only
	 * at startup.
	 */
	@Env('N8N_CONNECTORS_REGISTRY_REFRESH_INTERVAL', z.number({ coerce: true }).int().min(0))
	refreshIntervalSeconds: number = 300;

	/** How long n8n waits for each n8n Connectors registry request, in milliseconds. */
	@Env('N8N_CONNECTORS_REGISTRY_TIMEOUT', z.number({ coerce: true }).int().min(1))
	timeoutMs: number = 10_000;
}
