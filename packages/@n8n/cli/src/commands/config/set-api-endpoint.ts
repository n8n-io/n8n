import { Args, Command } from '@oclif/core';

import { readConfig, writeConfig } from '../../config';

export default class ConfigSetApiEndpoint extends Command {
	static override description =
		'Set the public API path of the instance (matches N8N_PUBLIC_API_ENDPOINT on the server)';

	static override examples = ['<%= config.bin %> config set-api-endpoint custom-api'];

	static override args = {
		endpoint: Args.string({
			description: 'Public API path, without the version (default: api)',
			required: true,
		}),
	};

	async run(): Promise<void> {
		const { args } = await this.parse(ConfigSetApiEndpoint);
		const config = readConfig();
		config.apiEndpoint = args.endpoint;
		writeConfig(config);
		this.log(`API endpoint set to ${args.endpoint}`);
	}
}
