import { isIP } from 'node:net';

const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

function isPrivateIpv4(address: string): boolean {
	const [a, b] = address.split('.').map(Number);
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 100 && b >= 64 && b <= 127)
	);
}

function isPrivateIpv6(address: string): boolean {
	const lower = address.toLowerCase();
	return (
		lower === '::' ||
		lower === '::1' ||
		lower.startsWith('fc') ||
		lower.startsWith('fd') ||
		lower.startsWith('fe80:')
	);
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

	const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
	if (host === 'localhost' || LOCAL_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
		return false;
	}
	switch (isIP(host)) {
		case 4:
			return !isPrivateIpv4(host);
		case 6:
			return !isPrivateIpv6(host);
		default:
			// A name without a dot, such as a Docker service name, resolves only locally.
			return host.includes('.');
	}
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
