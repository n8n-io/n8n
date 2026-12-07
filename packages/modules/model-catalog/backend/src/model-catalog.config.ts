import { CommaSeparatedStringArray, Config, Env } from '@n8n/config';

@Config
export class ModelCatalogConfig {
	@Env('N8N_MODEL_CATALOG_ENABLED')
	enabled: boolean = true;

	@Env('N8N_MODEL_CATALOG_URL')
	url: string = 'https://model-catalog.n8n.io';

	@Env('N8N_DISABLED_MODULES')
	private disabledModules: CommaSeparatedStringArray<string> = [];

	// Consumers can get the service from the container even when the module is off.
	sanitize() {
		if (this.disabledModules.includes('model-catalog')) this.enabled = false;
	}
}
