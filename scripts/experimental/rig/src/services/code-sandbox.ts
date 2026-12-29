import { servicePort, type Topology } from '../config/env-yaml';

// Fixed keys, like the Postgres password: the API listens on localhost only.
export const CODE_SANDBOX_API_KEY = 'rig-code-sandbox-api-key';
export const CODE_SANDBOX_VOLUME_PUBLISHER_KEY = 'rig-code-sandbox-volume-publisher-key';
const RUNNER_API_KEY = 'rig-code-sandbox-runner-key';
const REGISTRATION_TOKEN = 'rig-code-sandbox-registration-token';

// The compose service names are also the TLS names of the certificates.
const API_HOST = 'sandbox-api';
const RUNNER_HOST = 'sandbox-runner';
const API_HTTP_PORT = 8080;

const IMAGE_REPOSITORY = 'n8nio/n8n-sandbox-service';

function sandboxImage(component: 'api' | 'runner-dind' | 'code-base', version: string): string {
	return `${IMAGE_REPOSITORY}-${component}:${version}`;
}

/** The URL where n8n reaches the sandbox service API. */
export function codeSandboxUrl(topology: Topology): string {
	return `http://127.0.0.1:${servicePort(topology, 'sandbox-api')}`;
}

/**
 * The compose services and volumes of a local sandbox service with one Docker
 * runner that creates code sandboxes only. A one-shot `sandbox-certs` service
 * creates the mTLS certificates between the API and the runner, and keeps them
 * in a volume.
 */
export function codeSandboxCompose(
	topology: Topology,
	options: {
		containerName: (service: string) => string;
		volumeName: (volume: string) => string;
		labels: Record<string, string>;
	},
): { services: Record<string, unknown>; volumes: Record<string, unknown> } {
	const { version } = topology.codeSandbox;
	const { containerName, volumeName, labels } = options;
	const apiImage = sandboxImage('api', version);

	const services = {
		'sandbox-certs': {
			image: apiImage,
			container_name: containerName('sandbox-certs'),
			labels,
			user: '0:0',
			entrypoint: ['sh', '-c'],
			command: [
				`bootstrap-mtls.sh --out-dir /tls --api-san ${API_HOST} --control-sans ${RUNNER_HOST} --world-readable && chown -R sandbox-api:sandbox-api /tls/api && chmod -R a+rX /tls`,
			],
			volumes: ['sandbox-tls:/tls'],
		},
		'sandbox-api': {
			image: apiImage,
			container_name: containerName('sandbox-api'),
			labels,
			depends_on: { 'sandbox-certs': { condition: 'service_completed_successfully' } },
			environment: {
				SANDBOX_API_KEYS: CODE_SANDBOX_API_KEY,
				SANDBOX_API_RUNNER_API_KEY: RUNNER_API_KEY,
				SANDBOX_API_RUNNER_REGISTRATION_TOKEN: REGISTRATION_TOKEN,
				SANDBOX_API_CODE_SANDBOXES_ENABLED: 'true',
				SANDBOX_API_VOLUME_STORE: 'local',
				SANDBOX_API_VOLUME_LOCAL_URL: `https://${API_HOST}:8443`,
				SANDBOX_API_VOLUME_PUBLISHER_KEYS: CODE_SANDBOX_VOLUME_PUBLISHER_KEY,
				SANDBOX_API_GRPC_TLS_CERT_FILE: '/tls/api/grpc-server.crt',
				SANDBOX_API_GRPC_TLS_KEY_FILE: '/tls/api/grpc-server.key',
				SANDBOX_API_GRPC_TLS_CLIENT_CA_FILE: '/tls/api/ca.crt',
				SANDBOX_API_RUNNER_CONTROL_GRPC_TLS_CA_FILE: '/tls/api/ca.crt',
				SANDBOX_API_RUNNER_CONTROL_GRPC_TLS_CERT_FILE: '/tls/api/control-grpc-api-client.crt',
				SANDBOX_API_RUNNER_CONTROL_GRPC_TLS_KEY_FILE: '/tls/api/control-grpc-api-client.key',
				SANDBOX_API_RUNNER_CONTROL_GRPC_TLS_SERVER_NAME: RUNNER_HOST,
			},
			ports: [`127.0.0.1:${servicePort(topology, 'sandbox-api')}:${API_HTTP_PORT}`],
			// The data volume keeps the sandboxes and the published runtime volumes after a stop.
			volumes: ['sandbox-tls:/tls:ro', 'sandbox-api-data:/var/lib/n8n-sandbox-api'],
			healthcheck: {
				test: ['CMD', 'wget', '-qO-', `http://localhost:${API_HTTP_PORT}/healthz`],
				interval: '1s',
				timeout: '3s',
				retries: 60,
			},
		},
		'sandbox-runner': {
			image: sandboxImage('runner-dind', version),
			container_name: containerName('sandbox-runner'),
			labels,
			// Docker in Docker. The runner publishes no port.
			privileged: true,
			// The runner removes its sandboxes before dockerd stops.
			stop_grace_period: '90s',
			depends_on: { 'sandbox-api': { condition: 'service_healthy' } },
			environment: {
				SANDBOX_RUNNER_ID: `${RUNNER_HOST}-1`,
				SANDBOX_RUNNER_API_KEYS: RUNNER_API_KEY,
				SANDBOX_RUNNER_REGISTRATION_TOKEN: REGISTRATION_TOKEN,
				SANDBOX_RUNNER_API_GRPC_ADDR: `${API_HOST}:9090`,
				SANDBOX_RUNNER_HTTP_BASE_URL: `https://${RUNNER_HOST}:8080`,
				SANDBOX_RUNNER_CONTROL_GRPC_LISTEN_ADDR: ':9091',
				SANDBOX_RUNNER_CONTROL_GRPC_ADVERTISE_ADDR: `${RUNNER_HOST}:9091`,
				SANDBOX_RUNNER_SANDBOX_KINDS: 'code',
				SANDBOX_RUNNER_DOCKER_CODE_IMAGE: sandboxImage('code-base', version),
				SANDBOX_RUNNER_REGISTRATION_GRPC_CA_FILE: '/tls/runner/ca.crt',
				SANDBOX_RUNNER_REGISTRATION_GRPC_CERT_FILE: '/tls/runner/grpc-client.crt',
				SANDBOX_RUNNER_REGISTRATION_GRPC_KEY_FILE: '/tls/runner/grpc-client.key',
				SANDBOX_RUNNER_REGISTRATION_GRPC_SERVER_NAME: API_HOST,
				SANDBOX_RUNNER_CONTROL_GRPC_TLS_CERT_FILE: '/tls/runner/control-grpc-server.crt',
				SANDBOX_RUNNER_CONTROL_GRPC_TLS_KEY_FILE: '/tls/runner/control-grpc-server.key',
				SANDBOX_RUNNER_CONTROL_GRPC_TLS_CLIENT_CA_FILE: '/tls/runner/ca.crt',
			},
			// The Docker data of the runner keeps the code base image after a stop.
			volumes: ['sandbox-tls:/tls:ro', 'sandbox-docker:/var/lib/docker'],
			// Ready after it registers with the API and has the code base image.
			healthcheck: {
				test: [
					'CMD',
					'wget',
					'-q',
					'-O',
					'/dev/null',
					'--no-check-certificate',
					'https://localhost:8080/readyz',
				],
				interval: '1s',
				timeout: '3s',
				retries: 60,
				start_period: '120s',
			},
		},
	};

	const volumes = Object.fromEntries(
		['sandbox-tls', 'sandbox-api-data', 'sandbox-docker'].map((volume) => [
			volume,
			{ name: volumeName(volume), labels },
		]),
	);

	return { services, volumes };
}
