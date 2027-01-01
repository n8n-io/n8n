import { Command } from '@oclif/core';

import { removeCredentials } from '../oauth/saved-credentials';

export default class Logout extends Command {
	static override description =
		'Disconnect from the current n8n instance (ends the browser sign-in or removes the saved API key)';

	static override examples = ['<%= config.bin %> logout'];

	async run(): Promise<void> {
		await this.parse(Logout);

		const result = await removeCredentials();
		if (result === 'no-session') {
			this.log('No active session found.');
			return;
		}
		if (result === 'not-revoked') {
			this.warn(
				'The instance did not confirm the logout. The session on the instance can stay active until it expires.',
			);
		}
		this.log('Logged out successfully.');
	}
}
