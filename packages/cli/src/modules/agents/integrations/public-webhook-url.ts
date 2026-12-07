import { SSRF_DEFAULT_BLOCKED_IP_RANGES } from '@n8n/config';
import { BlockList, isIP } from 'node:net';

const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

/**
 * Private, loopback, link-local and reserved ranges. n8n's default SSRF
 * blocklist already lists the addresses that the internet cannot reach, so it
 * is reused here, not the configurable N8N_SSRF_BLOCKED_IP_RANGES.
 */
const nonPublicIps = new BlockList();
for (const range of SSRF_DEFAULT_BLOCKED_IP_RANGES) {
	const [network, prefix] = range.split('/');
	nonPublicIps.addSubnet(network, Number(prefix), isIP(network) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Whether a platform on the internet, such as Slack, can send events to this
 * base URL. That needs HTTPS and a host outside this machine and its private
 * network. The check uses only the URL: it does not resolve DNS or send a
 * request, so a public name that points to a private address passes.
 */
export function isPublicWebhookBaseUrl(baseUrl: string): boolean {
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		return false;
	}
	if (url.protocol !== 'https:') return false;

	// `URL` keeps the brackets of an IPv6 host and a trailing root dot (`localhost.`).
	const host = url.hostname
		.toLowerCase()
		.replace(/^\[|\]$/g, '')
		.replace(/\.+$/, '');
	if (host === 'localhost' || LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
		return false;
	}
	const family = isIP(host);
	// BlockList also matches IPv4-mapped IPv6 addresses against the IPv4 ranges.
	if (family !== 0) return !nonPublicIps.check(host, family === 6 ? 'ipv6' : 'ipv4');
	// A name without a dot, such as a Docker service name, resolves only locally.
	return host.includes('.');
}

/** What the Agent Builder tells the user when a channel cannot get events at this URL. */
export function publicWebhookUrlWarning(channelLabel: string, webhookBaseUrl: string): string {
	return (
		`${channelLabel} sends its events to this n8n instance at ${webhookBaseUrl}. ` +
		`${channelLabel} cannot reach this URL from the internet, because it is not a public HTTPS URL. ` +
		`The channel can be set up and the Agent published, but the Agent gets no messages from ${channelLabel}. ` +
		'To fix this, set N8N_WEBHOOK_URL to a public HTTPS URL for this instance, for example through a tunnel, and restart n8n. ' +
		`Then set up the ${channelLabel} channel again, so that ${channelLabel} gets the new URL.`
	);
}
