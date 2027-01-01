import { Command, Errors, Flags } from '@oclif/core';
import * as readline from 'node:readline';

import { EXIT_AUTH, EXIT_ERROR } from '../base-command';
import { N8nClient, ApiError, DEFAULT_API_ENDPOINT, normalizeApiEndpoint } from '../client';
import { readConfig, type CliConfig } from '../config';
import { loginWithBrowser } from '../oauth/login';
import { openBrowser } from '../oauth/open-browser';
import { OAuthError, OAuthNotSupportedError } from '../oauth/protocol';
import {
	PREVIOUS_SESSION_NOT_REVOKED,
	saveApiKey,
	saveOAuthSession,
} from '../oauth/saved-credentials';

/** The usual exit code of a program that Ctrl+C stopped. */
const EXIT_CANCELLED = 130;

async function prompt(question: string): Promise<string> {
	const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
	return await new Promise((resolve, reject) => {
		// Ctrl+C and Ctrl+D close the prompt without an answer. The end of a pipe does too,
		// but it is not a cancellation.
		rl.once('close', () => {
			if (process.stdin.isTTY) {
				reject(new Errors.CLIError('Login cancelled', { exit: EXIT_CANCELLED }));
			} else {
				resolve('');
			}
		});
		rl.question(question, (answer) => {
			resolve(answer.trim());
			rl.close();
		});
	});
}

/** An empty answer selects the browser, because it needs no key. */
async function askForMethod(): Promise<'browser' | 'apiKey'> {
	const question =
		'How do you want to sign in?\n  1. Browser (OAuth)\n  2. API key\nEnter 1 or 2 (1): ';
	let answer = await prompt(question);
	while (!['', '1', '2'].includes(answer)) answer = await prompt('Enter 1 or 2 (1): ');
	return answer === '2' ? 'apiKey' : 'browser';
}

const savedEndpoint = (apiEndpoint: string) =>
	apiEndpoint === DEFAULT_API_ENDPOINT ? undefined : apiEndpoint;

export default class Login extends Command {
	static override description =
		'Connect to an n8n instance. Asks if you want to sign in through the browser or with an API key';

	static override examples = [
		'<%= config.bin %> login',
		'<%= config.bin %> login --url=https://my-n8n.app.n8n.cloud',
		'<%= config.bin %> login --no-browser',
		'<%= config.bin %> login --api-key',
		'<%= config.bin %> login --api-endpoint=custom-api',
	];

	static override flags = {
		url: Flags.string({
			char: 'u',
			description: 'n8n instance URL (or N8N_URL env var)',
			env: 'N8N_URL',
		}),
		apiKey: Flags.boolean({
			description:
				'Sign in with an API key and do not ask for the method. Takes no value on this command',
			default: false,
			aliases: ['api-key'],
		}),
		noBrowser: Flags.boolean({
			description:
				'Print the sign-in URL and paste the result back. Use it when the browser runs on another machine',
			default: false,
			aliases: ['no-browser'],
			exclusive: ['apiKey'],
		}),
		apiEndpoint: Flags.string({
			description:
				'Public API path of the instance, without the version (or N8N_PUBLIC_API_ENDPOINT env var). Defaults to "api".',
			env: 'N8N_PUBLIC_API_ENDPOINT',
			aliases: ['api-endpoint'],
		}),
	};

	async run(): Promise<void> {
		const { flags } = await this.parse(Login);
		const existing = readConfig();
		const isInteractive = process.stdin.isTTY;

		let url = flags.url;
		if (!url && (isInteractive || flags.apiKey)) {
			const urlDefault = existing.url ? ` (${existing.url})` : '';
			url = await prompt(`n8n instance URL${urlDefault}: `);
		}
		url ||= existing.url;

		if (!url) this.error('URL is required.\nHint: Pass --url or set N8N_URL.');
		if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) {
			this.error(`${url} is not a valid URL.\nHint: Start it with https:// or http://.`);
		}

		// Without a terminal, nobody can answer. --no-browser already selects the browser sign-in.
		const askMethod = isInteractive && !flags.apiKey && !flags.noBrowser;
		if (flags.apiKey || (askMethod && (await askForMethod()) === 'apiKey')) {
			await this.loginWithApiKey(url, flags.apiEndpoint, existing);
			return;
		}

		// A saved endpoint belongs to the saved instance.
		const apiEndpoint = normalizeApiEndpoint(
			flags.apiEndpoint ?? (url === existing.url ? existing.apiEndpoint : undefined),
		);

		try {
			const session = await loginWithBrowser({
				url,
				apiEndpoint,
				onAuthorizationUrl: (authorizationUrl) => {
					if (flags.noBrowser) {
						this.logToStderr(
							`Open this URL in a browser and approve access:\n${authorizationUrl}\n`,
						);
						this.logToStderr(
							'The browser then goes to a page on 127.0.0.1 that does not load. Copy the full URL of that page.',
						);
						return;
					}
					this.logToStderr('Opening your browser to sign in...');
					this.logToStderr(`If it does not open, go to: ${authorizationUrl}`);
					this.logToStderr('Waiting for approval... (Ctrl+C to cancel)');
					openBrowser(authorizationUrl);
				},
				askForRedirectUrl: flags.noBrowser
					? async () => await prompt('Paste the URL here: ')
					: undefined,
			});
			const { previousSessionEnded } = await saveOAuthSession(session, {
				url,
				apiEndpoint: savedEndpoint(apiEndpoint),
			});
			if (!previousSessionEnded) this.warn(PREVIOUS_SESSION_NOT_REVOKED);
			this.log(
				`Logged in${session.email ? ` as ${session.email}` : ''}. Config saved to ~/.n8n-cli/config.json`,
			);
		} catch (error) {
			if (!(error instanceof OAuthNotSupportedError)) this.failLogin(error);
			if (!isInteractive) {
				this.error(
					`${error.message}.\nHint: Set N8N_API_KEY, or pass --api-key=<key> to each command.`,
					{ exit: EXIT_AUTH },
				);
			}
			this.logToStderr(
				`${error.message}. If it has a custom API endpoint, press Ctrl+C and pass --api-endpoint.`,
			);
			this.logToStderr('Enter an API key instead.');
			await this.loginWithApiKey(url, flags.apiEndpoint, existing);
			return;
		}

		if (process.env.N8N_API_KEY) {
			this.warn('N8N_API_KEY is set. Commands use that API key and not this login.');
		}
	}

	private async loginWithApiKey(
		url: string,
		apiEndpointFlag: string | undefined,
		existing: CliConfig,
	): Promise<void> {
		const keyHint = existing.apiKey
			? ` (${existing.apiKey.slice(0, 12)}...${existing.apiKey.slice(-4)})`
			: '';
		const apiKey = (await prompt(`API key${keyHint}: `)) || existing.apiKey;
		const endpointDefault = existing.apiEndpoint ?? DEFAULT_API_ENDPOINT;
		const apiEndpoint = normalizeApiEndpoint(
			apiEndpointFlag ?? ((await prompt(`API endpoint (${endpointDefault}): `)) || endpointDefault),
		);

		if (!apiKey) {
			this.error('API key is required.');
		}

		this.log(`Verifying connection (API endpoint: ${apiEndpoint})...`);

		try {
			const client = new N8nClient({ baseUrl: url, apiKey, apiEndpoint });
			await client.listUsers();
		} catch (error) {
			if (error instanceof ApiError) {
				this.error(error.hint ? `${error.message}\nHint: ${error.hint}` : error.message);
			}
			const msg = error instanceof Error ? error.message : String(error);
			this.error(`Could not connect to ${url}: ${msg}`);
		}

		const { previousSessionEnded } = await saveApiKey({
			url,
			apiKey,
			apiEndpoint: savedEndpoint(apiEndpoint),
		});
		if (!previousSessionEnded) this.warn(PREVIOUS_SESSION_NOT_REVOKED);
		this.log('Logged in successfully. Config saved to ~/.n8n-cli/config.json');
	}

	private failLogin(error: unknown): never {
		if (error instanceof Errors.CLIError) throw error;
		if (error instanceof ApiError) {
			this.error(error.hint ? `${error.message}\nHint: ${error.hint}` : error.message, {
				exit: error.statusCode === 401 ? EXIT_AUTH : EXIT_ERROR,
			});
		}
		if (error instanceof OAuthError) {
			this.error(
				`Sign-in failed: ${error.message}\nHint: Try again, or run 'n8n-cli login --api-key'.`,
				{ exit: EXIT_AUTH },
			);
		}
		this.error(error instanceof Error ? error.message : String(error), { exit: EXIT_ERROR });
	}
}
