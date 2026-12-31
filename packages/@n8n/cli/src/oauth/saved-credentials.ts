import { readConfig, writeConfig, type CliConfig, type OAuthSession } from '../config';
import { withConfigLock } from './config-lock';
import { revokeSession } from './protocol';

type Connection = Pick<CliConfig, 'url' | 'apiEndpoint'>;

/** Save an API key. The config holds one credential, so this ends a browser sign-in. */
export async function saveApiKey(values: { apiKey: string } & Connection): Promise<void> {
	await withConfigLock(async () => {
		const { oauth, ...config } = readConfig();
		if (oauth) await revokeSession(oauth);
		writeConfig({ ...config, ...values });
	});
}

/** Save a browser sign-in in place of the current credential. */
export async function saveOAuthSession(oauth: OAuthSession, connection: Connection): Promise<void> {
	await withConfigLock(async () => {
		const { apiKey: _replaced, ...config } = readConfig();
		writeConfig({ ...config, ...connection, oauth });
	});
}

/** Remember the client ID now, so a cancelled sign-in does not register one more client. */
export async function saveOAuthClient(issuer: string, clientId: string): Promise<void> {
	await withConfigLock(async () => {
		const config = readConfig();
		writeConfig({ ...config, oauthClients: { ...config.oauthClients, [issuer]: clientId } });
	});
}

export type LogoutResult = 'no-session' | 'logged-out' | 'not-revoked';

/** Remove the saved credential. The URL and the client ID stay for the next login. */
export async function removeCredentials(): Promise<LogoutResult> {
	return await withConfigLock(async () => {
		const { apiKey, oauth, ...config } = readConfig();
		if (!apiKey && !oauth) return 'no-session';

		const revoked = oauth ? await revokeSession(oauth) : true;
		writeConfig(config);
		return revoked ? 'logged-out' : 'not-revoked';
	});
}
