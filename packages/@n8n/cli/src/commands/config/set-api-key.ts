import { Args, Command } from '@oclif/core';

import { saveApiKey } from '../../oauth/saved-credentials';

export default class ConfigSetApiKey extends Command {
	static override description = 'Set the API key for authentication';

	static override examples = ['<%= config.bin %> config set-api-key n8n_api_xxx'];

	static override args = {
		key: Args.string({ description: 'n8n API key', required: true }),
	};

	async run(): Promise<void> {
		const { args } = await this.parse(ConfigSetApiKey);
		await saveApiKey({ apiKey: args.key });
		this.log('API key saved.');
	}
}
