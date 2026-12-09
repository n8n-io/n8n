import { OutboundHttp } from '@n8n/backend-network';
import { Container } from '@n8n/di';
import { OperationalError } from '@n8n/errors';
import { isRecord } from '@n8n/utils/is-record';
import type { EvalMockHttpResponse, GuardedRequest, NodeRequestGuard } from 'n8n-core';
import type { IHttpRequestOptions } from 'n8n-workflow';

/**
 * Whether a simulated service serves `host`. Patterns come from the service manifests: exact hosts,
 * and hosts where `*` or a `{name}` template stands for one part of a DNS label
 * (`*.myshopify.com`, `{subdomain}.zendesk.com`, `*-aiplatform.googleapis.com`).
 */
export function isSimHost(host: string, patterns: readonly string[]): boolean {
	const h = host.toLowerCase();
	return patterns.some((raw) => {
		const pattern = raw.toLowerCase();
		if (!pattern.includes('.') || !/[*{]/.test(pattern)) return h === pattern;
		const source = pattern
			.split(/(\*|\{[^{}.]+\})/)
			.map((part, i) => (i % 2 === 1 ? '[a-z0-9-]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
			.join('');
		return new RegExp(`^${source}$`).test(h);
	});
}

const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Where the node sent the request: the URL it wrote, before the query parameters are added. */
export function targetOf(sent: GuardedRequest): URL {
	const base = sent.options.baseURL?.replace(/\/+$/, '');
	const target =
		sent.library === 'legacy' ? (sent.options.uri ?? sent.options.url ?? '') : sent.options.url;
	return new URL(
		ABSOLUTE_URL.test(target) || !base ? target : `${base}/${target.replace(/^\/+/, '')}`,
	);
}

/** The tenant of the in-process AI Gym that holds a run's data. */
export interface SimTenant {
	/**
	 * Runs `fn` with each request it sends to a simulated service answered by this tenant, in
	 * this process. `services` limits that to the listed services, and `hosts` adds hosts that
	 * the tenant answers from seeded routes. A request to any other host throws with `block`,
	 * and goes to the network with `passthrough`.
	 */
	run<T>(
		options: { services?: string[]; hosts?: string[]; unmatched: 'block' | 'passthrough' },
		fn: () => Promise<T>,
	): T | Promise<T>;
}

/**
 * Sends the request with n8n's own HTTP client, so the query, the body and the answer are
 * handled exactly as for the real service. The tenant answers it before a connection opens.
 * The answer comes back whole: core then applies the node's own status and response options.
 */
async function sendInTenant(
	sent: GuardedRequest,
	tenant: SimTenant,
	host: string,
): Promise<EvalMockHttpResponse> {
	const client = Container.get(OutboundHttp).requests();
	// The answer is read whole, as bytes when the node asked for a stream: core makes the
	// stream the node expects from them.
	// A redirect is answered to the node as it is: following it could leave the simulation.
	// The run simulates `host`. The tenant object knows the hosts of the vendor services only, so
	// the request names a host that the tenant answers from seeded routes.
	const response: unknown = await tenant.run({ unmatched: 'block', hosts: [host] }, async () =>
		sent.library === 'legacy'
			? await client.requestLegacy({
					...sent.options,
					proxy: undefined,
					simple: false,
					resolveWithFullResponse: true,
					followRedirect: false,
					followAllRedirects: false,
					...(sent.options.useStream ? { useStream: false, encoding: null } : {}),
				})
			: await client.request({
					...sent.options,
					proxy: undefined,
					ignoreHttpStatusErrors: true,
					returnFullResponse: true,
					disableFollowRedirect: true,
					...(sent.options.encoding === 'stream' ? { encoding: 'arraybuffer' as const } : {}),
				}),
	);
	if (!isRecord(response) || typeof response.statusCode !== 'number') {
		throw new OperationalError('The simulated service gave no answer with a status');
	}
	const answerHeaders: Record<string, string> = {};
	for (const [name, value] of Object.entries(isRecord(response.headers) ? response.headers : {})) {
		if (value !== undefined && value !== null) {
			answerHeaders[name] = Array.isArray(value) ? value.join(', ') : String(value);
		}
	}
	return { statusCode: response.statusCode, headers: answerHeaders, body: response.body };
}

interface SimRequestGuardOptions {
	/** The tenant that holds this run's data. */
	tenant: SimTenant;
	/** Host patterns of the simulated services that answer in this run. */
	simHosts: readonly string[];
	/** Receives each host that reached the guard and that no simulated service answers. */
	refusedHosts: Set<string>;
	/** Requests the scenario makes fail, before they reach the simulated service. */
	faults?: SimFault[];
}

/** The next `count` requests to one of `hosts` fail with `status`; with `contains`, only one that holds that text. */
export interface SimFault {
	hosts: readonly string[];
	status: number;
	count: number;
	contains?: string;
}

/** Whether the request holds `text`, in its URL, query or body. Gmail sends a message as base64url text. */
function requestHolds(sent: GuardedRequest, text: string): boolean {
	let seen: string;
	try {
		const form = sent.library === 'legacy' ? sent.options.form : undefined;
		seen = JSON.stringify([targetOf(sent).href, sent.options.qs, sent.options.body, form]);
	} catch {
		return false;
	}
	if (seen.includes(text)) return true;
	return (seen.match(/[\w-]{24,}/g) ?? []).some((chunk) =>
		Buffer.from(chunk, 'base64url').toString('utf8').includes(text),
	);
}

/**
 * Whether a request, as a node hands it to a request helper, goes to a simulated service
 * that answers in this run. A request with no absolute URL does not.
 */
export function isSimRequest(
	requestOptions: IHttpRequestOptions,
	simHosts: readonly string[],
): boolean {
	try {
		return isSimHost(targetOf({ library: 'axios', options: requestOptions }).hostname, simHosts);
	} catch {
		return false;
	}
}

/**
 * The request guard of one simulated-services eval run. Core asks it just before it sends a
 * request of the run, after credential auth and signing, so the request is the one production
 * sends. The run's tenant of the AI Gym answers a request to a simulated service, in this
 * process. The run's LLM mock answers every other request before it gets here, so a request
 * to another host is refused and recorded: it must never reach the network.
 */
export function createSimRequestGuard(options: SimRequestGuardOptions): NodeRequestGuard {
	const faults = (options.faults ?? []).map((fault) => ({ ...fault }));
	return async (_requestOptions, _node, sent) => {
		const url = targetOf(sent);
		if (!isSimHost(url.hostname, options.simHosts)) {
			options.refusedHosts.add(url.host);
			throw new OperationalError(
				`The simulated services do not serve ${url.host}, so the request was not sent`,
			);
		}
		const fault = faults.find(
			(f) =>
				f.count > 0 &&
				isSimHost(url.hostname, f.hosts) &&
				(f.contains === undefined || requestHolds(sent, f.contains)),
		);
		if (fault) {
			fault.count--;
			return {
				statusCode: fault.status,
				headers: {
					'content-type': 'application/json',
					...(fault.status === 429 ? { 'retry-after': '1' } : {}),
				},
				body: { error: { code: fault.status, message: 'The scenario makes this request fail' } },
			};
		}
		return await sendInTenant(sent, options.tenant, url.hostname);
	};
}
