import { Args, Command } from '@oclif/core';

import { DEFAULT_API_ENDPOINT, normalizeApiEndpoint } from '../../client';
import { readConfig, writeConfig } from '../../config';
import { withConfigLock } from '../../oauth/config-lock';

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
		const endpoint = normalizeApiEndpoint(args.endpoint);
		await withConfigLock(async () => {
			const config = readConfig();
			if (endpoint === DEFAULT_API_ENDPOINT) {
				delete config.apiEndpoint;
			} else {
				config.apiEndpoint = endpoint;
			}
			writeConfig(config);
		});
		this.log(
			endpoint === DEFAULT_API_ENDPOINT
				? `API endpoint reset to ${DEFAULT_API_ENDPOINT} (default)`
				: `API endpoint set to ${endpoint}`,
		);
	}
}
