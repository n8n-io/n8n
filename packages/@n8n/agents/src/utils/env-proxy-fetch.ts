/* eslint-disable @typescript-eslint/no-require-imports */
import type * as Undici from 'undici';

type FetchFn = typeof globalThis.fetch;

const PROXY_ENV_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'] as const;
const NO_PROXY_ENV_VARS = ['NO_PROXY', 'no_proxy'] as const;

let cachedDispatcher: { envKey: string; dispatcher: Undici.Dispatcher } | undefined;

/** The proxy settings as one string, or undefined when no proxy is set. */
function proxyEnvKey(): string | undefined {
	if (!PROXY_ENV_VARS.some((name) => process.env[name])) return undefined;
	return [...PROXY_ENV_VARS, ...NO_PROXY_ENV_VARS]
		.map((name) => `${name}=${process.env[name] ?? ''}`)
		.join('\n');
}

/**
 * A `fetch` that obeys `HTTP_PROXY`, `HTTPS_PROXY` and `NO_PROXY`, for SDK calls
 * that the caller did not give a `fetch`.
 *
 * It uses undici's `EnvHttpProxyAgent`, which is also the dispatcher of the n8n
 * backend's `proxy: 'env'` transport. `@n8n/agents` does not depend on
 * `@n8n/backend-network`, so it cannot use that transport. When no proxy is set,
 * the result is the global `fetch` with no change.
 *
 * This function does not throw. When a proxy variable is not a valid URL, the
 * returned `fetch` rejects with the error, so callers keep their usual
 * fallback for a failed request.
 */
export function createEnvProxyFetch(): FetchFn {
	const envKey = proxyEnvKey();
	if (envKey === undefined) {
		return async (input, init) => await globalThis.fetch(input, init);
	}

	if (cachedDispatcher?.envKey !== envKey) {
		// close() lets requests that already started finish. Its result is not needed here.
		void cachedDispatcher?.dispatcher.close().catch(() => {});
		cachedDispatcher = undefined;
		try {
			// eslint-disable-next-line n8n-local-rules/no-uncentralized-http -- standalone SDK cannot depend on @n8n/backend-network. This applies the same env proxy rules as the backend transport, for calls where the caller gave no fetch.
			const { EnvHttpProxyAgent } = require('undici') as typeof Undici;
			cachedDispatcher = { envKey, dispatcher: new EnvHttpProxyAgent() };
		} catch (error) {
			// The async function turns the throw into a rejected promise, as a failed fetch does.
			return async () => {
				throw error;
			};
		}
	}
	const { dispatcher } = cachedDispatcher;

	return async (input, init) =>
		await globalThis.fetch(input, {
			...init,
			// @ts-expect-error dispatcher is a valid undici option for Node.js fetch
			dispatcher,
		});
}
