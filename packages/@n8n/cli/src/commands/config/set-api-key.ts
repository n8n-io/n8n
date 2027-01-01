import { Args, Command } from '@oclif/core';

import { PREVIOUS_SESSION_NOT_REVOKED, saveApiKey } from '../../oauth/saved-credentials';

export default class ConfigSetApiKey extends Command {
	static override description = 'Set the API key for authentication';

	static override examples = ['<%= config.bin %> config set-api-key n8n_api_xxx'];

	static override args = {
		key: Args.string({ description: 'n8n API key', required: true }),
	};

	async run(): Promise<void> {
		const { args } = await this.parse(ConfigSetApiKey);
		const { previousSessionEnded } = await saveApiKey({ apiKey: args.key });
		if (!previousSessionEnded) this.warn(PREVIOUS_SESSION_NOT_REVOKED);
		this.log('API key saved.');
	}
}
