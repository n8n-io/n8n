import type { Manifest } from '@n8n/connectors-manifest';
import type {
	ICredentialTestRequest,
	ICredentialType,
	IExecuteSingleFunctions,
	IHttpRequestOptions,
	IN8nHttpFullResponse,
	INodeProperties,
	INodePropertyOptions,
	PostReceiveAction,
} from 'n8n-workflow';
import { mock } from 'vitest-mock-extended';

import {
	authMethodToCredentialType,
	dropEmptyValues,
	hasN8nNode,
	manifestToCredentialTypes,
	manifestToNodeDescription,
} from '../connectors-node-transform';
import { githubPat, loadGithubManifest } from './github-manifest';

const ICON_URL = 'http://localhost:5680/registry/n8n/github.svg';

const GITHUB_BASE_URL_EXPRESSION =
	'={{ ($credentials.baseUrl && $credentials.baseUrl.replace(/\\/+$/, "") !== "https://api.github.com") ? $credentials.baseUrl.replace(/\\/+$/, "") : "https://api.github.com" }}';

const GITHUB_HEADERS = {
	Accept: 'application/vnd.github+json',
	'X-GitHub-Api-Version': '2022-11-28',
};

function testRequestOf(credentialType: ICredentialType) {
	return (credentialType.test as ICredentialTestRequest | undefined)?.request;
}

/** Evaluates a base URL expression the way n8n does, with the given credential data. */
function evaluateBaseUrl(expression: string | undefined, credentials: Record<string, unknown>) {
	const match = /^=\{\{ (.*) \}\}$/.exec(expression ?? '');
	if (!match) return expression;
	// eslint-disable-next-line @typescript-eslint/no-implied-eval
	return new Function('$credentials', `return ${match[1]};`)(credentials) as unknown;
}

function getOperationOption(properties: INodeProperties[], operation: string) {
	for (const property of properties) {
		if (property.name !== 'operation') continue;
		const option = (property.options as INodePropertyOptions[]).find(
			(candidate) => candidate.value === operation,
		);
		if (option) return option;
	}
	throw new Error(`No operation ${operation}`);
}

function getInputProperty(properties: INodeProperties[], operation: string, name: string) {
	const property = properties.find(
		(candidate) =>
			candidate.name === name && candidate.displayOptions?.show?.operation?.includes(operation),
	);
	if (!property) throw new Error(`No property ${name} for ${operation}`);
	return property;
}

describe('connectors node transform', () => {
	let manifest: Manifest;

	beforeEach(() => {
		manifest = loadGithubManifest();
	});

	describe('credential types', () => {
		it('creates one credential type per auth method', () => {
			const credentialTypes = manifestToCredentialTypes({ manifest, iconUrl: ICON_URL });

			expect(credentialTypes.map(({ name }) => name)).toEqual(['connectorsGithubPatApi']);
		});

		it('creates no credential type and no node for an integration with only an MCP server', () => {
			const mcpOnly: Manifest = {
				...manifest,
				baseUrl: undefined,
				actions: [],
				proxy: undefined,
				auth: [{ id: 'oauth', type: 'mcpOAuth', title: 'Sign in' }],
				mcp: { url: 'https://mcp.example.com/mcp', transport: 'streamable-http', auth: ['oauth'] },
			};

			expect(manifestToCredentialTypes({ manifest: mcpOnly })).toEqual([]);
			expect(hasN8nNode({ manifest: mcpOnly })).toBe(false);
			expect(hasN8nNode({ manifest })).toBe(true);
		});

		it('maps the auth fields, the injection and the test request', () => {
			const credentialType = authMethodToCredentialType(manifest, githubPat(manifest), ICON_URL);

			expect(credentialType).toEqual({
				name: 'connectorsGithubPatApi',
				displayName: 'GitHub Personal access token (Connectors)',
				iconUrl: ICON_URL,
				properties: [
					{
						displayName: 'Access token',
						name: 'token',
						type: 'string',
						typeOptions: { password: true },
						default: '',
						required: true,
					},
					{
						displayName: 'API URL',
						name: 'baseUrl',
						type: 'string',
						default: 'https://api.github.com',
						description: expect.stringContaining('GitHub Enterprise Server'),
					},
				],
				authenticate: {
					type: 'generic',
					properties: {
						headers: {
							Authorization: '=Bearer {{ $credentials.token ?? "" }}',
						},
					},
				},
				test: {
					request: {
						baseURL: GITHUB_BASE_URL_EXPRESSION,
						url: '/user',
						method: 'GET',
						headers: GITHUB_HEADERS,
					},
				},
			});
		});

		it('omits the default headers when the manifest has none', () => {
			delete manifest.headers;

			const credentialType = authMethodToCredentialType(manifest, githubPat(manifest));
			const description = manifestToNodeDescription({ manifest });

			expect(testRequestOf(credentialType)?.headers).toBeUndefined();
			expect(description.requestDefaults?.headers).toBeUndefined();
		});

		it('converts templates in the manifest headers', () => {
			manifest.headers = { 'X-Tenant': '{{auth.token}}' };

			const description = manifestToNodeDescription({ manifest });

			expect(description.requestDefaults?.headers).toEqual({
				'X-Tenant': '={{ $credentials.token }}',
			});
		});

		it('uses the manifest base URL when no field overrides it', () => {
			const auth = {
				...githubPat(manifest),
				fields: [githubPat(manifest).fields[0]],
				inject: { query: { api_key: '{{auth.token}}' } },
			};

			const credentialType = authMethodToCredentialType(manifest, auth);

			expect(credentialType.icon).toBe('fa:plug');
			expect(credentialType.authenticate).toEqual({
				type: 'generic',
				properties: { qs: { api_key: '={{ $credentials.token }}' } },
			});
			expect(testRequestOf(credentialType)?.baseURL).toBe('https://api.github.com');
		});
	});

	describe('base URL', () => {
		const GHE = 'https://ghe.example.com/api/v3';

		it.each([
			['the field is empty', { baseUrl: '' }, 'https://api.github.com'],
			[
				'the field holds its default',
				{ baseUrl: 'https://api.github.com/' },
				'https://api.github.com',
			],
			['the field holds another URL', { baseUrl: `${GHE}/` }, GHE],
		])('follows the override rule when %s', (_, credentials, expected) => {
			const description = manifestToNodeDescription({ manifest });
			const credentialType = authMethodToCredentialType(manifest, githubPat(manifest));

			expect(evaluateBaseUrl(description.requestDefaults?.baseURL, credentials)).toBe(expected);
			expect(evaluateBaseUrl(testRequestOf(credentialType)?.baseURL, credentials)).toBe(expected);
		});

		it('keeps a base URL that an overlay set when the field holds its default', () => {
			manifest.baseUrl = `${GHE}/`;
			const description = manifestToNodeDescription({ manifest });
			const credentialType = authMethodToCredentialType(manifest, githubPat(manifest));

			for (const baseURL of [
				description.requestDefaults?.baseURL,
				testRequestOf(credentialType)?.baseURL,
			]) {
				expect(evaluateBaseUrl(baseURL, { baseUrl: 'https://api.github.com' })).toBe(GHE);
				expect(evaluateBaseUrl(baseURL, { baseUrl: '' })).toBe(GHE);
				expect(evaluateBaseUrl(baseURL, { baseUrl: 'https://other.example/api' })).toBe(
					'https://other.example/api',
				);
			}
		});

		it('escapes the URLs in the expression', () => {
			manifest.baseUrl = 'https://api.example.com/a"}}b';
			const description = manifestToNodeDescription({ manifest });

			expect(description.requestDefaults?.baseURL).not.toContain('}}b');
			expect(evaluateBaseUrl(description.requestDefaults?.baseURL, {})).toBe(
				'https://api.example.com/a"}}b',
			);
		});
	});

	describe('node description', () => {
		it('describes a declarative node that is usable as a tool', () => {
			const description = manifestToNodeDescription({ manifest, iconUrl: ICON_URL });

			expect(description).toMatchObject({
				name: 'connectorsGithub',
				displayName: 'GitHub (Connectors)',
				iconUrl: ICON_URL,
				version: 1,
				usableAsTool: true,
				credentials: [{ name: 'connectorsGithubPatApi', required: true }],
				requestDefaults: {
					baseURL: GITHUB_BASE_URL_EXPRESSION,
					headers: GITHUB_HEADERS,
				},
			});
		});

		it('maps action groups to resources and actions to operations', () => {
			const { properties } = manifestToNodeDescription({ manifest });

			const resource = properties.find(({ name }) => name === 'resource');
			expect(resource?.options).toEqual([
				{ name: 'Issue', value: 'issue' },
				{ name: 'Pull Request', value: 'pull_request' },
			]);
			expect(resource?.default).toBe('issue');

			const operations = properties.filter(({ name }) => name === 'operation');
			expect(
				operations.map((operation) => ({
					show: operation.displayOptions?.show?.resource,
					values: (operation.options as INodePropertyOptions[]).map(({ value }) => value),
				})),
			).toEqual([
				{
					show: ['issue'],
					values: ['list_issues', 'get_issue', 'create_issue', 'add_issue_comment'],
				},
				{ show: ['pull_request'], values: ['list_pull_requests', 'get_pull_request'] },
			]);
		});

		it('converts the request templates to n8n expressions', () => {
			const { properties } = manifestToNodeDescription({ manifest });

			expect(getOperationOption(properties, 'list_issues').routing?.request).toEqual({
				method: 'GET',
				url: '=/repos/{{ encodeURIComponent(String($parameter.owner ?? "")) }}/{{ encodeURIComponent(String($parameter.repo ?? "")) }}/issues',
				qs: {
					state: '={{ $parameter.state }}',
					labels: '={{ $parameter.labels }}',
					per_page: '={{ $parameter.per_page }}',
				},
			});
			expect(getOperationOption(properties, 'create_issue').routing?.request).toMatchObject({
				method: 'POST',
				body: { title: '={{ $parameter.title }}', body: '={{ $parameter.body }}' },
			});
		});

		it('keeps literal values and parses json inputs', () => {
			const action = manifest.actions[0];
			action.input.properties.filter = { type: 'object' };
			action.request.query = { per_page: 30, filter: '{{input.filter.kind}}' };

			const { properties } = manifestToNodeDescription({ manifest });

			const qs = getOperationOption(properties, 'list_issues').routing?.request?.qs;
			expect(qs?.per_page).toBe(30);
			expect(qs?.filter).toBe(
				'={{ (((typeof $parameter.filter === "string" ? JSON.parse($parameter.filter || "null") : $parameter.filter)) || {})["kind"] }}',
			);
			expect(getInputProperty(properties, 'list_issues', 'filter')).toMatchObject({
				type: 'json',
				default: '',
			});
		});

		it('maps the input schema to node properties', () => {
			const { properties } = manifestToNodeDescription({ manifest });

			expect(getInputProperty(properties, 'list_issues', 'owner')).toEqual({
				displayName: 'Owner',
				name: 'owner',
				type: 'string',
				default: '',
				required: true,
				description: expect.any(String),
				displayOptions: { show: { resource: ['issue'], operation: ['list_issues'] } },
			});
			expect(getInputProperty(properties, 'list_issues', 'state')).toMatchObject({
				type: 'options',
				default: 'open',
				options: [
					{ name: 'open', value: 'open' },
					{ name: 'closed', value: 'closed' },
					{ name: 'all', value: 'all' },
				],
			});
			expect(getInputProperty(properties, 'list_issues', 'per_page')).toMatchObject({
				displayName: 'Per Page',
				type: 'number',
				typeOptions: { numberPrecision: 0 },
				default: 30,
			});
			expect(getInputProperty(properties, 'list_issues', 'labels')).toMatchObject({
				type: 'string',
				default: '',
			});
			expect(getInputProperty(properties, 'list_issues', 'labels').required).toBeUndefined();
			expect(getInputProperty(properties, 'get_issue', 'issue_number')).toMatchObject({
				type: 'number',
				default: 0,
				required: true,
			});
		});

		it('adds an authentication option when there are several auth methods', () => {
			manifest.auth.push({ ...githubPat(manifest), id: 'app', title: 'App token' });

			const description = manifestToNodeDescription({ manifest });

			expect(description.credentials).toEqual([
				{
					name: 'connectorsGithubPatApi',
					required: true,
					displayOptions: { show: { authentication: ['pat'] } },
				},
				{
					name: 'connectorsGithubAppApi',
					required: true,
					displayOptions: { show: { authentication: ['app'] } },
				},
			]);
			expect(description.properties[0]).toMatchObject({ name: 'authentication', default: 'pat' });
		});
	});

	describe('runtime hooks', () => {
		it('drops empty optional values from the query, the body and the headers', async () => {
			const { properties } = manifestToNodeDescription({ manifest });
			const preSend = getOperationOption(properties, 'list_issues').routing?.send?.preSend?.[0];

			const result = await preSend?.call(mock<IExecuteSingleFunctions>(), {
				url: '/repos/a/b/issues',
				qs: { state: 'open', labels: '', per_page: 30 },
				body: { title: 'x', body: null, nested: { empty: undefined } },
				headers: { 'X-Empty': '' },
			} as IHttpRequestOptions);

			expect(result?.qs).toEqual({ state: 'open', per_page: 30 });
			expect(result?.body).toEqual({ title: 'x', nested: {} });
			expect(result?.headers).toEqual({});
		});

		it('shapes the output and returns one item per array entry', async () => {
			const { properties } = manifestToNodeDescription({ manifest });
			const postReceive = getOperationOption(properties, 'list_issues').routing?.output
				?.postReceive?.[0] as Extract<PostReceiveAction, Function>;

			const items = await postReceive.call(mock<IExecuteSingleFunctions>(), [], {
				body: [
					{
						number: 1,
						title: 'Bug',
						user: { login: 'octo', id: 5 },
						labels: [{ name: 'bug', id: 1 }],
					},
				],
			} as IN8nHttpFullResponse);

			expect(items).toEqual([
				{ json: { number: 1, title: 'Bug', user: { login: 'octo' }, labels: [{ name: 'bug' }] } },
			]);
		});

		it('wraps a non-object response in a value field', async () => {
			const { properties } = manifestToNodeDescription({ manifest });
			const postReceive = getOperationOption(properties, 'get_issue').routing?.output
				?.postReceive?.[0] as Extract<PostReceiveAction, Function>;

			const items = await postReceive.call(mock<IExecuteSingleFunctions>(), [], {
				body: '',
			} as IN8nHttpFullResponse);

			expect(items).toEqual([{ json: { value: '' } }]);
		});

		it('dropEmptyValues keeps zero and false', () => {
			expect(dropEmptyValues({ a: 0, b: false, c: '', d: [1, ''] })).toEqual({
				a: 0,
				b: false,
				d: [1, ''],
			});
		});
	});
});
