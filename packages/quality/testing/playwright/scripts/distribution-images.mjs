// @ts-check

const CAPABILITY_SERVICES = {
	'community-packages': ['npmRegistry'],
	'dynamic-credentials': ['keycloak'],
	email: ['mailpit'],
	'lightweight-integrations': ['mailpit', 'vault', 'gym'],
	agents: [],
	'agent-chat-modes': [],
	'db-reset': [],
	'workflow-publication': [],
	'external-secrets': ['localstack'],
	kafka: ['kafka'],
	kent: ['kent'],
	observability: ['victoriaLogs', 'victoriaMetrics', 'vector'],
	oidc: ['keycloak'],
	proxy: ['proxy'],
	'ai-replay': ['proxy'],
	'service-accounts': [],
	'source-control': ['gitea'],
	'trusted-sources': ['keycloak'],
};

const SERVICE_IMAGES = {
	azurite: ['azurite'],
	cadvisor: ['cadvisor'],
	cloudflared: ['cloudflared'],
	gitea: ['gitea'],
	gym: ['gym'],
	kafka: ['kafka'],
	kent: [],
	keycloak: ['keycloak'],
	litellm: ['litellm', 'caddy'],
	loadBalancer: ['caddy'],
	localstack: ['localstack'],
	mailpit: ['mailpit'],
	mockServer: ['mockserver'],
	mysql: ['mysql'],
	ngrok: ['ngrok'],
	npmRegistry: ['verdaccio'],
	enginePostgres: ['postgres'],
	engineTaskRunner: ['taskRunner'],
	postgres: ['postgres'],
	postgresExporter: ['postgresExporter'],
	proxy: ['mockserver'],
	redis: ['redis'],
	redisCluster: ['redis'],
	sandbox: ['sandboxApi', 'sandboxRunner', 'sandboxSandbox'],
	taskRunner: ['taskRunner'],
	tracing: ['jaeger', 'n8nTracer'],
	vault: ['vault'],
	vector: ['vector'],
	victoriaLogs: ['victoriaLogs'],
	victoriaMetrics: ['victoriaMetrics'],
};

const BASE_IMAGES = ['postgres', 'redis', 'caddy', 'n8n', 'taskRunner'];

export function getRequiredImages(capabilities, services) {
	const images = new Set(BASE_IMAGES);
	const addServiceImages = (service) => {
		const serviceImages = SERVICE_IMAGES[service];
		if (!serviceImages) throw new Error(`No Docker image mapping for service "${service}"`);
		for (const image of serviceImages) images.add(image);
	};
	for (const capability of capabilities) {
		const capabilityServices = CAPABILITY_SERVICES[capability];
		if (!capabilityServices) {
			throw new Error(`No Docker image mapping for capability "${capability}"`);
		}
		for (const service of capabilityServices) addServiceImages(service);
	}
	for (const service of services) addServiceImages(service);
	return [...images].sort();
}
