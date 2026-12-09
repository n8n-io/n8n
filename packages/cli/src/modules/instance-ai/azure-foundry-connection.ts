import { mapCredentialForProvider, PROVIDER_CREDENTIAL_SCHEMAS } from '@n8n/agents';
import type { InstanceAiModelApiFormat } from '@n8n/api-types';
import type { InstanceAiConfig } from '@n8n/config';
import { UserError } from '@n8n/errors';
import type { AzureOpenAiModelConfig } from '@n8n/instance-ai';

import { entraSsrfBridge } from '@/modules/agents/json-config/model-config';

import { azureFoundryModelId } from './model-config-name';
import { readSavedCredentialData } from './saved-credential-data';

/** How n8n signs in to a Foundry endpoint, after the checks of a credential or of the environment. */
export type AzureFoundrySignIn = Omit<AzureOpenAiModelConfig, 'kind' | 'id'>;

const ENTRA_CREDENTIAL_TYPE = 'azureEntraCognitiveServicesOAuth2Api';

/**
 * The Entra credential type builds its token request with expressions, which only a workflow
 * resolves. These are the values that the expressions give for a sign-in as the app. The model
 * client gets its own tokens, so a stored token does not apply.
 */
function entraTokenRequest(tenantId: unknown) {
	if (typeof tenantId !== 'string' || !tenantId.trim()) {
		throw new UserError('Tenant ID is required');
	}
	return {
		accessTokenUrl: `https://login.microsoftonline.com/${encodeURIComponent(tenantId.trim())}/oauth2/token`,
		scope: 'openid offline_access',
		authentication: 'body',
		oauthTokenData: undefined,
	};
}

function readSignIn(type: string, data: Record<string, unknown>): AzureFoundrySignIn {
	if (data.endpointType !== 'foundry') {
		throw new UserError(
			'The Assistant supports only Microsoft Foundry endpoints. Set the endpoint type of the credential to Microsoft Foundry.',
		);
	}
	const values =
		type === ENTRA_CREDENTIAL_TYPE ? { ...data, ...entraTokenRequest(data.tenantId) } : data;
	const result = PROVIDER_CREDENTIAL_SCHEMAS['azure-openai'].safeParse(
		mapCredentialForProvider('azure-openai', values),
	);
	if (!result.success) {
		throw new UserError(result.error.issues.map(({ message }) => message).join('; '));
	}
	return result.data;
}

/** Reads and checks a saved `azureOpenAiApi` or `azureEntraCognitiveServicesOAuth2Api` credential. Sends no request. */
export function readAzureFoundryCredential(
	type: string,
	data: Record<string, unknown>,
): AzureFoundrySignIn {
	return readSignIn(type, readSavedCredentialData(type, data));
}

/** Reads the environment variables with the checks of the saved credential types. */
export function readAzureFoundryEnvironment(env: InstanceAiConfig): AzureFoundrySignIn {
	const endpoint = { endpointType: 'foundry', foundryEndpoint: env.modelUrl.trim() };
	const entra = {
		tenantId: env.foundryTenantId.trim(),
		clientId: env.foundryClientId.trim(),
		clientSecret: env.foundryClientSecret.trim(),
	};
	const apiKey = env.modelApiKey.trim();
	if (!Object.values(entra).some(Boolean)) {
		return readSignIn('azureOpenAiApi', { ...endpoint, apiKey });
	}
	if (apiKey) {
		throw new UserError(
			'Set N8N_INSTANCE_AI_MODEL_API_KEY or the N8N_INSTANCE_AI_FOUNDRY_* variables, not both',
		);
	}
	return readSignIn(ENTRA_CREDENTIAL_TYPE, { ...endpoint, ...entra });
}

/**
 * The model config of a deployment. A deployment that is not Claude runs on the Responses API,
 * because the Assistant runs OpenAI models there, unless the admin pinned Chat Completions.
 */
export function azureFoundryModelConfig(
	signIn: AzureFoundrySignIn,
	deployment: string,
	apiFormat: InstanceAiModelApiFormat | undefined,
): AzureOpenAiModelConfig {
	return {
		kind: 'azure-openai',
		...signIn,
		...entraSsrfBridge(signIn),
		...azureFoundryModelId(deployment),
		...(apiFormat === 'chat' ? {} : { apiStyle: 'responses' }),
	};
}
