import { OutboundHttp, type CustomFetch } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import type { EndpointModelConfig } from '@n8n/instance-ai';
import {
	assertEndpointUrls,
	createClientCredentialsTokenSource,
	createEndpointAuthFetch,
	readCustomModelEndpointCredential,
	type AccessTokenSource,
	type EndpointCredential,
	type OAuth2Login,
} from '@n8n/n8n-nodes-langchain/custom-model-endpoint';
import { LruCache } from '@n8n/utils/lru-cache';
import { createHmac, randomBytes } from 'node:crypto';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

/**
 * The OpenAI client needs a key and reads `OPENAI_API_KEY` without one. The transport
 * wrapper removes the header that the client builds from this value. Each credential gets
 * its own value, because the model factory remembers the API route of an endpoint by URL and key.
 */
const UNUSED_API_KEY = 'unused';

/** A token source holds the client secret, so a changed or discarded login must not stay for good. */
const MAX_TOKEN_SOURCES = 20;

/** Reads the credential, and refuses a URL that the transport cannot use. */
export function readCustomModelEndpoint(data: Record<string, unknown>): EndpointCredential {
	const endpoint = readCustomModelEndpointCredential(data);
	assertEndpointUrls(endpoint);
	return endpoint;
}

/** Turns a Custom Model Endpoint credential into the connection part of a model config. */
@Service()
export class CustomModelEndpointConnection {
	/** A model config is built again for each run, so the tokens are kept here. */
	private readonly tokenSources = new LruCache<string, AccessTokenSource>(MAX_TOKEN_SOURCES);

	private tokenFetch?: CustomFetch;

	/** The digests are made from secrets, so they use a key that never leaves this process. */
	private readonly digestKey = randomBytes(32);

	constructor(private readonly outboundHttp: OutboundHttp) {}

	fromCredential(
		data: Record<string, unknown>,
	): Pick<EndpointModelConfig, 'url' | 'apiKey' | 'wrapFetch'> {
		const endpoint = readCustomModelEndpoint(data);
		const tokenSource =
			endpoint.login.type === 'oauth2' ? this.tokenSourceFor(endpoint.login) : undefined;

		return {
			url: endpoint.baseUrl,
			apiKey: `${UNUSED_API_KEY}-${this.digest(endpoint)}`,
			wrapFetch: (baseFetch) => createEndpointAuthFetch({ endpoint, baseFetch, tokenSource }),
		};
	}

	private tokenSourceFor(login: OAuth2Login): AccessTokenSource {
		const key = this.digest(login);
		let source = this.tokenSources.get(key);
		if (!source) {
			this.tokenFetch ??= createAiProxyFetch(this.outboundHttp);
			source = createClientCredentialsTokenSource(login, this.tokenFetch);
			this.tokenSources.set(key, source);
		}
		return source;
	}

	private digest(value: unknown): string {
		return createHmac('sha256', this.digestKey).update(JSON.stringify(value)).digest('base64url');
	}
}
