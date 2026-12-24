import { UserError } from '@n8n/errors';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';

import { installConnectionGuard, installProxyConnectionGuard } from './connection-guards';
import { EnvProxyHttpAgent } from './env-proxy-http-agent';
import { EnvProxyHttpsAgent } from './env-proxy-https-agent';
import {
	CONNECTION_OPTION_KEYS,
	createProxiedHttpAgent,
	createProxiedHttpsAgent,
} from '../proxy/proxied-agents';
import type { SsrfBridge } from '../ssrf';

export interface NodeAgents {
	httpAgent: http.Agent;
	httpsAgent: https.Agent;
}

/**
 * An explicit proxy URL for routing all requests from this client.
 * Only HTTP(S) forward proxies are supported: both the Node.js agents
 * and the undici dispatcher (`ProxyAgent`) speak the HTTP CONNECT protocol, not SOCKS.
 */
export type ProxyUrl = `${'http' | 'https'}://${string}`;

/**
 * Type guard for {@link ProxyUrl}.
 * Only HTTP(S) forward proxies are supported.
 */
export function isSupportedProxyUrl(value: string | null | undefined): value is ProxyUrl {
	return (
		value !== null &&
		value !== undefined &&
		(value.startsWith('http://') || value.startsWith('https://'))
	);
}

/**
 * Controls how outgoing requests are routed through a proxy.
 * - `'env'` (default): read HTTP_PROXY / HTTPS_PROXY / NO_PROXY from the environment
 * - `ProxyUrl`: route all requests through the given proxy
 * - `false`: bypass all proxies, connect directly to the target
 */
export type ProxyOption = 'env' | ProxyUrl | false;

/**
 * Resolved SSRF policy for an outbound HTTP client:
 * - the bridge to enforce
 * - or 'disabled' when none applies.
 */
export type SsrfOption = SsrfBridge | 'disabled';

/**
 * Per-call Node.js agent options (TLS, keep-alive, `servername`, ...)
 * forwarded to the underlying http/https agents.
 */
export type NodeAgentOptions = https.AgentOptions;

/**
 * Builds the `{ httpAgent, httpsAgent }` pair for a given proxy + SSRF policy.
 *
 * Single source of truth for outbound Node.js agent construction, shared by the
 * undici factory (`undici/factory.ts`), the axios transport layer
 * (`axios/utils.ts`) and the global proxy agents (`http-proxy.ts`).
 *
 * The SSRF policy covers every host this builder opens a socket to, with one
 * exception: a proxy named by the environment.
 * `HTTP_PROXY` / `HTTPS_PROXY` describe the deployment rather than a request, and
 * such a proxy commonly sits on a private address the policy blocks for targets.
 * Setting them already requires control of the process.
 * An explicit {@link ProxyUrl} can come from a request, so the policy decides its
 * host like any other.
 *
 * The lookup resolves the target on a direct connection, and the proxy's own host
 * behind an explicit proxy.
 * Behind any proxy the final target never reaches these agents, so validating it
 * belongs to the caller:
 * - the axios entry points (`httpRequest`, `executeLegacyRequest`) check it before
 *   the request, and on each hop with the manual redirect follower
 * - callers taking the agents on their own (`HttpTransport.getNodeAgent`) get
 *   neither check, and validate the targets they send through them
 *
 * A pre-request check does not pin an address to the socket, so a target the proxy
 * resolves stays open to a rebind between the check and the connection.
 *
 * `agentOptions` accepts only the keys in {@link SUPPORTED_AGENT_OPTION_KEYS} and
 * throws on any other key. The agents get a copy that holds only those keys.
 *
 * `agentOptions` describes the connection to the **target**. Behind a proxy its TLS
 * options travel with the tunnelled session rather than the proxy handshake
 * (see `proxy/proxied-agents.ts`).
 */
export function buildNodeAgents(
	proxy: ProxyOption,
	ssrf: SsrfOption,
	agentOptions?: NodeAgentOptions,
): NodeAgents {
	const options = pickSupportedAgentOptions(agentOptions);
	const lookup: LookupFunction | undefined =
		ssrf !== 'disabled' ? ssrf.createSecureLookup() : undefined;

	if (proxy === false) {
		return applyConnectionGuard(
			{
				httpAgent: new http.Agent({ ...options, lookup }),
				httpsAgent: new https.Agent({ ...options, lookup }),
			},
			ssrf,
		);
	}

	if (proxy === 'env') {
		return applyConnectionGuard(
			{
				httpAgent: new EnvProxyHttpAgent(lookup, options),
				httpsAgent: new EnvProxyHttpsAgent(lookup, options),
			},
			ssrf,
		);
	}

	// Explicit proxy URL. No direct path, so the lookup only guards the proxy host.
	const agents = {
		httpAgent: createProxiedHttpAgent(proxy, { ...options, lookup }),
		httpsAgent: createProxiedHttpsAgent(proxy, { ...options, lookup }),
	};
	if (ssrf !== 'disabled') {
		installProxyConnectionGuard(agents.httpAgent, ssrf);
		installProxyConnectionGuard(agents.httpsAgent, ssrf);
	}
	return agents;
}

/**
 * The client TLS options for the target that a caller can set. Each one holds data for
 * the TLS session only: certificates and keys, the trust settings, the protocol and
 * cipher limits, and the peer check.
 */
const TARGET_TLS_OPTION_KEYS = [
	'ca',
	'cert',
	'key',
	'passphrase',
	'pfx',
	'crl',
	'servername',
	'rejectUnauthorized',
	'checkServerIdentity',
	'allowPartialTrustChain',
	'minVersion',
	'maxVersion',
	'secureProtocol',
	'secureOptions',
	'ciphers',
	'sigalgs',
	'ecdhCurve',
	'dhparam',
	'minDHSize',
	'honorCipherOrder',
	'sessionTimeout',
	'ALPNProtocols',
] as const satisfies ReadonlyArray<keyof NodeAgentOptions>;

/**
 * The `agentOptions` keys that a caller can set:
 * - the connection and pool options, except `lookup`: the SSRF policy owns DNS resolution
 * - the client TLS options for the target in {@link TARGET_TLS_OPTION_KEYS}
 */
const SUPPORTED_AGENT_OPTION_KEYS: ReadonlySet<string> = new Set([
	...CONNECTION_OPTION_KEYS.filter((key) => key !== 'lookup'),
	...TARGET_TLS_OPTION_KEYS,
]);

/**
 * Copies the supported keys of `agentOptions` into a new object.
 * Throws on a key outside {@link SUPPORTED_AGENT_OPTION_KEYS} that has a value.
 */
function pickSupportedAgentOptions(agentOptions: NodeAgentOptions = {}): NodeAgentOptions {
	const options: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(agentOptions)) {
		if (value === undefined) continue;
		if (!SUPPORTED_AGENT_OPTION_KEYS.has(key)) {
			throw new UserError(
				`\`agentOptions.${key}\` is not supported. Remove it from \`agentOptions\`.`,
			);
		}
		options[key] = value;
	}
	return options;
}

/**
 * Installs {@link installConnectionGuard} on a direct-path agent pair.
 *
 * It goes on whatever the SSRF setting, because it also refuses a socket path, which
 * is not an SSRF decision.
 */
function applyConnectionGuard(
	agents: { httpAgent: http.Agent; httpsAgent: https.Agent },
	ssrf: SsrfOption,
): { httpAgent: http.Agent; httpsAgent: https.Agent } {
	installConnectionGuard(agents.httpAgent, ssrf);
	installConnectionGuard(agents.httpsAgent, ssrf);
	return agents;
}
