import { OutboundHttp, type CustomFetch } from '@n8n/backend-network';
import { Service } from '@n8n/di';
import type { EndpointModelConfig } from '@n8n/instance-ai';
import {
	assertEndpointUrls,
	createClientCredentialsTokenSource,
	createEndpointAuthFetch,
	readCustomModelEndpointCredential,
	type AccessTokenSource,
	type OAuth2Login,
} from '@n8n/n8n-nodes-langchain/custom-model-endpoint';
import { LruCache } from '@n8n/utils/lru-cache';
import { createHash } from 'node:crypto';

import { createAiProxyFetch } from '@/utils/ai-proxy-fetch';

/**
 * The OpenAI client needs a key and reads `OPENAI_API_KEY` without one. The transport
 * wrapper removes the header that the client builds from this value.
 */
const UNUSED_API_KEY = 'unused';

/** A token source holds the client secret, so a changed or discarded login must not stay for good. */
const MAX_TOKEN_SOURCES = 20;

/** Turns a Custom Model Endpoint credential into the connection part of a model config. */
@Service()
export class CustomModelEndpointConnection {
	/** A model config is built again for each run, so the tokens are kept here. */
	private readonly tokenSources = new LruCache<string, AccessTokenSource>(MAX_TOKEN_SOURCES);

	private tokenFetch?: CustomFetch;

	constructor(private readonly outboundHttp: OutboundHttp) {}

	fromCredential(
		data: Record<string, unknown>,
	): Pick<EndpointModelConfig, 'url' | 'apiKey' | 'wrapFetch'> {
		const endpoint = readCustomModelEndpointCredential(data);
		assertEndpointUrls(endpoint);
		const tokenSource =
			endpoint.login.type === 'oauth2' ? this.tokenSourceFor(endpoint.login) : undefined;

		return {
			url: endpoint.baseUrl,
			apiKey: UNUSED_API_KEY,
			wrapFetch: (baseFetch) => createEndpointAuthFetch({ endpoint, baseFetch, tokenSource }),
		};
	}

	private tokenSourceFor(login: OAuth2Login): AccessTokenSource {
		const key = createHash('sha256').update(JSON.stringify(login)).digest('base64url');
		let source = this.tokenSources.get(key);
		if (!source) {
			this.tokenFetch ??= createAiProxyFetch(this.outboundHttp);
			source = createClientCredentialsTokenSource(login, this.tokenFetch);
			this.tokenSources.set(key, source);
		}
		return source;
	}
}
