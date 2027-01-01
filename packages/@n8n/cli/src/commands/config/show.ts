import { Command } from '@oclif/core';

import { readConfig } from '../../config';

export default class ConfigShow extends Command {
	static override description = 'Show current CLI configuration';

	static override examples = ['<%= config.bin %> config show'];

	async run(): Promise<void> {
		await this.parse(ConfigShow);
		const config = readConfig();
		const url = config.url ?? '(not set)';
		const apiKey = config.apiKey ? '****' + config.apiKey.slice(-4) : '(not set)';
		const apiEndpoint = config.apiEndpoint ?? 'api (default)';
		this.log(`URL:          ${url}`);
		if (config.oauth) {
			const { email, expiresAt } = config.oauth;
			this.log(`Auth:         Browser sign-in${email ? ` (${email})` : ''}`);
			const minutes = Math.floor((expiresAt - Date.now()) / 60_000);
			this.log(
				`Access token: ${minutes > 0 ? `expires in ${minutes}m` : 'expired'}, renewed automatically`,
			);
		} else {
			this.log(`API Key:      ${apiKey}`);
		}
		this.log(`API Endpoint: ${apiEndpoint}`);
	}
}
