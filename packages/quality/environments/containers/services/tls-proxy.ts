import type { StartedNetwork, StartedTestContainer } from 'testcontainers';
import { GenericContainer } from 'testcontainers';

import {
	createPrivateCa,
	normalizeSubjectAltNames,
	type PrivateCaFixture,
} from '../helpers/tls-certs';
import { createReadinessProbe, createSilentLogConsumer } from '../helpers/utils';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import type { ServiceResult, StartContext } from './types';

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

export interface TlsProxyOptions {
	/** Existing private CA fixture to issue or reuse the server leaf cert from. */
	ca?: PrivateCaFixture;
	/** Docker network alias and leaf certificate name. Defaults to `'tls-proxy'`. */
	hostname?: string;
	/** Replaces the default SAN list `[DNS:<hostname>, 'DNS:localhost', 'IP:127.0.0.1']`. */
	subjectAltNames?: readonly string[];
	/** Internal HTTPS port inside the container. Defaults to `8443`. */
	port?: number;
	/** Mount this proxy's CA into `/opt/custom-certificates` on n8n containers. Defaults to `false`. */
	mountCaCert?: boolean;
}

export interface ResolvedTlsProxyOptions {
	ca?: PrivateCaFixture;
	hostname: string;
	subjectAltNames: readonly string[];
	port: number;
	mountCaCert: boolean;
}

export interface TlsProxyMeta {
	host: string;
	port: number;
	hostPort: number;
	internalUrl: string;
	healthUrl: string;
	url: string;
	caCertFile: string;
	caCertPem: string;
	serverCertFile: string;
	serverCertPem: string;
	serverKeyFile: string;
	subjectAltNames: readonly string[];
	mountCaCert: boolean;
}

export type TlsProxyResult = ServiceResult<TlsProxyMeta>;

function sameSubjectAltNames(a: readonly string[], b: readonly string[]): boolean {
	const setA = new Set(a);
	const setB = new Set(b);
	return setA.size === setB.size && [...setA].every((value) => setB.has(value));
}

/** Resolve the opt-in `tlsProxy` stack option. Returns `undefined` when off. */
export function resolveTlsProxyOptions(
	option: boolean | TlsProxyOptions | undefined,
): ResolvedTlsProxyOptions | undefined {
	if (!option) return undefined;

	if (option === true) {
		return {
			hostname: DEFAULT_TLS_PROXY_HOSTNAME,
			subjectAltNames: [...DEFAULT_TLS_PROXY_SANS],
			port: DEFAULT_TLS_PROXY_PORT,
			mountCaCert: false,
		};
	}

	const hostname = option.hostname ?? DEFAULT_TLS_PROXY_HOSTNAME;
	const existingLeaf = option.ca?.leaves[hostname];
	const requestedSans =
		option.subjectAltNames !== undefined
			? normalizeSubjectAltNames(option.subjectAltNames)
			: undefined;

	if (
		existingLeaf &&
		requestedSans &&
		!sameSubjectAltNames(existingLeaf.subjectAltNames, requestedSans)
	) {
		throw new Error(
			`Provided CA already has a "${hostname}" leaf certificate with SANs [${existingLeaf.subjectAltNames.join(', ')}], which conflicts with requested SANs [${requestedSans.join(', ')}]`,
		);
	}

	const subjectAltNames = existingLeaf?.subjectAltNames ??
		requestedSans ?? [`DNS:${hostname}`, 'DNS:localhost', 'IP:127.0.0.1'];

	return {
		ca: option.ca,
		hostname,
		subjectAltNames,
		port: option.port ?? DEFAULT_TLS_PROXY_PORT,
		mountCaCert: option.mountCaCert ?? false,
	};
}

/** Pick a Caddy `default_sni` so IP-based TLS probes (no SNI) still receive the private-CA cert. */
function selectDefaultSni(subjectAltNames: readonly string[]): string | undefined {
	const dnsSans = subjectAltNames
		.filter((entry) => entry.startsWith('DNS:'))
		.map((entry) => entry.slice(4));
	const concreteDns = dnsSans.find((host) => !host.startsWith('*.'));
	if (concreteDns) return concreteDns;
	if (dnsSans[0]) return `default.${dnsSans[0].slice(2)}`;
	return subjectAltNames.find((entry) => entry.startsWith('IP:'))?.slice(3);
}

function buildCaddyfile(port: number, defaultSni?: string): string {
	const globalLines = ['\tauto_https off', '\tadmin off'];
	if (defaultSni) {
		globalLines.push(`\tdefault_sni ${defaultSni}`, `\tfallback_sni ${defaultSni}`);
	}

	return [
		'{',
		...globalLines,
		'}',
		'',
		`https://:${port} {`,
		`\ttls ${TLS_PROXY_CERT_PATH} ${TLS_PROXY_KEY_PATH}`,
		'',
		`\thandle ${TLS_PROXY_READINESS_PATH} {`,
		'\t\theader Content-Type application/json',
		'\t\trespond `{"status":"ok"}` 200',
		'\t}',
		'',
		'\thandle {',
		'\t\theader Content-Type application/json',
		'\t\trespond `{"status":"ok","service":"tls-proxy"}` 200',
		'\t}',
		'}',
		'',
	].join('\n');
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
		const caddyfile = buildCaddyfile(options.port, selectDefaultSni(leaf.subjectAltNames));

		const { strategy: waitStrategy } = createReadinessProbe(
			TLS_PROXY_READINESS_PATH,
			options.port,
			{
				tls: true,
				startupTimeoutMs: TLS_PROXY_STARTUP_TIMEOUT_MS,
				readTimeoutMs: TLS_PROXY_READ_TIMEOUT_MS,
			},
		);

		const containerName =
			options.hostname === DEFAULT_TLS_PROXY_HOSTNAME
				? `${projectName}-${DEFAULT_TLS_PROXY_HOSTNAME}`
				: `${projectName}-${DEFAULT_TLS_PROXY_HOSTNAME}-${options.hostname}-proxy`;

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
			.withName(containerName)
			.withLogConsumer(consumer)
			.start();

		ctx?.registerContainer?.(container);

		const hostPort = container.getMappedPort(options.port);
		const internalUrl = `https://${options.hostname}:${options.port}`;

		return {
			container,
			meta: {
				host: options.hostname,
				port: options.port,
				hostPort,
				internalUrl,
				healthUrl: `${internalUrl}${TLS_PROXY_READINESS_PATH}`,
				url: `https://${container.getHost()}:${hostPort}`,
				caCertFile: ca.caCertFile,
				caCertPem: ca.caCertPem,
				serverCertFile: leaf.certFile,
				serverCertPem: leaf.certPem,
				serverKeyFile: leaf.keyFile,
				subjectAltNames: leaf.subjectAltNames,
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

/** Convenience accessor for a running private-CA HTTPS target. */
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
