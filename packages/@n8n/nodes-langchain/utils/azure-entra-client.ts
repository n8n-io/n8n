import { toPathSegment } from 'n8n-workflow';
import { AzureOpenAI, type ClientOptions } from 'openai';

/**
 * An Azure OpenAI client that authenticates with a token provider and has no API key.
 *
 * LangChain builds this client itself but never passes an API key to it when a token
 * provider is set, so the SDK fills the key from `AZURE_OPENAI_API_KEY` in the host
 * environment and then refuses the combination. Building the client here passes the key
 * explicitly as `null`, so the host environment is not read.
 */
export function createEntraAzureClient(options: {
	/** The resource base, without the `/openai/deployments` part. */
	endpoint: string;
	deployment: string;
	apiVersion?: string;
	tokenProvider: () => Promise<string>;
	timeout?: number;
	configuration: Pick<
		ClientOptions,
		'fetch' | 'fetchOptions' | 'organization' | 'project' | 'adminAPIKey'
	>;
}): AzureOpenAI {
	const { endpoint, deployment, apiVersion, tokenProvider, timeout, configuration } = options;
	return new AzureOpenAI({
		...configuration,
		// The SDK reads the key from the environment when it is `undefined`, not when it is `null`
		apiKey: null as unknown as undefined,
		azureADTokenProvider: tokenProvider,
		apiVersion,
		deployment,
		baseURL: `${endpoint.replace(/\/+$/, '')}/openai/deployments/${toPathSegment(deployment)}`,
		timeout,
		// LangChain retries on its own
		maxRetries: 0,
	});
}
