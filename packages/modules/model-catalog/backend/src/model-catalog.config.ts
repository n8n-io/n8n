import { CommaSeparatedStringArray, Config, Env } from '@n8n/config';

@Config
export class ModelCatalogConfig {
	/**
	 * Whether n8n downloads the model catalog, a list of AI models with their prices and
	 * capabilities, and checks for a new version about once an hour. Set to false on an instance
	 * without internet access. When turned off, features that use model data treat it as unknown.
	 */
	@Env('N8N_MODEL_CATALOG_ENABLED')
	enabled: boolean = true;

	/**
	 * Base URL of the model catalog. Change it only to use a mirror, for example on an instance
	 * that can't reach the internet. A mirror serves `v1/current` and the files under
	 * `v1/revisions/` at this URL.
	 */
	@Env('N8N_MODEL_CATALOG_URL')
	url: string = 'https://model-catalog.n8n.io';

	@Env('N8N_DISABLED_MODULES')
	private disabledModules: CommaSeparatedStringArray<string> = [];

	// Consumers can get the service from the container even when the module is off.
	sanitize() {
		if (this.disabledModules.includes('model-catalog')) this.enabled = false;
	}
}
