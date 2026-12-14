import { Config, Env } from '@n8n/config';

@Config
export class ModelUsageConfig {
	/**
	 * Whether n8n records each call that this instance makes to an AI model: the model, the
	 * tokens, an estimated cost and who made the call. Set to true to turn it on. It also needs
	 * `model-usage` in `N8N_ENABLED_MODULES`.
	 */
	@Env('N8N_MODEL_USAGE_ENABLED')
	enabled: boolean = false;
}
