import type { OPConnect } from '@1password/connect';
import type { Client as OnePasswordSdkClient } from '@1password/sdk';
import { Logger } from '@n8n/backend-common';
import { Container } from '@n8n/di';
import type { IDataObject, INodeProperties } from 'n8n-workflow';
import { UserError } from '@n8n/errors';

import { N8N_VERSION } from '@/constants';

import { DOCS_HELP_NOTICE } from '../constants';
import {
	buildHttpProviderErrorContext,
	logSecretsProviderOperationFailure,
	type LogContext,
	type SecretsProviderOperationFailureParams,
} from '../errors/secrets-provider-errors';
import { formatSecretPath } from '../secret-path';
import { SecretsProvider, type SecretsProviderSettings } from '../types';

const ENVIRONMENT_ID_REGEX = /^[a-z0-9]{26}$/;

type OnePasswordConnectionType = 'connectServer' | 'environment';

export type OnePasswordContext = SecretsProviderSettings<{
	connectionType?: OnePasswordConnectionType;
	serverUrl?: string;
	accessToken?: string;
	serviceAccountToken?: string;
	environmentId?: string;
}>;

type OnePasswordSettings =
	| { connectionType: 'connectServer'; serverUrl: string; accessToken: string }
	| { connectionType: 'environment'; serviceAccountToken: string; environmentId: string };

export class OnePasswordProvider extends SecretsProvider {
	name = 'onePassword';

	displayName = '1Password';

	properties: INodeProperties[] = [
		DOCS_HELP_NOTICE,
		{
			displayName: 'Connect To',
			name: 'connectionType',
			type: 'options',
			default: 'connectServer',
			// Not required: vaults saved before this option have no value, and the form would block saving them.
			noDataExpression: true,
			typeOptions: { segmentedControl: true },
			options: [
				{ name: 'Connect Server', value: 'connectServer' },
				{ name: 'Environment', value: 'environment' },
			],
		},
		// Connections saved before the Environment option have no connectionType, so hide instead of show.
		{
			displayName: 'Connect Server URL',
			name: 'serverUrl',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'e.g. http://localhost:8080',
			hint: 'URL of your <a href="https://developer.1password.com/docs/connect/get-started/" target="_blank">1Password Connect Server</a>.',
			noDataExpression: true,
			displayOptions: { hide: { connectionType: ['environment'] } },
		},
		{
			displayName: 'Access Token',
			name: 'accessToken',
			type: 'string',
			default: '',
			required: true,
			typeOptions: { password: true },
			placeholder: 'e.g. eyJhbGciOiJFUzI1NiIsImtpZCI6...',
			hint: 'Token created for your Connect Server integration.',
			noDataExpression: true,
			displayOptions: { hide: { connectionType: ['environment'] } },
		},
		{
			displayName: 'Service Account Token',
			name: 'serviceAccountToken',
			type: 'string',
			default: '',
			required: true,
			typeOptions: { password: true },
			placeholder: 'e.g. ops_eyJzaWduSW5BZGRyZXNzIjoi...',
			hint: 'Token of a <a href="https://www.1password.dev/service-accounts" target="_blank">1Password service account</a> with read access to the Environment.',
			noDataExpression: true,
			displayOptions: { show: { connectionType: ['environment'] } },
		},
		{
			displayName: 'Environment ID',
			name: 'environmentId',
			type: 'string',
			default: '',
			required: true,
			placeholder: 'e.g. blgexucrwfr2dtsxe2q4uu7dp4',
			hint: 'In the 1Password app, open the <a href="https://www.1password.dev/environments" target="_blank">Environment</a>, then select Manage environment > Copy environment ID.',
			noDataExpression: true,
			displayOptions: { show: { connectionType: ['environment'] } },
		},
	];

	private cachedSecrets: Record<string, IDataObject | string> = {};

	private client: OPConnect;

	private sdkClient: OnePasswordSdkClient;

	private settings: OnePasswordSettings;

	constructor(private readonly logger = Container.get(Logger)) {
		super();
		this.logger = this.logger.scoped('external-secrets');
	}

	async init(context: OnePasswordContext) {
		try {
			this.settings =
				context.settings.connectionType === 'environment'
					? this.environmentSettings(context.settings)
					: this.connectServerSettings(context.settings);
		} catch (error) {
			this.logOperationFailure('Failed to initialize 1Password provider', {
				operation: 'initialize',
				error,
			});
			throw error;
		}
	}

	protected async doConnect(): Promise<void> {
		try {
			if (this.settings.connectionType === 'environment') {
				const { createClient } = await import('@1password/sdk');

				// TODO: the @1password/sdk exposes no transport/agent injection hook,
				// so requests bypass @n8n/backend-network and the configured proxy and SSRF/DNS rules are not enforced here.
				// Route through it once the SDK supports a custom client.
				this.sdkClient = await createClient({
					auth: this.settings.serviceAccountToken,
					integrationName: 'n8n',
					integrationVersion: N8N_VERSION,
				});
			} else {
				const { OnePasswordConnect } = await import('@1password/connect');

				// TODO: the @1password/connect SDK exposes no transport/agent injection hook,
				// so requests bypass @n8n/backend-network and the configured proxy and SSRF/DNS rules are not enforced here.
				// Route through it once the SDK supports a custom client.
				this.client = OnePasswordConnect({
					serverURL: this.settings.serverUrl,
					token: this.settings.accessToken,
					keepAlive: true,
				});
			}

			await this.verifyConnection();

			this.logger.debug('1Password provider connected');
		} catch (error) {
			this.logOperationFailure('Failed to connect 1Password provider', {
				operation: 'connect',
				error,
				context: buildHttpProviderErrorContext(error),
			});
			throw error;
		}
	}

	async test(): Promise<[boolean] | [boolean, string]> {
		if (!this.client && !this.sdkClient) return [false, 'Client not initialized'];

		try {
			await this.verifyConnection();
			return [true];
		} catch (error: unknown) {
			this.logOperationFailure('1Password provider test failed', {
				operation: 'test',
				error,
				context: {
					...buildHttpProviderErrorContext(error),
					endpoint: this.settings.connectionType === 'environment' ? 'environment' : 'vaults',
				},
			});
			return [false, error instanceof Error ? error.message : 'Unknown error'];
		}
	}

	async disconnect() {
		// Stateless clients, nothing to disconnect
	}

	async update() {
		try {
			this.cachedSecrets =
				this.settings.connectionType === 'environment'
					? await this.fetchEnvironmentSecrets()
					: await this.fetchVaultSecrets();

			this.logger.debug('1Password provider secrets updated');
		} catch (error) {
			this.logOperationFailure('Failed to update 1Password provider secrets', {
				operation: 'update',
				error,
				context: {
					...buildHttpProviderErrorContext(error),
					endpoint: 'secrets',
				},
			});
			throw error;
		}
	}

	getSecret(name: string): IDataObject | string {
		return this.cachedSecrets[name];
	}

	hasSecret(name: string) {
		return name in this.cachedSecrets;
	}

	getSecretNames(): string[] {
		return Object.entries(this.cachedSecrets).flatMap(([name, value]) =>
			typeof value === 'string'
				? [formatSecretPath([name])]
				: Object.keys(value).map((fieldName) => formatSecretPath([name, fieldName])),
		);
	}

	private connectServerSettings(settings: OnePasswordContext['settings']): OnePasswordSettings {
		const serverUrl = settings.serverUrl?.trim();
		const accessToken = settings.accessToken?.trim();

		if (!serverUrl) {
			throw new UserError('Connect Server URL is required.');
		}

		if (!accessToken) {
			throw new UserError('Access Token is required.');
		}

		return { connectionType: 'connectServer', serverUrl, accessToken };
	}

	private environmentSettings(settings: OnePasswordContext['settings']): OnePasswordSettings {
		const serviceAccountToken = settings.serviceAccountToken?.trim();
		const environmentId = settings.environmentId?.trim();

		if (!serviceAccountToken) {
			throw new UserError('Service Account Token is required.');
		}

		if (!environmentId) {
			throw new UserError('Environment ID is required.');
		}

		if (!ENVIRONMENT_ID_REGEX.test(environmentId)) {
			throw new UserError('Environment ID must be 26 lowercase letters and digits.');
		}

		return { connectionType: 'environment', serviceAccountToken, environmentId };
	}

	private async fetchVaultSecrets(): Promise<Record<string, IDataObject>> {
		const vaults = await this.client.listVaults();

		const secrets: Record<string, IDataObject> = {};

		for (const vault of vaults) {
			if (!vault.id) continue;

			const items = await this.client.listItems(vault.id);

			for (const item of items) {
				if (!item.id || !item.title) continue;

				const fullItem = await this.client.getItemById(vault.id, item.id);

				if (!fullItem.fields?.length) continue;

				const fieldValues: IDataObject = {};
				for (const field of fullItem.fields) {
					if (field.label && field.value) {
						fieldValues[field.label] = field.value;
					}
				}

				if (Object.keys(fieldValues).length === 0) continue;

				secrets[item.title] = fieldValues;
			}
		}

		return secrets;
	}

	/**
	 * 1Password deprecates `getVariables` in favour of `listSecrets`, which the
	 * JavaScript SDK does not have yet. Keep the call here so the switch is one change.
	 */
	private async fetchEnvironmentSecrets(): Promise<Record<string, string>> {
		if (this.settings.connectionType !== 'environment') return {};

		const { variables } = await this.sdkClient.environments.getVariables(
			this.settings.environmentId,
		);

		const secrets: Record<string, string> = {};
		for (const variable of variables) {
			if (variable.name) {
				secrets[variable.name] = variable.value;
			}
		}

		return secrets;
	}

	private async verifyConnection(): Promise<void> {
		if (this.settings.connectionType === 'environment') {
			await this.fetchEnvironmentSecrets();
		} else {
			await this.client.listVaults();
		}
	}

	private logOperationFailure(
		message: string,
		params: SecretsProviderOperationFailureParams,
	): void {
		const context: LogContext = { ...params.context };
		if (this.settings?.connectionType === 'environment') {
			context.connectionType = 'environment';
			context.environmentId = this.settings.environmentId;
		} else if (this.settings?.serverUrl) {
			context.serverUrl = this.settings.serverUrl;
		}

		logSecretsProviderOperationFailure({
			logger: this.logger,
			message,
			providerName: this.name,
			providerDisplayName: this.displayName,
			operation: params.operation,
			error: params.error,
			context,
		});
	}
}
