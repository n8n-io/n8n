import { buildCatalog, classifyNode, indexNodeTypes, staticHost } from '../coverage';
import type { SimService } from '../sim-admin-client';

const service = (slug: string, hosts: string[], n8nTypes: string[] = []): SimService => ({
	slug,
	hosts,
	credentialInfo: n8nTypes.map((n8nType, i) => ({ id: `c${i}`, n8nType, isDefault: i === 0 })),
	modelProvider: false,
	faultFlags: [],
});

const nodeTypes = indexNodeTypes([
	{
		name: 'n8n-nodes-base.slack',
		group: ['output'],
		credentials: [
			{ name: 'slackApi', displayOptions: { show: { authentication: ['accessToken'] } } },
			{ name: 'slackOAuth2Api', displayOptions: { show: { authentication: ['oAuth2'] } } },
		],
	},
	{ name: 'n8n-nodes-base.set', group: ['input'] },
	{ name: 'n8n-nodes-base.scheduleTrigger', group: ['trigger', 'schedule'] },
	{ name: 'n8n-nodes-base.github', group: ['input'], credentials: [{ name: 'githubApi' }] },
	{
		name: 'n8n-nodes-base.gmailTrigger',
		version: [1, 1.1],
		group: ['trigger'],
		polling: true,
		credentials: [
			{ name: 'googleApi', displayOptions: { show: { authentication: ['serviceAccount'] } } },
			{ name: 'gmailOAuth2', displayOptions: { show: { authentication: ['oAuth2'] } } },
		],
		properties: [{ name: 'authentication', default: 'oAuth2' }],
	},
	{
		name: 'n8n-nodes-base.googleDocs',
		version: [1, 2],
		group: ['input'],
		credentials: [
			{ name: 'googleApi', displayOptions: { show: { authentication: ['serviceAccount'] } } },
			{ name: 'googleDocsOAuth2Api', displayOptions: { show: { authentication: ['oAuth2'] } } },
		],
		properties: [
			{
				name: 'authentication',
				default: 'serviceAccount',
				displayOptions: { show: { '@version': [1] } },
			},
			{
				name: 'authentication',
				default: 'oAuth2',
				displayOptions: { show: { '@version': [{ _cnd: { gte: 2 } }] } },
			},
		],
	},
]);

const catalog = buildCatalog([
	service('slack', ['slack.com', 'hooks.slack.com'], ['slackApi']),
	service('shop', ['*.myshopify.com']),
	service('gmail', ['gmail.googleapis.com'], ['gmailOAuth2']),
	service('sheets', ['sheets.googleapis.com'], ['googleSheetsOAuth2Api', 'googleApi']),
]);

describe('indexNodeTypes', () => {
	it('reads credentials with the authentication values that select them, and trigger kinds', () => {
		expect(nodeTypes.get('n8n-nodes-base.slack')?.versions.get(1)?.credentials).toEqual([
			{ type: 'slackApi', show: { authentication: ['accessToken'] } },
			{ type: 'slackOAuth2Api', show: { authentication: ['oAuth2'] } },
		]);
		expect(nodeTypes.get('n8n-nodes-base.scheduleTrigger')).toMatchObject({
			isTrigger: true,
			isPolling: false,
		});
		expect(nodeTypes.get('n8n-nodes-base.gmailTrigger')?.isPolling).toBe(true);
	});

	it('takes the default of a property from the type version that shows it', () => {
		const versions = nodeTypes.get('n8n-nodes-base.googleDocs')?.versions;
		expect(versions?.get(1)?.defaults.authentication).toBe('serviceAccount');
		expect(versions?.get(2)?.defaults.authentication).toBe('oAuth2');
	});
});

describe('classifyNode', () => {
	it('gives a vendor node the credential the simulation issues, with its authentication value', () => {
		const coverage = classifyNode(
			{ name: 'Post', type: 'n8n-nodes-base.slack', parameters: { authentication: 'oAuth2' } },
			nodeTypes,
			catalog,
		);
		expect(coverage).toMatchObject({
			kind: 'service',
			credentialType: 'slackApi',
			signIn: { authentication: 'accessToken' },
		});
	});

	it('uses the default authentication when the node keeps it', () => {
		const coverage = classifyNode(
			{ name: 'New Email', type: 'n8n-nodes-base.gmailTrigger', typeVersion: 1.1 },
			nodeTypes,
			catalog,
		);
		expect(coverage).toMatchObject({ kind: 'service', credentialType: 'gmailOAuth2' });
		expect(coverage).not.toHaveProperty('signIn');
	});

	it('treats a node whose authentication needs no credential as internal', () => {
		const webhookTypes = indexNodeTypes([
			{
				name: 'n8n-nodes-base.webhook',
				version: 2,
				group: ['trigger'],
				credentials: [
					{ name: 'httpBasicAuth', displayOptions: { show: { authentication: ['basicAuth'] } } },
				],
				properties: [{ name: 'authentication', default: 'none' }],
			},
		]);
		expect(
			classifyNode(
				{ name: 'Hook', type: 'n8n-nodes-base.webhook', typeVersion: 2 },
				webhookTypes,
				catalog,
			),
		).toEqual({ kind: 'internal' });
	});

	it('needs no credential when the parameter that requires it has another value', () => {
		const respondTypes = indexNodeTypes([
			{
				name: 'n8n-nodes-base.respondToWebhook',
				version: [1, 1.1],
				credentials: [{ name: 'jwtAuth', displayOptions: { show: { respondWith: ['jwt'] } } }],
				properties: [{ name: 'respondWith', default: 'firstIncomingItem' }],
			},
		]);
		const respond = (parameters: Record<string, unknown>) =>
			classifyNode(
				{ name: 'Respond', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, parameters },
				respondTypes,
				catalog,
			);
		expect(respond({})).toEqual({ kind: 'internal' });
		expect(respond({ respondWith: 'jwt' })).toMatchObject({ kind: 'mocked' });
	});

	it('treats a node without credentials as internal', () => {
		expect(classifyNode({ name: 'Set', type: 'n8n-nodes-base.set' }, nodeTypes, catalog)).toEqual({
			kind: 'internal',
		});
	});

	it('leaves a vendor node to the LLM mock when no simulated service issues its credentials', () => {
		expect(
			classifyNode({ name: 'GH', type: 'n8n-nodes-base.github' }, nodeTypes, catalog),
		).toMatchObject({
			kind: 'mocked',
		});
	});

	it('routes an HTTP Request by host, wildcards included, and leaves unknown hosts to the LLM mock', () => {
		const http = (url: string) => ({
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url },
		});
		expect(
			classifyNode(http('https://hooks.slack.com/services/x'), nodeTypes, catalog),
		).toMatchObject({
			kind: 'service',
		});
		expect(
			classifyNode(http('=https://acme.myshopify.com/admin/{{ $json.id }}'), nodeTypes, catalog),
		).toMatchObject({
			kind: 'service',
		});
		expect(classifyNode(http('https://api.example.com/x'), nodeTypes, catalog)).toEqual({
			kind: 'mocked',
			reason: 'no simulated service for api.example.com',
		});
	});

	it('signs an HTTP Request with a computed URL in to the service that its credential type names', () => {
		const http = (parameters: Record<string, unknown>) => ({
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url: '={{ $json.base + $json.method }}', ...parameters },
		});
		expect(
			classifyNode(
				http({ authentication: 'predefinedCredentialType', nodeCredentialType: 'slackApi' }),
				nodeTypes,
				catalog,
			),
		).toMatchObject({ kind: 'service', service: { slug: 'slack' }, credentialType: 'slackApi' });
		expect(classifyNode(http({}), nodeTypes, catalog)).toEqual({ kind: 'internal' });
		expect(
			classifyNode(
				http({ authentication: 'predefinedCredentialType', nodeCredentialType: 'githubApi' }),
				nodeTypes,
				catalog,
			),
		).toEqual({ kind: 'internal' });
	});

	it('gives a host with no vendor service to the generic service, when the simulation has it', () => {
		const generic = service('http', []);
		const withGeneric = buildCatalog([service('slack', ['slack.com'], ['slackApi']), generic]);
		const http = (url: string) => ({
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url },
		});
		// The run simulates the node only when it has a route for the host.
		expect(classifyNode(http('https://api.example.com/x'), nodeTypes, withGeneric)).toEqual({
			kind: 'service',
			service: generic,
			withDataOnly: true,
			host: 'api.example.com',
		});
		expect(
			classifyNode(http('https://slack.com/api/chat.postMessage'), nodeTypes, withGeneric),
		).toMatchObject({ kind: 'service', service: { slug: 'slack' } });
	});

	it('leaves a research task with result fields of the workflow to the LLM mock', () => {
		const parallel = service('parallel', ['api.parallel.ai']);
		const task = (body: string) => ({
			name: 'Research',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url: 'https://api.parallel.ai/v1/tasks/runs', jsonBody: body },
		});
		const withParallel = buildCatalog([parallel]);
		expect(
			classifyNode(task('{"task_spec":{"output_schema":{}}}'), nodeTypes, withParallel),
		).toEqual({
			kind: 'mocked',
			reason: 'the workflow defines the result fields of the research task',
			service: parallel,
		});
		expect(classifyNode(task('{"input":"Acme"}'), nodeTypes, withParallel)).toEqual({
			kind: 'service',
			service: parallel,
		});
		expect(
			classifyNode(task('{"input":"Explain what output_schema does"}'), nodeTypes, withParallel),
		).toEqual({ kind: 'service', service: parallel });
	});

	describe('an HTTP Request with a generic credential on a simulated host', () => {
		const http = (url: string, genericAuthType = 'httpHeaderAuth') => ({
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url, authentication: 'genericCredentialType', genericAuthType },
		});

		it('signs in with the credential type of the service when n8n knows that type', () => {
			expect(
				classifyNode(http('https://slack.com/api/chat.postMessage'), nodeTypes, catalog),
			).toMatchObject({
				kind: 'service',
				service: { slug: 'slack' },
				credentialType: 'slackApi',
				signIn: { authentication: 'predefinedCredentialType', nodeCredentialType: 'slackApi' },
				withDataOnly: true,
			});
		});

		it('takes a generic credential that the service issues before its own type', () => {
			const mail = buildCatalog([
				service('mail', ['api.mail.test'], ['mailApi', 'httpBearerAuth']),
			]);
			expect(classifyNode(http('https://api.mail.test/emails'), nodeTypes, mail)).toMatchObject({
				kind: 'service',
				credentialType: 'httpBearerAuth',
				signIn: { genericAuthType: 'httpBearerAuth' },
			});
		});

		it('names the service and stays with the LLM mock when n8n knows none of its types', () => {
			const scraper = buildCatalog([service('scraper', ['api.scraper.test'], ['scraperApi'])]);
			expect(classifyNode(http('https://api.scraper.test/run'), nodeTypes, scraper)).toMatchObject({
				kind: 'mocked',
				service: { slug: 'scraper' },
			});
		});
	});

	it('routes a GraphQL node by its static endpoint host', () => {
		const graphql = {
			name: 'GQL',
			type: 'n8n-nodes-base.graphql',
			parameters: { endpoint: 'https://acme.myshopify.com/admin/api/graphql.json' },
		};
		expect(classifyNode(graphql, nodeTypes, catalog)).toMatchObject({ kind: 'service' });
	});

	it('gives a shared host or credential type to the dedicated service before a combined one', () => {
		const shared = buildCatalog([
			service(
				'google',
				['sheets.googleapis.com', 'gmail.googleapis.com', 'www.googleapis.com'],
				['googleSheetsOAuth2Api'],
			),
			service(
				'google-sheets',
				['sheets.googleapis.com', 'www.googleapis.com'],
				['googleSheetsOAuth2Api'],
			),
		]);
		expect(shared.serviceForHost('sheets.googleapis.com')?.slug).toBe('google-sheets');
		expect(shared.serviceForHost('gmail.googleapis.com')?.slug).toBe('google');
		expect(shared.credentialSource('googleSheetsOAuth2Api')?.service.slug).toBe('google-sheets');
	});
});

describe('a credential type that several services issue', () => {
	const aws = (slug: string, hosts: string[], nodeTypes: string[]): SimService => ({
		...service(slug, hosts, ['aws']),
		nodeTypes,
	});
	const shared = buildCatalog([
		aws('aws-transcribe', ['transcribe.us-east-1.amazonaws.com'], ['n8n-nodes-base.awsTranscribe']),
		aws(
			's3',
			['s3.us-east-1.amazonaws.com', '*.s3.us-east-1.amazonaws.com'],
			['n8n-nodes-base.awsS3'],
		),
	]);

	it('goes to the service that names the node, then to a preferred service, then to the first one', () => {
		expect(shared.credentialSource('aws', { nodeType: 'n8n-nodes-base.awsS3' })?.service.slug).toBe(
			's3',
		);
		expect(shared.credentialSource('aws', { services: ['s3'] })?.service.slug).toBe('s3');
		expect(shared.credentialSource('aws')?.service.slug).toBe('aws-transcribe');
	});

	it('leaves an HTTP Request with a computed URL to the request guard unless the case has data for one of them', () => {
		const http = {
			name: 'HTTP',
			type: 'n8n-nodes-base.httpRequest',
			parameters: {
				url: '={{ $json.url }}',
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'aws',
			},
		};
		expect(classifyNode(http, nodeTypes, shared)).toEqual({ kind: 'internal' });
		expect(classifyNode(http, nodeTypes, shared, ['s3'])).toMatchObject({
			kind: 'service',
			service: { slug: 's3' },
			credentialType: 'aws',
		});
	});

	it('classifies the node on its own service', () => {
		const types = indexNodeTypes([
			{ name: 'n8n-nodes-base.awsS3', group: ['output'], credentials: [{ name: 'aws' }] },
		]);
		const coverage = classifyNode(
			{ name: 'List Bucket Files', type: 'n8n-nodes-base.awsS3', typeVersion: 1, parameters: {} },
			types,
			shared,
		);
		expect(coverage).toMatchObject({ kind: 'service', service: { slug: 's3' } });
	});
});

describe('a host that several services serve', () => {
	const graph = buildCatalog([
		service('whatsapp', ['graph.facebook.com'], ['whatsAppApi']),
		service('facebook', ['graph.facebook.com', 'www.facebook.com'], ['facebookGraphApi']),
	]);
	const http = {
		name: 'Get Ad Insights',
		type: 'n8n-nodes-base.httpRequest',
		parameters: { url: 'https://graph.facebook.com/v23.0/act_1/insights' },
	};

	it('goes to the service that the case has data for', () => {
		expect(classifyNode(http, nodeTypes, graph, ['facebook'])).toMatchObject({
			kind: 'service',
			service: { slug: 'facebook' },
		});
	});

	it('goes to a service that issues the credential type of the node', () => {
		const predefined = {
			...http,
			parameters: {
				...http.parameters,
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'facebookGraphApi',
			},
		};
		expect(classifyNode(predefined, nodeTypes, graph, ['whatsapp'])).toMatchObject({
			kind: 'service',
			service: { slug: 'facebook' },
		});
		expect(
			classifyNode(
				{ ...predefined, parameters: { ...predefined.parameters, nodeCredentialType: 'slackApi' } },
				nodeTypes,
				buildCatalog([
					service('whatsapp', ['graph.facebook.com'], ['whatsAppApi']),
					service('slack', ['slack.com'], ['slackApi']),
				]),
			),
		).toMatchObject({ kind: 'mocked', service: { slug: 'whatsapp' } });
	});

	it('leaves the node to the LLM mock when the service that issues its credential type is a model provider', () => {
		const shared = buildCatalog([
			service('whatsapp', ['graph.facebook.com'], ['whatsAppApi']),
			{ ...service('model', ['graph.facebook.com', 'x.test'], ['modelApi']), modelProvider: true },
		]);
		const predefined = {
			...http,
			parameters: {
				...http.parameters,
				authentication: 'predefinedCredentialType',
				nodeCredentialType: 'modelApi',
			},
		};
		expect(classifyNode(predefined, nodeTypes, shared)).toMatchObject({
			kind: 'mocked',
			service: { slug: 'model' },
		});
	});

	it('goes to the service with the fewest hosts when the case has data for none of them', () => {
		expect(classifyNode(http, nodeTypes, graph)).toMatchObject({
			kind: 'service',
			service: { slug: 'whatsapp' },
		});
	});
});

describe('staticHost', () => {
	it('reads a static host, also from an expression, and gives up on a computed one', () => {
		const node = (url: string) => ({
			name: 'n',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url },
		});
		expect(staticHost(node('https://Slack.com:443/api'))).toBe('slack.com');
		expect(staticHost(node('=https://api.notion.com/v1/pages/{{ $json.id }}'))).toBe(
			'api.notion.com',
		);
		expect(staticHost(node('={{ $json.url }}'))).toBeNull();
		expect(staticHost(node('https://{{ $json.subdomain }}.zendesk.com/api/v2/tickets'))).toBeNull();
	});

	it('reads the host of one expression that starts with the URL as a text', () => {
		const node = (url: string) => ({
			name: 'n',
			type: 'n8n-nodes-base.httpRequest',
			parameters: { url },
		});
		expect(
			staticHost(
				node(
					"={{ 'https://api.hubapi.com/crm/v3/objects/contacts/' + encodeURIComponent($json.email) }}",
				),
			),
		).toBe('api.hubapi.com');
		expect(staticHost(node('={{ `https://api.hubapi.com/crm/v3/lists/` + $json.id }}'))).toBe(
			'api.hubapi.com',
		);
		expect(staticHost(node("={{ 'https://' + $json.host + '/v1' }}"))).toBeNull();
		expect(staticHost(node("={{ 'https://acme-' + $json.env + '.example.com' }}"))).toBeNull();
		expect(staticHost(node("={{ 'https://api.acme.com' + $json.path }}"))).toBeNull();
	});

	it('reads no host from a node whose `url` parameter is data', () => {
		const node = {
			name: 'Read',
			type: 'n8n-nodes-base.jinaAi',
			parameters: { url: 'https://example.com/post' },
		};
		expect(staticHost(node)).toBeUndefined();
	});
});
