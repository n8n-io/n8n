import { isIP } from 'node:net';
import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { GenericContainer } from 'testcontainers';

import {
	createPrivateCa,
	formatSubjectAltName,
	normalizeSubjectAltNames,
	validateLeafName,
	type PrivateCaFixture,
} from '../helpers/tls-certs';
import { createReadinessProbe, createSilentLogConsumer } from '../helpers/utils';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { ServiceResult, StartContext } from './types';

const MAX_PORT = 65535;
const TLS_PROXY_STARTUP_TIMEOUT_MS = 60_000;
const TLS_PROXY_READ_TIMEOUT_MS = 500;

export const DEFAULT_TLS_PROXY_HOSTNAME = 'tls-proxy';
export const DEFAULT_TLS_PROXY_PORT = 8443;
export const DEFAULT_TLS_PROXY_SANS = [
	`DNS:${DEFAULT_TLS_PROXY_HOSTNAME}`,
	'DNS:localhost',
	'IP:127.0.0.1',
] as const;
export const TLS_PROXY_READINESS_PATH = '/__tls_proxy_healthz';
export const TLS_PROXY_CERT_PATH = '/etc/caddy/tls/server.crt';
export const TLS_PROXY_KEY_PATH = '/etc/caddy/tls/server.key';

const UNSAFE_CADDY_TOKEN_PATTERN = /[\s{}"'`#;\\]/;

function hasControlCharacter(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function validatePort(port: number, label: string): number {
	if (!Number.isInteger(port) || port <= 0 || port > MAX_PORT) {
		throw new Error(`Invalid ${label}: ${String(port)} (expected integer 1..${MAX_PORT})`);
	}
	return port;
}

function sameSubjectAltNames(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value) => b.includes(value));
}

/** Validate a DNS network alias for the TLS proxy container and its CA leaf name. */
export function validateTlsProxyHostname(hostname: string): string {
	if (
		hostname.length === 0 ||
		hostname.startsWith('*.') ||
		hostname.includes(':') ||
		isIP(hostname) !== 0
	) {
		throw new Error(
			`Invalid TLS proxy hostname "${hostname}": expected a DNS hostname such as "${DEFAULT_TLS_PROXY_HOSTNAME}"`,
		);
	}

	// Verify both CA leaf filename safety and DNS SAN validity.
	try {
		validateLeafName(hostname);
		formatSubjectAltName(`DNS:${hostname}`);
	} catch {
		throw new Error(
			`Invalid TLS proxy hostname "${hostname}": expected a DNS hostname without spaces, wildcards, or "ca"`,
		);
	}

	return hostname;
}

/** Validate and normalize an HTTP(S) upstream origin for Caddy `reverse_proxy`. */
export function validateTlsProxyUpstream(upstream: string): string {
	if (
		upstream.length === 0 ||
		UNSAFE_CADDY_TOKEN_PATTERN.test(upstream) ||
		hasControlCharacter(upstream)
	) {
		throw new Error(
			`Invalid TLS proxy upstream "${upstream}": expected an http:// or https:// origin without whitespace or Caddyfile syntax characters`,
		);
	}

	let parsed: URL;
	try {
		parsed = new URL(upstream);
	} catch {
		throw new Error(
			`Invalid TLS proxy upstream "${upstream}": expected a valid http:// or https:// URL`,
		);
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new Error(
			`Invalid TLS proxy upstream "${upstream}": protocol must be "http:" or "https:"`,
		);
	}

	if (parsed.username.length > 0 || parsed.password.length > 0) {
		throw new Error(`Invalid TLS proxy upstream "${upstream}": credentials are not supported`);
	}

	if ((parsed.pathname !== '' && parsed.pathname !== '/') || parsed.search || parsed.hash) {
		throw new Error(
			`Invalid TLS proxy upstream "${upstream}": expected an origin (scheme://host[:port]) without path, query, or fragment`,
		);
	}

	return parsed.origin;
}

export interface TlsProxyOptions {
	/**
	 * Existing private CA fixture to reuse or issue the TLS proxy server leaf certificate from.
	 * When omitted, an ephemeral CA is created and removed automatically on `stack.stop()`.
	 */
	ca?: PrivateCaFixture;
	/**
	 * Docker network alias (and leaf certificate name) for the TLS proxy container.
	 * Defaults to `'tls-proxy'`.
	 */
	hostname?: string;
	/**
	 * Subject Alternative Names for the TLS proxy server certificate.
	 * Replaces the default list `[DNS:<hostname>, 'DNS:localhost', 'IP:127.0.0.1']`.
	 * Include `DNS:<hostname>` unless you intentionally test a hostname mismatch, and
	 * keep `'DNS:localhost'` / `'IP:127.0.0.1'` if probing over localhost.
	 */
	subjectAltNames?: readonly string[];
	/** Internal HTTPS port inside the container. Defaults to `8443`. */
	port?: number;
	/**
	 * Optional HTTP or HTTPS upstream origin to reverse-proxy behind the private-CA TLS listener
	 * (for example `'http://proxyserver:1080'` or `'https://upstream:8443'`).
	 * When omitted, serves built-in JSON endpoints over HTTPS directly.
	 */
	upstream?: string;
	/**
	 * When `upstream` uses `https://`, skip TLS verification when dialing the upstream.
	 * Useful for re-signing an upstream that uses its own test certificate.
	 * Defaults to `false`. Requires an `https://` `upstream`.
	 */
	upstreamInsecureSkipVerify?: boolean;
	/**
	 * Mount this proxy's private CA certificate into `/opt/custom-certificates` on n8n containers.
	 * Defaults to `false`, so n8n trusts the private CA only when explicitly enabled.
	 */
	mountCaCert?: boolean;
}

export interface ResolvedTlsProxyOptions {
	ca?: PrivateCaFixture;
	hostname: string;
	subjectAltNames: readonly string[];
	hasExplicitSubjectAltNames: boolean;
	port: number;
	upstream?: string;
	upstreamInsecureSkipVerify: boolean;
	mountCaCert: boolean;
}

export interface TlsProxyMeta {
	host: string;
	port: number;
	hostPort: number;
	/** HTTPS base URL reachable from inside n8n containers (for example `https://tls-proxy:8443`). */
	internalUrl: string;
	/** HTTPS health endpoint reachable from inside n8n containers (for example `https://tls-proxy:8443/__tls_proxy_healthz`). */
	healthUrl: string;
	/** Host-mapped HTTPS base URL reachable from the test process. */
	url: string;
	caCertFile: string;
	caCertPem: string;
	serverCertFile: string;
	serverCertPem: string;
	serverKeyFile: string;
	subjectAltNames: readonly string[];
	upstream?: string;
	mountCaCert: boolean;
}

export type TlsProxyResult = ServiceResult<TlsProxyMeta>;

/** Validate and normalize the opt-in `tlsProxy` stack option. Returns `undefined` when off. */
export function resolveTlsProxyOptions(
	option: boolean | TlsProxyOptions | undefined,
): ResolvedTlsProxyOptions | undefined {
	if (!option) return undefined;

	if (option === true) {
		return {
			hostname: DEFAULT_TLS_PROXY_HOSTNAME,
			subjectAltNames: [...DEFAULT_TLS_PROXY_SANS],
			hasExplicitSubjectAltNames: false,
			port: DEFAULT_TLS_PROXY_PORT,
			upstream: undefined,
			upstreamInsecureSkipVerify: false,
			mountCaCert: false,
		};
	}

	const hostname = validateTlsProxyHostname(option.hostname ?? DEFAULT_TLS_PROXY_HOSTNAME);
	const port = validatePort(option.port ?? DEFAULT_TLS_PROXY_PORT, 'TLS proxy port');
	const defaultSans = [`DNS:${hostname}`, 'DNS:localhost', 'IP:127.0.0.1'];
	const hasExplicitSubjectAltNames = option.subjectAltNames !== undefined;
	const subjectAltNames = hasExplicitSubjectAltNames
		? normalizeSubjectAltNames(option.subjectAltNames!)
		: defaultSans;

	const existingLeaf = option.ca?.leaves[hostname];
	if (
		existingLeaf &&
		hasExplicitSubjectAltNames &&
		!sameSubjectAltNames(existingLeaf.subjectAltNames, subjectAltNames)
	) {
		throw new Error(
			`Provided CA already has a "${hostname}" leaf certificate with SANs [${existingLeaf.subjectAltNames.join(', ')}], which conflicts with requested SANs [${subjectAltNames.join(', ')}]`,
		);
	}

	const upstream =
		option.upstream !== undefined ? validateTlsProxyUpstream(option.upstream) : undefined;
	const upstreamInsecureSkipVerify = option.upstreamInsecureSkipVerify ?? false;
	if (upstreamInsecureSkipVerify && !upstream?.startsWith('https://')) {
		throw new Error('tlsProxy.upstreamInsecureSkipVerify requires an https:// upstream URL');
	}

	return {
		ca: option.ca,
		hostname,
		subjectAltNames: existingLeaf ? existingLeaf.subjectAltNames : subjectAltNames,
		hasExplicitSubjectAltNames,
		port,
		upstream,
		upstreamInsecureSkipVerify,
		mountCaCert: option.mountCaCert ?? false,
	};
}

/**
 * Select a Caddy `default_sni` value from normalized SANs so TLS clients connecting via IP
 * (which omit SNI per RFC 6066) still receive the manual private-CA leaf certificate.
 */
export function selectDefaultSni(subjectAltNames: readonly string[]): string | undefined {
	const dnsSans = subjectAltNames
		.filter((entry) => entry.startsWith('DNS:'))
		.map((entry) => entry.slice(4));
	const concreteDns = dnsSans.find((host) => !host.startsWith('*.'));
	if (concreteDns) return concreteDns;

	const wildcardDns = dnsSans.find((host) => host.startsWith('*.'));
	if (wildcardDns) return `default.${wildcardDns.slice(2)}`;

	const ipSan = subjectAltNames.find((entry) => entry.startsWith('IP:'));
	return ipSan ? ipSan.slice(3) : undefined;
}

/** Build the Caddyfile for the private-CA HTTPS target or TLS-re-signing reverse proxy. */
export function buildTlsProxyCaddyfile(options: {
	port: number;
	defaultSni?: string;
	certFile?: string;
	keyFile?: string;
	upstream?: string;
	upstreamInsecureSkipVerify?: boolean;
}): string {
	const port = validatePort(options.port, 'TLS proxy port');
	const certFile = options.certFile ?? TLS_PROXY_CERT_PATH;
	const keyFile = options.keyFile ?? TLS_PROXY_KEY_PATH;
	for (const [label, filePath] of [
		['certFile', certFile],
		['keyFile', keyFile],
	] as const) {
		if (
			filePath.length === 0 ||
			UNSAFE_CADDY_TOKEN_PATTERN.test(filePath) ||
			hasControlCharacter(filePath)
		) {
			throw new Error(`Invalid Caddy ${label} path "${filePath}"`);
		}
	}
	const upstream =
		options.upstream !== undefined ? validateTlsProxyUpstream(options.upstream) : undefined;
	const upstreamInsecureSkipVerify = options.upstreamInsecureSkipVerify ?? false;

	if (upstreamInsecureSkipVerify && !upstream?.startsWith('https://')) {
		throw new Error('tlsProxy.upstreamInsecureSkipVerify requires an https:// upstream URL');
	}

	const globalLines = ['\tauto_https off', '\tadmin off'];
	if (options.defaultSni) {
		if (
			UNSAFE_CADDY_TOKEN_PATTERN.test(options.defaultSni) ||
			hasControlCharacter(options.defaultSni)
		) {
			throw new Error(`Invalid Caddy default_sni value "${options.defaultSni}"`);
		}
		globalLines.push(`\tdefault_sni ${options.defaultSni}`);
		globalLines.push(`\tfallback_sni ${options.defaultSni}`);
	}

	let mainHandlerLines: string[];
	if (!upstream) {
		mainHandlerLines = [
			'\t\theader Content-Type application/json',
			'\t\trespond `{"status":"ok","service":"tls-proxy"}` 200',
		];
	} else if (upstream.startsWith('https://')) {
		mainHandlerLines = [
			`\t\treverse_proxy ${upstream} {`,
			'\t\t\theader_up Host {upstream_hostport}',
			...(upstreamInsecureSkipVerify
				? ['\t\t\ttransport http {', '\t\t\t\ttls_insecure_skip_verify', '\t\t\t}']
				: []),
			'\t\t}',
		];
	} else {
		mainHandlerLines = [`\t\treverse_proxy ${upstream}`];
	}

	return [
		'{',
		...globalLines,
		'}',
		'',
		`https://:${port} {`,
		`\ttls ${certFile} ${keyFile}`,
		'',
		`\thandle ${TLS_PROXY_READINESS_PATH} {`,
		'\t\theader Content-Type application/json',
		'\t\trespond `{"status":"ok"}` 200',
		'\t}',
		'',
		'\thandle {',
		...mainHandlerLines,
		'\t}',
		'}',
		'',
	].join('\n');
}

export interface TlsProxyUrls {
	internalUrl: string;
	healthUrl: string;
	url: string;
}

/** Build internal, readiness health, and host-mapped HTTPS URLs for the TLS proxy. */
export function buildTlsProxyUrls(
	hostname: string,
	port: number,
	host: string,
	hostPort: number,
): TlsProxyUrls {
	const internalUrl = `https://${hostname}:${port}`;
	return {
		internalUrl,
		healthUrl: `${internalUrl}${TLS_PROXY_READINESS_PATH}`,
		url: `https://${host}:${hostPort}`,
	};
}

/** Build the Docker container name for the TLS proxy container. */
export function buildTlsProxyContainerName(
	projectName: string,
	hostname = DEFAULT_TLS_PROXY_HOSTNAME,
): string {
	return hostname === DEFAULT_TLS_PROXY_HOSTNAME
		? `${projectName}-${DEFAULT_TLS_PROXY_HOSTNAME}`
		: `${projectName}-${DEFAULT_TLS_PROXY_HOSTNAME}-${hostname}-proxy`;
}

/**
 * Start a Caddy container serving HTTPS signed by a private CA.
 * Does not configure `NODE_EXTRA_CA_CERTS` or `NODE_TLS_REJECT_UNAUTHORIZED`, so n8n
 * trusts this endpoint only when the CA certificate is mounted into `/opt/custom-certificates`.
 */
export async function startTlsProxy(
	network: StartedNetwork,
	projectName: string,
	options: ResolvedTlsProxyOptions,
	ctx?: Pick<StartContext, 'registerContainer' | 'registerPath'>,
): Promise<TlsProxyResult> {
	const { consumer, throwWithLogs } = createSilentLogConsumer();

	let ownedCa: PrivateCaFixture | undefined;

	try {
		const ca =
			options.ca ??
			createPrivateCa({
				tempDirPrefix: `${projectName}-tls-proxy-`,
				leaves: { [options.hostname]: options.subjectAltNames },
			});
		if (!options.ca) {
			ownedCa = ca;
			ctx?.registerPath?.(ca.dir);
		}

		const leaf =
			ca.leaves[options.hostname] ?? ca.issueLeaf(options.hostname, options.subjectAltNames);
		const caddyfile = buildTlsProxyCaddyfile({
			port: options.port,
			defaultSni: selectDefaultSni(leaf.subjectAltNames),
			upstream: options.upstream,
			upstreamInsecureSkipVerify: options.upstreamInsecureSkipVerify,
		});

		const { strategy: waitStrategy } = createReadinessProbe(
			TLS_PROXY_READINESS_PATH,
			options.port,
			{
				tls: true,
				startupTimeoutMs: TLS_PROXY_STARTUP_TIMEOUT_MS,
				readTimeoutMs: TLS_PROXY_READ_TIMEOUT_MS,
			},
		);

		const container = await new GenericContainer(TEST_CONTAINER_IMAGES.caddy)
			.withNetwork(network)
			.withNetworkAliases(options.hostname)
			.withExposedPorts(options.port)
			.withCopyFilesToContainer([
				{ source: leaf.certFile, target: TLS_PROXY_CERT_PATH, mode: 0o644 },
				{ source: leaf.keyFile, target: TLS_PROXY_KEY_PATH, mode: 0o644 },
			])
			.withCopyContentToContainer([
				{ content: caddyfile, target: '/etc/caddy/Caddyfile', mode: 0o644 },
			])
			.withWaitStrategy(waitStrategy)
			.withLabels({
				'com.docker.compose.project': projectName,
				'com.docker.compose.service': options.hostname,
			})
			.withName(buildTlsProxyContainerName(projectName, options.hostname))
			.withLogConsumer(consumer)
			.start();

		ctx?.registerContainer?.(container);

		const hostPort = container.getMappedPort(options.port);
		const { internalUrl, healthUrl, url } = buildTlsProxyUrls(
			options.hostname,
			options.port,
			container.getHost(),
			hostPort,
		);

		return {
			container,
			meta: {
				host: options.hostname,
				port: options.port,
				hostPort,
				internalUrl,
				healthUrl,
				url,
				caCertFile: ca.caCertFile,
				caCertPem: ca.caCertPem,
				serverCertFile: leaf.certFile,
				serverCertPem: leaf.certPem,
				serverKeyFile: leaf.keyFile,
				subjectAltNames: leaf.subjectAltNames,
				...(options.upstream ? { upstream: options.upstream } : {}),
				mountCaCert: options.mountCaCert,
			},
		};
	} catch (error: unknown) {
		if (ownedCa && !ctx?.registerPath) {
			ownedCa.cleanup();
		}
		return throwWithLogs(error);
	}
}

/** Convenience accessor for a running private-CA HTTPS target / TLS-re-signing proxy. */
export class TlsProxyHelper {
	constructor(
		readonly container: StartedTestContainer,
		readonly meta: TlsProxyMeta,
	) {}

	get host(): string {
		return this.meta.host;
	}

	get port(): number {
		return this.meta.port;
	}

	get hostPort(): number {
		return this.meta.hostPort;
	}

	get internalUrl(): string {
		return this.meta.internalUrl;
	}

	get healthUrl(): string {
		return this.meta.healthUrl;
	}

	get url(): string {
		return this.meta.url;
	}

	get caCertFile(): string {
		return this.meta.caCertFile;
	}

	get caCertPem(): string {
		return this.meta.caCertPem;
	}

	get serverCertFile(): string {
		return this.meta.serverCertFile;
	}

	get serverCertPem(): string {
		return this.meta.serverCertPem;
	}

	get serverKeyFile(): string {
		return this.meta.serverKeyFile;
	}

	get subjectAltNames(): readonly string[] {
		return this.meta.subjectAltNames;
	}

	get upstream(): string | undefined {
		return this.meta.upstream;
	}

	get mountCaCert(): boolean {
		return this.meta.mountCaCert;
	}

	/** Build an HTTPS URL under `internalUrl` for requests sent from inside n8n containers. */
	internalEndpoint(path = '/'): string {
		return `${this.meta.internalUrl}/${path.replace(/^\/+/, '')}`;
	}

	/** Build an HTTPS URL under `url` for requests sent from the test process. */
	endpoint(path = '/'): string {
		return `${this.meta.url}/${path.replace(/^\/+/, '')}`;
	}
}
