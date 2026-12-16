import { executeTool } from '../../__tests__/tool-test-utils';
import type { InstanceAiContext } from '../../types';
import {
	createN8nDocsTool,
	getDocsUrlCandidates,
	N8N_DOCS_REGISTRY_URL,
	normalizeDocsUrl,
	parseN8nDocsRegistry,
	rankN8nDocsEntries,
	resetN8nDocsRegistryCacheForTests,
	toPublicDocsUrl,
	type N8nDocsDocument,
	type N8nDocsMatch,
} from '../n8n-docs.tool';

const REGISTRY = `# n8n Docs

> Documentation for n8n.

## All documentation

- [Create and edit credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials.md): Creating and editing credentials.
- [Gmail](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.gmail.md): Learn how to use the Gmail node in n8n.
- [Figma credentials](https://docs.n8n.io/integrations/builtin/credentials/figma.md): Documentation for Figma credentials. Use these credentials to authenticate Figma in n8n.
- [Google: OAuth2 single service](https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service.md)
- [Microsoft credentials](https://docs.n8n.io/integrations/builtin/credentials/microsoft.md)
- [Slack credentials](https://docs.n8n.io/integrations/builtin/credentials/slack.md)
- [2.x](https://docs.n8n.io/release-notes.md)
`;

const GOOGLE_OAUTH_URL =
	'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service.md';
const MICROSOFT_CREDENTIALS_URL =
	'https://docs.n8n.io/integrations/builtin/credentials/microsoft.md';
const SLACK_CREDENTIALS_URL = 'https://docs.n8n.io/integrations/builtin/credentials/slack.md';
const FIGMA_CREDENTIALS_URL = 'https://docs.n8n.io/integrations/builtin/credentials/figma.md';
const CREATE_EDIT_URL =
	'https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials.md';
const GMAIL_NODE_URL = 'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.gmail.md';
const PUBLIC_GOOGLE_OAUTH_URL =
	'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/';
const PUBLIC_MICROSOFT_CREDENTIALS_URL =
	'https://docs.n8n.io/integrations/builtin/credentials/microsoft/';
const PUBLIC_FIGMA_CREDENTIALS_URL = 'https://docs.n8n.io/integrations/builtin/credentials/figma/';
const PUBLIC_SLACK_CREDENTIALS_URL = 'https://docs.n8n.io/integrations/builtin/credentials/slack/';
const PUBLIC_CREATE_EDIT_URL =
	'https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials/';

interface N8nDocsToolResult {
	query?: string;
	intent?: string;
	url?: string;
	matches?: N8nDocsMatch[];
	documents?: N8nDocsDocument[];
	hint?: string;
	error?: string;
}

function createMockContext(): Pick<InstanceAiContext, 'logger'> {
	return {
		logger: {
			warn: vi.fn(),
			debug: vi.fn(),
		} as unknown as InstanceAiContext['logger'],
	};
}

function createResponse(url: string, text: string, status = 200): Response {
	return {
		ok: status >= 200 && status < 300,
		status,
		url,
		headers: {
			get: vi.fn(() => null),
		},
		text: vi.fn(async () => await Promise.resolve(text)),
	} as unknown as Response;
}

function getFetchUrl(input: string | URL | Request) {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function stubFetchWithMap(responses: Record<string, string>) {
	const fetchMock = vi.fn(async (input: string | URL | Request) => {
		const url = getFetchUrl(input);
		const body = responses[url];
		if (body === undefined) throw new Error(`Unexpected fetch: ${url}`);
		return await Promise.resolve(createResponse(url, body));
	});
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

describe('n8n-docs tool', () => {
	beforeEach(() => {
		resetN8nDocsRegistryCacheForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	afterEach(() => {
		resetN8nDocsRegistryCacheForTests();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('instructs direct tool users to include source attribution', () => {
		const tool = createN8nDocsTool(createMockContext());

		expect(tool.description).toContain('Source: [Page title](page URL)');
		expect(tool.description).toContain('Sources:');
		expect(tool.description).toContain('using only returned page titles and URLs');
	});

	it('parses markdown registry links from llms.txt', () => {
		const registry = parseN8nDocsRegistry(REGISTRY, '2026-06-23T08:00:00.000Z');

		expect(registry.entries).toHaveLength(7);
		expect(registry.entries[0]).toEqual({
			title: 'Create and edit credentials',
			url: CREATE_EDIT_URL,
			path: '/build/understand-workflows/create-and-edit-credentials.md',
			section: 'All documentation',
		});
		expect(registry.byUrl.get(GOOGLE_OAUTH_URL)?.title).toBe('Google: OAuth2 single service');
		expect(registry.byUrl.get(FIGMA_CREDENTIALS_URL)?.title).toBe('Figma credentials');
	});

	describe('nested indexes', () => {
		const ROOT_INDEX = `# n8n Docs

## Get started

- [Build your first workflow](https://docs.n8n.io/build-your-first-workflow.md)
  - [Create and edit credentials](https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials.md)
- [Nodes](https://docs.n8n.io/integrations/llms.txt)
- [Elsewhere](https://example.com/llms.txt)
`;
		const NODES_INDEX_URL = 'https://docs.n8n.io/integrations/llms.txt';
		const APP_NODES_INDEX_URL = 'https://docs.n8n.io/integrations/builtin/app-nodes/llms.txt';
		const KAFKA_NODE_URL =
			'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.kafka.md';
		const NODES_INDEX = `# Nodes

## Pages

- [Built-in nodes](https://docs.n8n.io/integrations/builtin.md)
  - [Pages under App nodes](${APP_NODES_INDEX_URL})
`;
		const APP_NODES_INDEX = `# App nodes

## Pages

- [Kafka](${KAFKA_NODE_URL})
`;

		it('keeps indented entries and lists sub-indexes apart from pages', () => {
			const registry = parseN8nDocsRegistry(ROOT_INDEX, '2026-12-14T08:00:00.000Z');

			expect(registry.entries.map(({ title }) => title)).toEqual([
				'Build your first workflow',
				'Create and edit credentials',
			]);
			expect(registry.indexUrls).toEqual([NODES_INDEX_URL]);
		});

		it('lookup finds a node page listed in a nested index', async () => {
			const fetchMock = stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: NODES_INDEX,
				[APP_NODES_INDEX_URL]: APP_NODES_INDEX,
				[KAFKA_NODE_URL]: '# Kafka\n\n## Kafka node version 2\n\nAcks waits for all replicas.',
			});
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'lookup',
				intent: 'node-help',
				nodeType: 'n8n-nodes-base.kafka',
				maxPages: 1,
			});

			expect(result.documents?.[0].url).toBe(
				'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.kafka/',
			);
			expect(result.documents?.[0].content).toContain('Kafka node version 2');
			expect(fetchMock).not.toHaveBeenCalledWith('https://example.com/llms.txt', expect.anything());
		});

		it('keeps a complete cached index when a nested index fails on refresh', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-14T08:00:00.000Z'));
			const complete: Record<string, string> = {
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: NODES_INDEX,
				[APP_NODES_INDEX_URL]: APP_NODES_INDEX,
			};
			stubFetchWithMap(complete);
			const tool = createN8nDocsTool(createMockContext());
			await executeTool<N8nDocsToolResult>(tool, { action: 'search', query: 'kafka' });

			vi.setSystemTime(new Date('2026-12-14T08:06:00.000Z'));
			const fetchMock = stubFetchWithMap({ [N8N_DOCS_REGISTRY_URL]: ROOT_INDEX });
			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				nodeType: 'n8n-nodes-base.kafka',
			});

			expect(result.matches?.[0].url).toBe(
				'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.kafka/',
			);
			expect(result.hint).toContain('failed to load');

			// The failed refresh is not repeated on the next call.
			const fetchesAfterRefresh = fetchMock.mock.calls.length;
			const cached = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				query: 'kafka',
			});
			expect(fetchMock).toHaveBeenCalledTimes(fetchesAfterRefresh);
			expect(cached.hint).toContain('failed to load');
		});

		it('reads an index once when sub-indexes link back to each other', async () => {
			const fetchMock = stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: `${NODES_INDEX}- [Root](${N8N_DOCS_REGISTRY_URL})\n- [Nodes](${NODES_INDEX_URL})\n`,
				[APP_NODES_INDEX_URL]: `${APP_NODES_INDEX}- [Nodes](${NODES_INDEX_URL})\n`,
			});
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				nodeType: 'n8n-nodes-base.kafka',
			});

			expect(fetchMock).toHaveBeenCalledTimes(3);
			expect(result.hint).toBeUndefined();
		});

		it('says the index is incomplete when a sub-index is cut off at the size limit', async () => {
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: `- [Built-in nodes](https://docs.n8n.io/integrations/builtin.md)\n${' '.repeat(1_000_000)}`,
			});
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				query: 'built-in nodes',
			});

			expect(result.matches?.[0].title).toBe('Built-in nodes');
			expect(result.hint).toContain('failed to load');
		});

		it('loads the index again soon after a nested index failed on the first load', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-14T08:00:00.000Z'));
			stubFetchWithMap({ [N8N_DOCS_REGISTRY_URL]: ROOT_INDEX });
			const tool = createN8nDocsTool(createMockContext());
			await executeTool<N8nDocsToolResult>(tool, { action: 'search', query: 'kafka' });

			vi.setSystemTime(new Date('2026-12-14T08:01:00.000Z'));
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: NODES_INDEX,
				[APP_NODES_INDEX_URL]: APP_NODES_INDEX,
			});
			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				nodeType: 'n8n-nodes-base.kafka',
			});

			expect(result.matches?.[0].url).toBe(
				'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.kafka/',
			);
		});

		it('keeps earlier pages when an incomplete refresh finds new ones', async () => {
			vi.useFakeTimers();
			vi.setSystemTime(new Date('2026-12-14T08:00:00.000Z'));
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: ROOT_INDEX,
				[NODES_INDEX_URL]: NODES_INDEX,
				[APP_NODES_INDEX_URL]: APP_NODES_INDEX,
			});
			const tool = createN8nDocsTool(createMockContext());
			await executeTool<N8nDocsToolResult>(tool, { action: 'search', query: 'kafka' });

			vi.setSystemTime(new Date('2026-12-14T08:06:00.000Z'));
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: `${ROOT_INDEX}- [New page one](https://docs.n8n.io/new-page-one.md)\n- [New page two](https://docs.n8n.io/new-page-two.md)\n`,
			});
			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				nodeType: 'n8n-nodes-base.kafka',
			});
			const added = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				query: 'new page one',
			});

			expect(result.matches?.[0].url).toBe(
				'https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.kafka/',
			);
			expect(added.matches?.[0].title).toBe('New page one');
		});

		it('says the index is incomplete when it links to more sub-indexes than it reads', async () => {
			const subIndexUrls = Array.from(
				{ length: 25 },
				(_, index) => `https://docs.n8n.io/section-${index}/llms.txt`,
			);
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: subIndexUrls
					.map((url, index) => `- [Section ${index}](${url})`)
					.join('\n'),
				...Object.fromEntries(
					subIndexUrls.map((url, index) => [
						url,
						`- [Page ${index}](https://docs.n8n.io/section-${index}/page.md)`,
					]),
				),
			});
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				query: 'page',
			});

			expect(result.hint).toContain('Some n8n docs indexes failed to load');
		});

		it('keeps the pages it has when a nested index fails to load', async () => {
			stubFetchWithMap({ [N8N_DOCS_REGISTRY_URL]: ROOT_INDEX });
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'search',
				query: 'create and edit credentials',
			});

			expect(result.error).toBeUndefined();
			expect(result.matches?.[0].title).toBe('Create and edit credentials');
		});
	});

	it.each([
		['n8n-nodes-base.if', '/integrations/builtin/core-nodes/n8n-nodes-base.if.md'],
		[
			'n8n-nodes-base.httpRequest',
			'/integrations/builtin/core-nodes/n8n-nodes-base.httprequest.md',
		],
		[
			'@n8n/n8n-nodes-langchain.agent',
			'/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent.md',
		],
	])('ranks the node page of %s first', (nodeType, expectedPath) => {
		const registry = parseN8nDocsRegistry(
			[
				'- [AWS Certificate Manager](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.awscertificatemanager.md)',
				'- [Notification](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.notification.md)',
				'- [If](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.if.md)',
				'- [HTTP Request](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest.md)',
				'- [HTTP Request credentials](https://docs.n8n.io/integrations/builtin/credentials/httprequest.md)',
				'- [AI Agent](https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent.md)',
				'- [Tools Agent](https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent/tools-agent.md)',
			].join('\n'),
			'2026-12-14T08:00:00.000Z',
		);

		const [top] = rankN8nDocsEntries(registry.entries, { intent: 'node-help', nodeType });

		expect(top.path).toBe(expectedPath);
	});

	it('gives no node page bonus to a credential page that a bare node name matches', () => {
		const registry = parseN8nDocsRegistry(
			'- [Slack credentials](https://docs.n8n.io/integrations/builtin/credentials/slack.md)',
			'2026-12-14T08:00:00.000Z',
		);

		const [top] = rankN8nDocsEntries(registry.entries, { intent: 'node-help', nodeType: 'slack' });

		expect(top.reason).not.toContain('node page match');
	});

	it.each([
		['a credential type', { credentialType: 'slackOAuth2Api' }],
		[
			'a documentation URL',
			{ documentationUrl: 'https://docs.n8n.io/integrations/builtin/credentials/slack/' },
		],
		['the credential setup intent', { intent: 'credential-setup' as const }],
	])('gives no node page bonus when the lookup comes with %s', (_name, extra) => {
		const registry = parseN8nDocsRegistry(
			'- [Slack](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.slack.md)',
			'2026-12-14T08:00:00.000Z',
		);

		const [top] = rankN8nDocsEntries(registry.entries, {
			nodeType: 'n8n-nodes-base.slack',
			...extra,
		});

		expect(top.reason).not.toContain('node page match');
	});

	it('ranks the credential page first when a node type comes with a credential type', () => {
		const registry = parseN8nDocsRegistry(
			[
				'- [Slack](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.slack.md)',
				'- [Slack credentials](https://docs.n8n.io/integrations/builtin/credentials/slack.md)',
			].join('\n'),
			'2026-12-14T08:00:00.000Z',
		);

		const [top] = rankN8nDocsEntries(registry.entries, {
			nodeType: 'n8n-nodes-base.slack',
			credentialType: 'slackOAuth2Api',
			documentationUrl: 'https://docs.n8n.io/integrations/builtin/credentials/slack/',
		});

		expect(top.path).toBe('/integrations/builtin/credentials/slack.md');
	});

	it('normalizes docs URLs to markdown registry URLs', () => {
		expect(
			normalizeDocsUrl(
				'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/',
			),
		).toBe(GOOGLE_OAUTH_URL);
		expect(normalizeDocsUrl('http://docs.n8n.io/credentials/')).toBeUndefined();
		expect(normalizeDocsUrl('https://example.com/credentials/')).toBeUndefined();
	});

	it('creates markdown candidates for public docs URLs', () => {
		expect(getDocsUrlCandidates(PUBLIC_FIGMA_CREDENTIALS_URL)).toEqual([FIGMA_CREDENTIALS_URL]);
		expect(getDocsUrlCandidates(GOOGLE_OAUTH_URL)).toContain(GOOGLE_OAUTH_URL);
		expect(getDocsUrlCandidates('https://example.com/credentials/')).toEqual([]);
	});

	it('formats markdown registry URLs as public docs URLs for source attribution', () => {
		expect(toPublicDocsUrl(GOOGLE_OAUTH_URL)).toBe(PUBLIC_GOOGLE_OAUTH_URL);
		expect(toPublicDocsUrl(PUBLIC_GOOGLE_OAUTH_URL)).toBe(PUBLIC_GOOGLE_OAUTH_URL);
	});

	it('ranks Gmail OAuth credential setup docs ahead of Gmail node docs', () => {
		const registry = parseN8nDocsRegistry(REGISTRY, '2026-06-23T08:00:00.000Z');

		const matches = rankN8nDocsEntries(registry.entries, {
			query: 'How do I set up Gmail OAuth2 API credentials?',
			intent: 'credential-setup',
			credentialType: 'gmailOAuth2',
			credentialDisplayName: 'Gmail OAuth2 API',
			nodeType: 'n8n-nodes-base.gmail',
		});

		expect(matches[0].url).toBe(GOOGLE_OAUTH_URL);
		expect(matches.findIndex((match) => match.url === GOOGLE_OAUTH_URL)).toBeLessThan(
			matches.findIndex((match) => match.url === GMAIL_NODE_URL),
		);
	});

	it('ranks credential docs by distinctive tokens instead of generic credential matches', () => {
		const registry = parseN8nDocsRegistry(REGISTRY, '2026-06-23T08:00:00.000Z');

		const matches = rankN8nDocsEntries(registry.entries, {
			query: 'How do I set up Slack credentials in n8n?',
			intent: 'credential-setup',
			credentialType: 'slackApi',
			credentialDisplayName: 'Slack API',
		});

		expect(matches[0].url).toBe(SLACK_CREDENTIALS_URL);
		expect(matches.findIndex((match) => match.url === SLACK_CREDENTIALS_URL)).toBeLessThan(
			matches.findIndex((match) => match.url === MICROSOFT_CREDENTIALS_URL),
		);
	});

	it('lookup reads Gmail OAuth docs and includes general credential setup docs', async () => {
		const fetchMock = stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[GOOGLE_OAUTH_URL]:
				'# Google: OAuth2 single service\n\nCopy the OAuth Redirect URL into Authorized redirect URIs.',
			[CREATE_EDIT_URL]:
				'# Create and edit credentials\n\nWhen you save a credential, n8n tests it.',
			[GMAIL_NODE_URL]: '# Gmail\n\nUse Gmail to send and receive email.',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'lookup',
			query: 'How do I set up Gmail OAuth2 API credentials?',
			intent: 'credential-setup',
			credentialType: 'gmailOAuth2',
			credentialDisplayName: 'Gmail OAuth2 API',
			oauthRedirectUrl: 'http://localhost:5678/rest/oauth2-credential/callback',
		});

		expect(fetchMock).toHaveBeenCalledWith(
			N8N_DOCS_REGISTRY_URL,
			expect.objectContaining({ redirect: 'follow' }),
		);
		expect(result.documents?.[0].title).toBe('Google: OAuth2 single service');
		expect(result.documents?.[0].url).toBe(PUBLIC_GOOGLE_OAUTH_URL);
		expect(result.documents?.some((doc) => doc.url === PUBLIC_CREATE_EDIT_URL)).toBe(true);
		expect(result.documents?.[0].content).toContain('<untrusted_data');
		expect(result.documents?.[0].content).toContain(`source="${PUBLIC_GOOGLE_OAUTH_URL}"`);
		expect(result.documents?.[0].content).toContain('OAuth Redirect URL');
	});

	// Without this the model has to chain `search_credential_types` to fetch
	// the URL itself, and when it skips that step ranking falls back to query tokens,
	// lands on the wrong pages, and the answer comes from memory (AGENT-743).
	describe('resolving documentationUrl from the credential type', () => {
		const contextWithDocsUrl = (getDocumentationUrl: ReturnType<typeof vi.fn>) => ({
			...createMockContext(),
			credentialService: {
				getDocumentationUrl,
			} as unknown as InstanceAiContext['credentialService'],
		});

		// `slackOAuth2Api` tokenizes to slack/oauth2/api, and on this fixture `oauth2`
		// ranks "Google: OAuth2 single service" top — so the resolved URL, worth +500,
		// is the only thing that promotes the Slack page. The paired negative control
		// below keeps that discriminating: assert the ranking REASON, because a content
		// assertion alone also passes when the wrongly-ranked page merely fails to fetch.
		const scopeLookup = {
			action: 'lookup',
			query: 'which scopes for message search',
			intent: 'credential-setup',
			credentialType: 'slackOAuth2Api',
		};

		const stubAllCandidatePages = () =>
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: REGISTRY,
				[SLACK_CREDENTIALS_URL]:
					'# Slack credentials\n\nsearch:read.public, search:read.private, search:read.im, search:read.mpim. search:read is deprecated by Slack.',
				[GOOGLE_OAUTH_URL]: '# Google: OAuth2 single service\n\nGoogle OAuth setup.',
				[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup guidance.',
			});

		it('reads the credential type own docs page when no URL was passed', async () => {
			stubAllCandidatePages();
			const getDocumentationUrl = vi
				.fn()
				.mockResolvedValue('https://docs.n8n.io/integrations/builtin/credentials/slack/');
			const tool = createN8nDocsTool(contextWithDocsUrl(getDocumentationUrl));

			const result = await executeTool<N8nDocsToolResult>(tool, scopeLookup);

			expect(getDocumentationUrl).toHaveBeenCalledWith('slackOAuth2Api');
			expect(result.matches?.[0].reason).toContain('documentation URL match');
			expect(result.matches?.[0].url).toBe(PUBLIC_SLACK_CREDENTIALS_URL);
			expect(result.documents?.[0].content).toContain('search:read.public');
		});

		// Negative control for the test above: same input, nothing to resolve. Without
		// the resolution the Slack page is not even the top match, which is what makes
		// the assertions above evidence that resolution did the work.
		it('ranks a different page top when there is no URL to resolve', async () => {
			stubAllCandidatePages();
			const tool = createN8nDocsTool(contextWithDocsUrl(vi.fn().mockResolvedValue(null)));

			const result = await executeTool<N8nDocsToolResult>(tool, scopeLookup);

			expect(result.matches?.[0].reason).not.toContain('documentation URL match');
			expect(result.matches?.[0].url).not.toBe(PUBLIC_SLACK_CREDENTIALS_URL);
		});

		it('leaves an explicitly passed URL alone', async () => {
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: REGISTRY,
				[FIGMA_CREDENTIALS_URL]: '# Figma credentials\n\nFigma setup.',
				[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup guidance.',
			});
			const getDocumentationUrl = vi.fn();
			const tool = createN8nDocsTool(contextWithDocsUrl(getDocumentationUrl));

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'lookup',
				intent: 'credential-setup',
				credentialType: 'figmaApi',
				documentationUrl: PUBLIC_FIGMA_CREDENTIALS_URL,
			});

			expect(getDocumentationUrl).not.toHaveBeenCalled();
			expect(result.documents?.[0].url).toBe(PUBLIC_FIGMA_CREDENTIALS_URL);
		});

		// An unknown type resolves to null; the lookup must still answer on query tokens.
		it('still returns results when the type has no docs page', async () => {
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: REGISTRY,
				[SLACK_CREDENTIALS_URL]: '# Slack credentials\n\nSlack setup.',
				[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup guidance.',
			});
			const getDocumentationUrl = vi.fn().mockResolvedValue(null);
			const tool = createN8nDocsTool(contextWithDocsUrl(getDocumentationUrl));

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'lookup',
				query: 'slack credentials',
				intent: 'credential-setup',
				credentialType: 'notARealType',
			});

			expect(getDocumentationUrl).toHaveBeenCalledWith('notARealType');
			expect(result.documents?.length).toBeGreaterThan(0);
		});

		// The tool is also constructed without a credential service (e.g. sub-agents).
		it('works when no credential service is available', async () => {
			stubFetchWithMap({
				[N8N_DOCS_REGISTRY_URL]: REGISTRY,
				[SLACK_CREDENTIALS_URL]: '# Slack credentials\n\nSlack setup.',
				[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup guidance.',
			});
			const tool = createN8nDocsTool(createMockContext());

			const result = await executeTool<N8nDocsToolResult>(tool, {
				action: 'lookup',
				query: 'slack credentials',
				intent: 'credential-setup',
				credentialType: 'slackOAuth2Api',
			});

			expect(result.documents?.length).toBeGreaterThan(0);
		});
	});

	it('lookup derives the query from credential context when query is omitted', async () => {
		stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[MICROSOFT_CREDENTIALS_URL]:
				'# Microsoft credentials\n\nCopy the OAuth Callback URL from your n8n credential.',
			[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup modal guidance.',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'lookup',
			intent: 'credential-setup',
			credentialType: 'microsoftOutlookOAuth2Api',
			credentialDisplayName: 'Microsoft Outlook OAuth2 API',
			documentationUrl: 'https://docs.n8n.io/integrations/builtin/credentials/microsoft/',
			oauthRedirectUrl: 'http://localhost:5678/rest/oauth2-credential/callback',
		});

		expect(result.query).toBe('Microsoft Outlook OAuth2 API');
		expect(result.documents?.[0].url).toBe(PUBLIC_MICROSOFT_CREDENTIALS_URL);
		expect(result.documents?.[0].content).toContain('OAuth Callback URL');
		expect(result.documents?.some((document) => document.url === PUBLIC_CREATE_EDIT_URL)).toBe(
			true,
		);
	});

	it('lookup matches GitBook markdown credential docs from a public documentation URL', async () => {
		stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[FIGMA_CREDENTIALS_URL]:
				'# Figma credentials\n\nOpen the Figma developer apps page and add the OAuth Redirect URL.',
			[CREATE_EDIT_URL]: '# Create and edit credentials\n\nCredential setup modal guidance.',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'lookup',
			intent: 'credential-setup',
			credentialType: 'figmaOAuth2Api',
			credentialDisplayName: 'Figma OAuth2 API',
			documentationUrl: PUBLIC_FIGMA_CREDENTIALS_URL,
			maxPages: 2,
		});

		expect(result.matches?.[0].url).toBe(PUBLIC_FIGMA_CREDENTIALS_URL);
		expect(result.matches?.[0].reason).toContain('documentation URL match');
		expect(result.matches?.map((match) => match.url)).toEqual([
			PUBLIC_FIGMA_CREDENTIALS_URL,
			PUBLIC_CREATE_EDIT_URL,
		]);
		expect(result.documents?.[0].url).toBe(PUBLIC_FIGMA_CREDENTIALS_URL);
		expect(result.documents?.[1].url).toBe(PUBLIC_CREATE_EDIT_URL);
		expect(result.documents).toHaveLength(2);
		expect(result.documents?.[0].content).toContain('Figma developer apps');
	});

	it('read rejects URLs outside docs.n8n.io', async () => {
		stubFetchWithMap({ [N8N_DOCS_REGISTRY_URL]: REGISTRY });
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'read',
			url: 'https://example.com/credentials/',
		});

		expect(result.documents).toEqual([]);
		expect(result.error).toBe('URL is not an n8n docs registry entry.');
	});

	it('read requires a URL even though the provider schema is flattened', async () => {
		const tool = createN8nDocsTool(createMockContext());

		await expect(executeTool(tool, { action: 'read' })).rejects.toThrow(/url/i);
	});

	it('read rejects docs URLs not present in the registry', async () => {
		stubFetchWithMap({ [N8N_DOCS_REGISTRY_URL]: REGISTRY });
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'read',
			url: 'https://docs.n8n.io/not-in-registry/',
		});

		expect(result.documents).toEqual([]);
		expect(result.error).toBe('URL is not an n8n docs registry entry.');
	});

	it('read accepts a trailing-slash docs URL by normalizing it to markdown', async () => {
		const fetchMock = stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[GOOGLE_OAUTH_URL]: '# Google OAuth\n\nSetup steps.',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'read',
			url: 'https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/',
		});

		expect(fetchMock).toHaveBeenCalledWith(
			GOOGLE_OAUTH_URL,
			expect.objectContaining({ redirect: 'follow' }),
		);
		expect(result.url).toBe(PUBLIC_GOOGLE_OAUTH_URL);
		expect(result.documents?.[0].url).toBe(PUBLIC_GOOGLE_OAUTH_URL);
	});

	it('read accepts a public docs URL for a GitBook markdown registry entry', async () => {
		const fetchMock = stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[FIGMA_CREDENTIALS_URL]: '# Figma credentials\n\nOAuth2 setup steps.',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'read',
			url: PUBLIC_FIGMA_CREDENTIALS_URL,
		});

		expect(fetchMock).toHaveBeenCalledWith(
			FIGMA_CREDENTIALS_URL,
			expect.objectContaining({ redirect: 'follow' }),
		);
		expect(result.url).toBe(PUBLIC_FIGMA_CREDENTIALS_URL);
		expect(result.documents?.[0].url).toBe(PUBLIC_FIGMA_CREDENTIALS_URL);
	});

	it('uses stale cached registry when refresh fails', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-06-23T08:00:00.000Z'));
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(createResponse(N8N_DOCS_REGISTRY_URL, REGISTRY))
			.mockRejectedValueOnce(new Error('network down'));
		vi.stubGlobal('fetch', fetchMock);
		const tool = createN8nDocsTool(createMockContext());

		await executeTool<N8nDocsToolResult>(tool, {
			action: 'search',
			query: 'Gmail OAuth',
			intent: 'credential-setup',
		});

		vi.setSystemTime(new Date('2026-06-23T08:06:00.000Z'));
		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'search',
			query: 'Gmail OAuth',
			intent: 'credential-setup',
		});

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(result.matches?.[0].url).toBe(PUBLIC_GOOGLE_OAUTH_URL);
		expect(result.hint).toContain('Using cached n8n docs registry');
	});

	it('returns a structured error when the registry cannot be fetched', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => await Promise.reject(new Error('offline'))),
		);
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'search',
			query: 'credentials',
		});

		expect(result.matches).toEqual([]);
		expect(result.error).toBe('offline');
		expect(result.hint).toContain('Could not load n8n docs registry');
	});

	it('truncates over-limit docs page content deterministically', async () => {
		stubFetchWithMap({
			[N8N_DOCS_REGISTRY_URL]: REGISTRY,
			[CREATE_EDIT_URL]: '# Create and edit credentials\n\n0123456789abcdefghijklmnopqrstuvwxyz',
		});
		const tool = createN8nDocsTool(createMockContext());

		const result = await executeTool<N8nDocsToolResult>(tool, {
			action: 'lookup',
			query: 'Create and edit credentials',
			documentationUrl:
				'https://docs.n8n.io/build/understand-workflows/create-and-edit-credentials/',
			maxPages: 1,
			maxContentLength: 20,
		});

		expect(result.documents?.[0].truncated).toBe(true);
		expect(result.documents?.[0].content).toContain('# Create and edit cr');
		expect(result.documents?.[0].content).not.toContain('abcdefghijklmnopqrstuvwxyz');
	});
});
