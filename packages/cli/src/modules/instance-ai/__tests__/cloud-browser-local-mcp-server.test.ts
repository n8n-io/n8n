import type { Logger } from '@n8n/backend-common';
import { GATEWAY_CONFIRMATION_REQUIRED_PREFIX, type McpToolCallResult } from '@n8n/api-types';
import type { DomainAccessTracker } from '@n8n/instance-ai';
import {
	createBrowserTools,
	type AffectedResource,
	type BrowserToolkit,
	type PageChangeDetails,
	type ToolDefinition,
} from '@n8n/mcp-browser';
import { OperationalError } from '@n8n/errors';
import type { Mock } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod/v3';

import {
	CLOUD_BROWSER_TOOLS,
	CloudBrowserLocalMcpServer,
	SESSION_IDLE_TIMEOUT_MS,
	START_SESSION_TOOL_NAME,
	USER_CONTROL_TIMEOUT_MS,
} from '../browser/cloud-browser-local-mcp-server';
import type { BrowserDomainGate } from '../browser/browser.helpers';
import type { CloudBrowserSessionProvider } from '../browser/cloud-browser-session-provider';
import type { SavedLoginPolicy } from '../browser/cloud-browser-saved-login-policy';

describe('CloudBrowserLocalMcpServer', () => {
	const scope = { userId: 'user-1', threadId: 'thread-1', taskId: 'task-1' };
	const noSessionResult = {
		content: [
			{
				type: 'text',
				text: 'No browser session is open. Call browser_start_session with a URL to open a session.',
			},
		],
		isError: true,
	};
	const disconnectedResult = {
		content: [
			{
				type: 'text',
				text: 'The browser session closed unexpectedly. Its pages, sign-ins and cookies are gone. Call browser_start_session with a URL to open a session.',
			},
		],
		isError: true,
	};
	const idleResult = {
		content: [
			{
				type: 'text',
				text: 'The browser session was closed because no browser tool was used for 15 minutes. Its pages, sign-ins and cookies are gone. Call browser_start_session with a URL to open a session.',
			},
		],
		isError: true,
	};

	const hostResource = (host: string): AffectedResource => ({
		toolGroup: 'browser',
		kind: 'host',
		resource: host,
		description: `Browser: ${host}`,
	});

	/** The payload of a confirmation request, or `undefined` for any other result. */
	const confirmationRequest = (result: McpToolCallResult): unknown => {
		const text = result.content[0]?.type === 'text' ? result.content[0].text : '';
		if (!result.isError || !text.startsWith(GATEWAY_CONFIRMATION_REQUIRED_PREFIX)) return;
		return JSON.parse(text.slice(GATEWAY_CONFIRMATION_REQUIRED_PREFIX.length));
	};

	function fakeToolkit() {
		const navigate = {
			name: 'browser_navigate',
			inputSchema: z.object({ url: z.string() }),
			execute: vi.fn(async ({ url }: { url: string }) => ({
				content: [{ type: 'text', text: `opened ${url}` }],
			})),
			// Like the real tool: the URL's host, or 'browser' when it has none.
			getAffectedResources: ({ url }: { url: string }) => [
				hostResource(new URL(url).hostname || 'browser'),
			],
		} as unknown as ToolDefinition;
		const connection = {
			isConnected: true,
			getConnection: () => state,
			connect: vi.fn().mockResolvedValue(undefined),
			disconnect: vi.fn().mockResolvedValue(undefined),
		};
		// Like the real connection, its own hook marks it as disconnected.
		const connectionOnDisconnect = vi.fn(() => {
			connection.isConnected = false;
		});
		const adapter: {
			onPageChange?: (change: PageChangeDetails) => void;
			onDisconnect?: (reason: string, details?: { blockingExtensionIds: string[] }) => void;
			getPageUrl: Mock<(pageId: string) => string | undefined>;
			getTargetId: Mock<(pageId: string) => Promise<string | undefined>>;
			clearSiteDataExcept: Mock<(domain: string) => Promise<void>>;
			hasVisitedOnlySite: Mock<(domain: string) => boolean>;
		} = {
			onDisconnect: connectionOnDisconnect,
			getPageUrl: vi.fn(),
			getTargetId: vi.fn(async (pageId: string) => `target-${pageId}`),
			clearSiteDataExcept: vi.fn().mockResolvedValue(undefined),
			// Most tests visit other sites, or do not care.
			hasVisitedOnlySite: vi.fn().mockReturnValue(false),
		};
		const state = { activePageId: 'page-1', adapter };
		const click = {
			name: 'browser_click',
			inputSchema: z.object({ ref: z.string() }),
			execute: vi.fn(async ({ ref }: { ref: string }) => ({
				content: [{ type: 'text', text: `clicked ${ref}` }],
			})),
			// Like the real tool: the host of the page it acts on.
			getAffectedResources: () => [hostResource('current.example.com')],
		} as unknown as ToolDefinition;
		const createCredential = {
			name: 'browser_create_credential',
			inputSchema: z.object({ name: z.string() }),
			execute: vi.fn(),
			getAffectedResources: ({ name }: { name: string }) => [
				{
					toolGroup: 'browser',
					kind: 'credential-write',
					resource: 'credentials',
					description: `Create credential "${name}"`,
				},
			],
		} as unknown as ToolDefinition;
		const tabList = {
			name: 'browser_tab_list',
			inputSchema: z.object({}),
			execute: vi.fn(async () => ({ content: [{ type: 'text', text: 'windows' }] })),
			getAffectedResources: () => [],
		};
		const tabClose = {
			name: 'browser_tab_close',
			inputSchema: z.object({ pageId: z.string() }),
			execute: vi.fn(async ({ pageId }: { pageId: string }) => ({
				content: [{ type: 'text', text: `closed ${pageId}` }],
			})),
			getAffectedResources: () => [],
		};
		const connect = {
			name: 'browser_connect',
			inputSchema: z.object({}),
			execute: vi.fn(),
			getAffectedResources: () => [],
		};
		return {
			tools: [navigate, click, createCredential, tabList, tabClose, connect],
			connection,
			adapter,
			connectionOnDisconnect,
		} as unknown as BrowserToolkit & {
			connection: typeof connection;
			adapter: typeof adapter;
			connectionOnDisconnect: typeof connectionOnDisconnect;
		};
	}

	function setup(options: { savedLoginPolicy?: SavedLoginPolicy } = {}) {
		// A test can pass `savedLoginPolicy: undefined` to open the server without a policy.
		let savedLoginPolicy: SavedLoginPolicy | undefined =
			'savedLoginPolicy' in options ? options.savedLoginPolicy : { mode: 'all', sites: [] };
		/** Changes the admin's rules while the server runs. */
		const setSavedLoginPolicy = (policy: SavedLoginPolicy) => {
			savedLoginPolicy = policy;
		};
		const sessionProvider = mock<CloudBrowserSessionProvider>();
		// Sessions created and not yet released, so a test can check what is left open.
		const openSessions = new Set<string>();
		let sessionCount = 0;
		sessionProvider.createSession.mockImplementation(async () => {
			sessionCount++;
			const id = `sess-${sessionCount}`;
			openSessions.add(id);
			return { id, connectUrl: `wss://connect/${sessionCount}`, regionId: 'eu-central-1' };
		});
		sessionProvider.releaseSession.mockImplementation(async (_scope, id) => {
			openSessions.delete(id);
		});
		sessionProvider.createLoginProfile.mockResolvedValue('login-profile-1');
		sessionProvider.listSavedLoginProfiles.mockResolvedValue([]);
		const toolkits: Array<ReturnType<typeof fakeToolkit>> = [];
		const createToolkit = vi.fn((connectUrl?: string) => {
			const toolkit = fakeToolkit();
			// Only session toolkits, not the one the constructor lists the tools from.
			if (connectUrl) toolkits.push(toolkit);
			return toolkit;
		});
		const logger = mock<Logger>();
		// Allows every site unless a test says otherwise.
		const tracker = mock<DomainAccessTracker>();
		tracker.isHostAllowed.mockReturnValue(true);
		const domainGate: BrowserDomainGate = { tracker, runId: 'run-1' };
		const server = new CloudBrowserLocalMcpServer({
			scope,
			sessionProvider,
			getSavedLoginPolicy: savedLoginPolicy && (() => savedLoginPolicy!),
			createToolkit,
			toolContext: { dir: '/tmp' },
			domainGate,
			logger,
		});
		const start = async (args: Record<string, unknown>) =>
			await server.callTool({ name: START_SESSION_TOOL_NAME, arguments: args });
		return {
			server,
			sessionProvider,
			openSessions,
			createToolkit,
			toolkits,
			start,
			logger,
			tracker,
			domainGate,
			setSavedLoginPolicy,
		};
	}

	describe('tool listing', () => {
		it('lists browser_start_session first, then only the allowed toolkit tools', () => {
			const { server } = setup();

			const names = server.getAvailableTools().map((tool) => tool.name);

			expect(names).toEqual([
				START_SESSION_TOOL_NAME,
				'browser_navigate',
				'browser_click',
				'browser_create_credential',
				'browser_tab_list',
				'browser_tab_close',
			]);
		});

		it('allows only tools that exist in the real toolkit', () => {
			const toolkitNames = createBrowserTools({ mode: 'remote' }).tools.map((tool) => tool.name);

			expect(toolkitNames).toEqual(expect.arrayContaining([...CLOUD_BROWSER_TOOLS]));
		});

		it('returns its tools for the browser category only', () => {
			const { server } = setup();

			expect(server.getToolsByCategory('browser')).toBe(server.getAvailableTools());
			expect(server.getToolsByCategory('filesystem')).toEqual([]);
		});
	});

	describe('access gate', () => {
		const deniedResult = {
			content: [{ type: 'text', text: 'Access denied by user' }],
			isError: true,
		};
		const toolOn = (toolkit: ReturnType<typeof fakeToolkit>, name: string) =>
			toolkit.tools.find((tool) => tool.name === name)!;
		const noHostResult = {
			content: [
				{
					type: 'text',
					text: 'This browser action only works on websites. Use a website address.',
				},
			],
			isError: true,
		};
		const domainRequest = (host: string) => ({
			toolGroup: 'browser',
			kind: 'host',
			resource: host,
			description: `Browser: ${host}`,
			options: ['denyOnce', 'allowOnce', 'allowForSession'],
		});

		describe('browser_start_session', () => {
			it('asks about the URL host and opens no session', async () => {
				const { sessionProvider, tracker, start } = setup();
				tracker.isHostAllowed.mockReturnValue(false);

				const result = await start({ url: 'https://example.com/login' });

				expect(confirmationRequest(result)).toEqual(domainRequest('example.com'));
				expect(tracker.isHostAllowed).toHaveBeenCalledWith('example.com', 'run-1');
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it.each([
				['allowOnce', 'approveOnce'],
				['allowForSession', 'approveDomain'],
			] as const)(
				'records %s and opens the session when the call runs again',
				async (decision, method) => {
					const { sessionProvider, tracker, start } = setup();
					tracker.isHostAllowed.mockReturnValue(false);

					const result = await start({ url: 'https://example.com', _confirmation: decision });

					expect(result).toEqual({
						content: [{ type: 'text', text: 'opened https://example.com' }],
					});
					expect(tracker[method]).toHaveBeenCalled();
					expect(sessionProvider.createSession).toHaveBeenCalledTimes(1);
				},
			);

			it('opens no session when the user denies the URL host', async () => {
				const { sessionProvider, tracker, start } = setup();
				tracker.isHostAllowed.mockReturnValue(false);

				const result = await start({ url: 'https://example.com', _confirmation: 'denyOnce' });

				expect(result).toEqual(deniedResult);
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('opens no session when the admin blocks browser access', async () => {
				const { sessionProvider, domainGate, start } = setup();
				domainGate.permissionMode = 'blocked';

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual({
					content: [{ type: 'text', text: 'Browser access blocked by admin' }],
					isError: true,
				});
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('uses a replaced gate from the next call on', async () => {
				const { server, sessionProvider, tracker, start } = setup();
				server.setDomainGate({ tracker, runId: 'run-2', permissionMode: 'blocked' });

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual({
					content: [{ type: 'text', text: 'Browser access blocked by admin' }],
					isError: true,
				});
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('opens the session without asking when the admin allows every site', async () => {
				const { sessionProvider, tracker, domainGate, start } = setup();
				domainGate.permissionMode = 'always_allow';
				tracker.isHostAllowed.mockReturnValue(false);

				await start({ url: 'https://example.com' });

				expect(sessionProvider.createSession).toHaveBeenCalledTimes(1);
			});

			it.each(['about:blank', 'data:text/html,<p>hi</p>', 'file:///etc/passwd'])(
				'refuses %s, which has no host, and opens no session',
				async (url) => {
					const { sessionProvider, start } = setup();

					const result = await start({ url });

					expect(result).toEqual(noHostResult);
					expect(sessionProvider.createSession).not.toHaveBeenCalled();
				},
			);

			it.each([
				'javascript://example.com/%0Adocument.title',
				'chrome://settings',
				'ftp://example.com/file.txt',
			])(
				'refuses %s, which is not an http or https URL, and opens no session even when every site is allowed',
				async (url) => {
					const { sessionProvider, domainGate, start } = setup();
					domainGate.permissionMode = 'always_allow';

					const result = await start({ url });

					expect(result).toEqual(noHostResult);
					expect(sessionProvider.createSession).not.toHaveBeenCalled();
				},
			);

			it('refuses a host called "browser", which cannot load in the cloud browser', async () => {
				const { sessionProvider, start } = setup();

				const result = await start({ url: 'http://browser:8080' });

				expect(result).toEqual(noHostResult);
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});
		});

		describe('other browser tools', () => {
			it('asks about the page an action touches, and does not run it', async () => {
				const { server, toolkits, tracker, start } = setup();
				await start({ url: 'https://example.com' });
				tracker.isHostAllowed.mockReturnValue(false);

				const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

				expect(confirmationRequest(result)).toEqual(domainRequest('current.example.com'));
				expect(toolOn(toolkits[0], 'browser_click').execute).not.toHaveBeenCalled();
			});

			it("runs the action with the user's answer, without passing the answer to the tool", async () => {
				const { server, toolkits, tracker, start } = setup();
				await start({ url: 'https://example.com' });
				tracker.isHostAllowed.mockReturnValue(false);

				const result = await server.callTool({
					name: 'browser_click',
					arguments: { ref: 'e1', _confirmation: 'allowOnce' },
				});

				expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
				expect(tracker.approveOnce).toHaveBeenCalledWith('run-1', 'current.example.com');
				expect(toolOn(toolkits[0], 'browser_click').execute).toHaveBeenCalledWith(
					{ ref: 'e1' },
					{ dir: '/tmp' },
				);
			});

			it('asks about a credential write', async () => {
				const { server, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				const result = await server.callTool({
					name: 'browser_create_credential',
					arguments: { name: 'Acme API' },
				});

				expect(confirmationRequest(result)).toEqual({
					toolGroup: 'browser',
					kind: 'credential-write',
					resource: 'credentials',
					description: 'Create credential "Acme API"',
					options: ['denyOnce', 'allowOnce'],
				});
				expect(toolOn(toolkits[0], 'browser_create_credential').execute).not.toHaveBeenCalled();
			});

			it('creates the credential when the user allows it once', async () => {
				const { server, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				await server.callTool({
					name: 'browser_create_credential',
					arguments: { name: 'Acme API', _confirmation: 'allowOnce' },
				});

				expect(toolOn(toolkits[0], 'browser_create_credential').execute).toHaveBeenCalled();
			});

			it('applies the answer to the first resource that needs one, then asks about the next', async () => {
				const { server, toolkits, tracker, start } = setup();
				await start({ url: 'https://example.com' });
				const click = toolOn(toolkits[0], 'browser_click');
				click.getAffectedResources = () => [
					hostResource('one.example.com'),
					hostResource('two.example.com'),
					hostResource('three.example.com'),
				];
				tracker.isHostAllowed.mockImplementation((host) => host === 'one.example.com');

				const result = await server.callTool({
					name: 'browser_click',
					arguments: { ref: 'e1', _confirmation: 'allowOnce' },
				});

				expect(tracker.approveOnce).toHaveBeenCalledTimes(1);
				expect(tracker.approveOnce).toHaveBeenCalledWith('run-1', 'two.example.com');
				expect(confirmationRequest(result)).toEqual(domainRequest('three.example.com'));
				expect(click.execute).not.toHaveBeenCalled();
			});

			it('refuses a navigation to a URL with no host', async () => {
				const { server, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				const result = await server.callTool({
					name: 'browser_navigate',
					arguments: { url: 'about:blank' },
				});

				expect(result).toEqual(noHostResult);
				expect(toolOn(toolkits[0], 'browser_navigate').execute).toHaveBeenCalledTimes(1);
			});

			it('refuses a page action on a page with no host, even when every site is allowed', async () => {
				const { server, toolkits, domainGate, start } = setup();
				await start({ url: 'https://example.com' });
				domainGate.permissionMode = 'always_allow';
				const click = toolOn(toolkits[0], 'browser_click');
				click.getAffectedResources = () => [hostResource('browser')];

				const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

				expect(result).toEqual(noHostResult);
				expect(click.execute).not.toHaveBeenCalled();
			});

			it('does not run a tool whose resources cannot be read', async () => {
				const { server, toolkits, start } = setup();
				await start({ url: 'https://example.com' });
				const click = toolOn(toolkits[0], 'browser_click');
				click.getAffectedResources = () => {
					throw new Error('no page');
				};

				const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

				expect(result.isError).toBe(true);
				expect(click.execute).not.toHaveBeenCalled();
			});

			it('asks about an action called during a session start, on the new session', async () => {
				const { server, sessionProvider, toolkits, tracker, start } = setup();
				tracker.isHostAllowed.mockImplementation((host) => host === 'example.com');
				let openSession!: () => void;
				sessionProvider.createSession.mockImplementationOnce(async () => {
					await new Promise<void>((resolve) => (openSession = resolve));
					return { id: 'sess-1', connectUrl: 'wss://connect/1', regionId: 'eu-central-1' };
				});

				const started = start({ url: 'https://example.com' });
				await vi.waitFor(() => expect(sessionProvider.createSession).toHaveBeenCalled());
				const navigated = server.callTool({
					name: 'browser_navigate',
					arguments: { url: 'https://other.example.com' },
				});
				openSession();
				const [, result] = await Promise.all([started, navigated]);

				expect(confirmationRequest(result)).toEqual(domainRequest('other.example.com'));
				const navigate = toolOn(toolkits[0], 'browser_navigate');
				expect(navigate.execute).toHaveBeenCalledTimes(1);
				expect(navigate.execute).toHaveBeenCalledWith(
					{ url: 'https://example.com' },
					{ dir: '/tmp' },
				);
			});
		});
	});

	describe('browser_start_session', () => {
		it('returns an error without a URL and opens no session', async () => {
			const { sessionProvider, start } = setup();

			const result = await start({});

			expect(result.isError).toBe(true);
			expect(sessionProvider.createSession).not.toHaveBeenCalled();
		});

		it('returns an error for a malformed URL and opens no session', async () => {
			const { sessionProvider, start } = setup();

			const result = await start({ url: 'not a url' });

			expect(result.isError).toBe(true);
			expect(sessionProvider.createSession).not.toHaveBeenCalled();
		});

		it('opens a session, connects to it and navigates to the URL', async () => {
			const { sessionProvider, createToolkit, toolkits, start } = setup();

			const result = await start({ url: 'https://example.com' });

			expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
				proxyCountry: undefined,
				loginProfileId: 'login-profile-1',
			});
			expect(createToolkit).toHaveBeenCalledWith('wss://connect/1');
			expect(toolkits[0].connection.connect).toHaveBeenCalled();
			expect(result).toEqual({ content: [{ type: 'text', text: 'opened https://example.com' }] });
		});

		it('opens the session through a proxy in the given country, in upper case', async () => {
			const { sessionProvider, start } = setup();

			await start({ url: 'https://example.com', proxyCountry: 'de' });

			expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
				proxyCountry: 'DE',
				loginProfileId: 'login-profile-1',
			});
		});

		describe('browser region country', () => {
			const navigateResult = {
				content: [{ type: 'text' as const, text: 'opened https://example.com' }],
				structuredContent: { url: 'https://example.com' },
			};

			function setupWithRegionCountry(regionCountry?: string) {
				const context = setup();
				context.sessionProvider.createSession.mockResolvedValueOnce({
					id: 'sess-1',
					connectUrl: 'wss://connect/1',
					regionId: 'eu-central-1',
					...(regionCountry ? { regionCountry } : {}),
				});
				context.createToolkit.mockImplementationOnce(() => {
					const toolkit = fakeToolkit();
					vi.mocked(toolkit.tools[0].execute).mockResolvedValue(navigateResult);
					return toolkit;
				});
				return context;
			}

			it('returns where sites see the browser', async () => {
				const { start } = setupWithRegionCountry('DE');

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual({
					...navigateResult,
					structuredContent: {
						url: 'https://example.com',
						browserLocation: { regionCountry: 'DE' },
					},
				});
			});

			it('returns the proxy country next to the region country', async () => {
				const { start } = setupWithRegionCountry('US');

				const result = await start({ url: 'https://example.com', proxyCountry: 'de' });

				expect(result.structuredContent).toEqual({
					url: 'https://example.com',
					browserLocation: { regionCountry: 'US', proxyCountry: 'DE' },
				});
			});

			it('returns the navigate result unchanged without a region country or proxy', async () => {
				const { start } = setupWithRegionCountry();

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual(navigateResult);
			});

			it('returns a failed navigate result unchanged', async () => {
				const { sessionProvider, createToolkit, start } = setup();
				sessionProvider.createSession.mockResolvedValueOnce({
					id: 'sess-1',
					connectUrl: 'wss://connect/1',
					regionId: 'eu-central-1',
					regionCountry: 'DE',
				});
				createToolkit.mockImplementationOnce(() => {
					const toolkit = fakeToolkit();
					vi.mocked(toolkit.tools[0].execute).mockResolvedValue({
						content: [{ type: 'text', text: 'navigation failed' }],
						isError: true,
					});
					return toolkit;
				});

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual({
					content: [{ type: 'text', text: 'navigation failed' }],
					isError: true,
				});
			});
		});

		it.each(['DEU', 'D', '12', ''])(
			'returns an error for the country code "%s" and opens no session',
			async (proxyCountry) => {
				const { sessionProvider, start } = setup();

				const result = await start({ url: 'https://example.com', proxyCountry });

				expect(result).toEqual({
					content: [
						{
							type: 'text',
							text: 'proxyCountry must be a two-letter country code, for example "DE".',
						},
					],
					isError: true,
				});
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			},
		);

		it('returns an error for each invalid argument', async () => {
			const { sessionProvider, start } = setup();

			const result = await start({ url: 'not a url', proxyCountry: 'DEU' });

			expect(result).toEqual({
				content: [
					{
						type: 'text',
						text:
							'browser_start_session needs a URL. ' +
							'proxyCountry must be a two-letter country code, for example "DE".',
					},
				],
				isError: true,
			});
			expect(sessionProvider.createSession).not.toHaveBeenCalled();
		});

		it('ends the open session before it opens the next one', async () => {
			const { sessionProvider, toolkits, start } = setup();
			await start({ url: 'https://example.com' });

			await start({ url: 'https://example.org' });

			expect(toolkits[0].connection.disconnect).toHaveBeenCalled();
			expect(sessionProvider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
			expect(sessionProvider.createSession).toHaveBeenCalledTimes(2);
		});

		it('releases the session and returns an error when connecting fails', async () => {
			const { openSessions, createToolkit, start } = setup();
			createToolkit.mockImplementationOnce(() => {
				const toolkit = fakeToolkit();
				toolkit.connection.connect.mockRejectedValue(new Error('CDP refused'));
				return toolkit;
			});

			const result = await start({ url: 'https://example.com' });

			expect(result).toEqual({
				content: [{ type: 'text', text: 'Could not open a browser session: CDP refused' }],
				isError: true,
			});
			expect(openSessions.size).toBe(0);
		});

		it('releases the session and returns an error when creating the toolkit fails', async () => {
			const { openSessions, createToolkit, start } = setup();
			createToolkit.mockImplementationOnce(() => {
				throw new Error('toolkit failed');
			});

			const result = await start({ url: 'https://example.com' });

			expect(result).toEqual({
				content: [{ type: 'text', text: 'Could not open a browser session: toolkit failed' }],
				isError: true,
			});
			expect(openSessions.size).toBe(0);
		});

		it('closes the first session when two starts overlap', async () => {
			const { server, openSessions, start } = setup();

			await Promise.all([
				start({ url: 'https://one.example.com' }),
				start({ url: 'https://two.example.com' }),
			]);

			expect([...openSessions]).toEqual(['sess-2']);

			await server.release();

			expect(openSessions.size).toBe(0);
		});

		it('runs an action called during a session start on the new session', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://one.example.com' });

			const restarted = start({ url: 'https://two.example.com' });
			const clicked = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			const [, result] = await Promise.all([restarted, clicked]);

			expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
			const clickOn = (index: number) =>
				toolkits[index].tools.find(({ name }) => name === 'browser_click')!.execute;
			expect(clickOn(1)).toHaveBeenCalledTimes(1);
			expect(clickOn(0)).not.toHaveBeenCalled();
		});

		it('logs a release that fails instead of throwing', async () => {
			const { server, sessionProvider, logger, start } = setup();
			await start({ url: 'https://example.com' });
			sessionProvider.releaseSession.mockRejectedValueOnce(new Error('HTTP 502'));

			await expect(server.release()).resolves.toBeUndefined();

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to release cloud browser session',
				expect.objectContaining({ sessionId: 'sess-1', errorName: 'Error' }),
			);
		});

		it('waits for a start in progress before it releases', async () => {
			const { server, openSessions, start } = setup();

			const started = start({ url: 'https://example.com' });
			await server.release();
			await started;

			expect(openSessions.size).toBe(0);
		});

		it('keeps starting sessions after a start fails', async () => {
			const { sessionProvider, start } = setup();
			sessionProvider.createSession.mockRejectedValueOnce(new Error('HTTP 502'));

			const [failed, started] = await Promise.all([
				start({ url: 'https://one.example.com' }),
				start({ url: 'https://two.example.com' }),
			]);

			expect(failed.isError).toBe(true);
			expect(started).toEqual({
				content: [{ type: 'text', text: 'opened https://two.example.com' }],
			});
		});

		it('returns an error when no session can be created', async () => {
			const { sessionProvider, toolkits, start } = setup();
			sessionProvider.createSession.mockRejectedValue(new Error('HTTP 402'));

			const result = await start({ url: 'https://example.com' });

			expect(result).toEqual({
				content: [{ type: 'text', text: 'Could not open a browser session: HTTP 402' }],
				isError: true,
			});
			expect(toolkits).toHaveLength(0);
		});
	});

	describe('logging a session that does not open', () => {
		it("logs the status code and the gateway's own error, and nothing else from it", async () => {
			const { sessionProvider, logger, start } = setup();
			sessionProvider.createSession.mockRejectedValue(
				new OperationalError('Something went wrong while processing your request.', {
					extra: {
						statusCode: 500,
						gatewayErrorType: 'ai_gateway_internal_error',
						gatewayErrorMessage: 'Something went wrong while processing your request.',
						body: 'proj_123',
					},
				}),
			);

			await start({ url: 'https://example.com', proxyCountry: 'US' });

			expect(logger.warn).toHaveBeenCalledWith('Failed to create a cloud browser session', {
				taskId: scope.taskId,
				usesSavedLogin: false,
				regionId: undefined,
				proxyCountry: 'US',
				errorName: 'OperationalError',
				statusCode: 500,
				gatewayErrorType: 'ai_gateway_internal_error',
				gatewayErrorMessage: 'Something went wrong while processing your request.',
			});
		});

		it('does not log the message of an error that did not come from the gateway', async () => {
			const { sessionProvider, logger, start } = setup();
			sessionProvider.createSession.mockRejectedValue(
				new OperationalError('Invalid project id proj_123', { extra: { statusCode: 400 } }),
			);

			await start({ url: 'https://example.com' });

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to create a cloud browser session',
				expect.objectContaining({ statusCode: 400 }),
			);
			expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('proj_123');
		});

		it('logs that the session used a saved login, and the region it was saved in', async () => {
			const { sessionProvider, logger, start } = setup();
			sessionProvider.listSavedLoginProfiles.mockResolvedValue([
				{
					id: 'saved-login-1',
					domain: 'example.com',
					savedAt: new Date('2026-11-01T10:00:00Z'),
					savedLocation: { regionId: 'eu-central-1' },
				},
			]);
			sessionProvider.createSession.mockRejectedValue(new Error('HTTP 500'));

			await start({ url: 'https://example.com', _confirmation: 'allowWithSavedLogin' });

			expect(logger.warn).toHaveBeenCalledWith(
				'Failed to create a cloud browser session',
				expect.objectContaining({ usesSavedLogin: true, regionId: 'eu-central-1' }),
			);
		});

		it('does not log the connect error, which can contain the signing key', async () => {
			const { createToolkit, logger, start } = setup();
			createToolkit.mockImplementationOnce(() => {
				const toolkit = fakeToolkit();
				toolkit.connection.connect.mockRejectedValue(
					new Error('connect failed: wss://connect.example.com/?signingKey=secret-key'),
				);
				return toolkit;
			});

			await start({ url: 'https://example.com' });

			expect(logger.warn).toHaveBeenCalledWith('Failed to connect to a cloud browser session', {
				taskId: scope.taskId,
				sessionId: 'sess-1',
				usesSavedLogin: false,
				errorName: 'Error',
			});
			expect(JSON.stringify(vi.mocked(logger.warn).mock.calls)).not.toContain('secret-key');
		});
	});

	describe('other browser tools', () => {
		it('refuses a call on a tab other than the active one', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });

			const result = await server.callTool({
				name: 'browser_click',
				arguments: { ref: 'e1', pageId: 'page-2' },
			});

			expect(result).toEqual({
				content: [
					{
						type: 'text',
						text: 'Browser tools work only in the current window. When a site opens a new window, the tools move to it.',
					},
				],
				isError: true,
			});
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).not.toHaveBeenCalled();
		});

		it('refuses a call with a pageId when the connection is gone', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.getConnection = () => {
				throw new Error('Not connected');
			};

			const result = await server.callTool({
				name: 'browser_click',
				arguments: { ref: 'e1', pageId: 'page-1' },
			});

			expect(result).toEqual({
				content: [
					{
						type: 'text',
						text: 'Browser tools work only in the current window. When a site opens a new window, the tools move to it.',
					},
				],
				isError: true,
			});
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).not.toHaveBeenCalled();
		});

		it('runs a call that names the active tab', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });

			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1', pageId: 'page-1' } });

			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).toHaveBeenCalled();
		});

		it('asks for browser_start_session when no session is open', async () => {
			const { server } = setup();

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual(noSessionResult);
		});

		it('releases a session whose connection dropped and says its state is gone', async () => {
			const { server, openSessions, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual(disconnectedResult);
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).not.toHaveBeenCalled();
			expect(openSessions.size).toBe(0);
		});

		it('releases a dropped session once when parallel calls find it', async () => {
			const { server, sessionProvider, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;

			await Promise.all([
				server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } }),
				server.callTool({ name: 'browser_click', arguments: { ref: 'e2' } }),
			]);

			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
		});

		it('keeps saying the session dropped until a new one is started', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;
			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e2' } });

			expect(result).toEqual(disconnectedResult);
		});

		it('stops saying the session dropped once a start is attempted, even if it fails', async () => {
			const { server, sessionProvider, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;
			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			sessionProvider.createSession.mockRejectedValueOnce(new Error('HTTP 502'));
			await start({ url: 'https://example.com' });

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual(noSessionResult);
		});

		it('runs tools on a new session after the old one dropped', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;
			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			await start({ url: 'https://example.com' });
			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
		});

		it('runs the tool on the active session with the tool context', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).toHaveBeenCalledWith({ ref: 'e1' }, { dir: '/tmp' });
		});

		it.each(['browser_connect', 'browser_does_not_exist'])(
			'refuses %s, which is not a tool the model can call',
			async (name) => {
				const { server, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				const result = await server.callTool({ name, arguments: {} });

				expect(result).toEqual({
					content: [{ type: 'text', text: `Unknown browser tool: ${name}` }],
					isError: true,
				});
				const connect = toolkits[0].tools.find((tool) => tool.name === 'browser_connect');
				expect(connect?.execute).not.toHaveBeenCalled();
			},
		);
	});

	describe('release', () => {
		const releasedResult = {
			content: [{ type: 'text', text: 'The browser task has ended. No browser tools can run.' }],
			isError: true,
		};

		it('refuses every later call and opens no new session', async () => {
			const { server, sessionProvider, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			await server.release();

			const [restarted, clicked] = await Promise.all([
				start({ url: 'https://example.org' }),
				server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } }),
			]);

			expect(restarted).toEqual(releasedResult);
			expect(clicked).toEqual(releasedResult);
			expect(sessionProvider.createSession).toHaveBeenCalledTimes(1);
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).not.toHaveBeenCalled();
		});

		it('opens no session for a start that waited for the release', async () => {
			const { server, sessionProvider, openSessions, start } = setup();

			const released = server.release();
			const result = await start({ url: 'https://example.com' });
			await released;

			expect(result).toEqual(releasedResult);
			expect(sessionProvider.createSession).not.toHaveBeenCalled();
			expect(openSessions.size).toBe(0);
		});

		it('refuses an action that waited for the release', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });

			const released = server.release();
			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await released;

			expect(result).toEqual(releasedResult);
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			expect(click?.execute).not.toHaveBeenCalled();
		});

		it('can be called twice', async () => {
			const { server, sessionProvider, start } = setup();
			await start({ url: 'https://example.com' });

			await server.release();
			await expect(server.release()).resolves.toBeUndefined();

			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
		});
	});

	describe('idle release', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('releases the session after the idle timeout', async () => {
			const { server, openSessions, start } = setup();
			await start({ url: 'https://example.com' });

			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

			expect(openSessions.size).toBe(0);
			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			expect(result).toEqual(idleResult);
		});

		it('restarts the idle timeout after each tool call', async () => {
			const { server, openSessions, start } = setup();
			await start({ url: 'https://example.com' });

			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS - 1000);
			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS - 1000);

			expect([...openSessions]).toEqual(['sess-1']);

			await vi.advanceTimersByTimeAsync(1000);

			expect(openSessions.size).toBe(0);
		});

		it('does not release the session while a tool call is running', async () => {
			const { server, openSessions, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click');
			let finishClick: () => void = () => {};
			vi.mocked(click!.execute).mockImplementation(
				async () =>
					await new Promise((resolve) => {
						finishClick = () => resolve({ content: [{ type: 'text', text: 'clicked' }] });
					}),
			);

			const call = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS * 2);

			expect([...openSessions]).toEqual(['sess-1']);

			finishClick();
			await call;
			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

			expect(openSessions.size).toBe(0);
		});

		it('does not start the idle timeout when no session is open', async () => {
			const { server, sessionProvider } = setup();

			await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

			expect(sessionProvider.releaseSession).not.toHaveBeenCalled();
		});

		it('stops the idle timeout when the session is released', async () => {
			const { server, sessionProvider, start } = setup();
			await start({ url: 'https://example.com' });

			await server.release();
			await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
		});
	});

	describe('user control', () => {
		const releasedMessage = 'The browser task has ended. No browser tools can run.';
		const userControlTimeoutMessage =
			'The browser session was closed because the user did not return control within 30 minutes. Its pages, sign-ins and cookies are gone. Report the task as blocked.';
		const skippedResult = {
			content: [
				{
					type: 'text',
					text: 'The user took control of the browser, so this call did not run. Call browser_snapshot to see the page, then continue.',
				},
			],
		};
		const clickOn = (toolkit: ReturnType<typeof fakeToolkit>) =>
			toolkit.tools.find(({ name }) => name === 'browser_click')!.execute;

		it('refuses to give control when no session is open', () => {
			const { server } = setup();

			expect(server.giveControlToUser()).toBe(
				'No browser session is open. Call browser_start_session with a URL to open a session.',
			);
			expect(server.isUserInControl()).toBe(false);
		});

		it('refuses to give control after the release', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });
			await server.release();

			expect(server.giveControlToUser()).toBe(releasedMessage);
			expect(server.isUserInControl()).toBe(false);
		});

		it('says whether the user is in control', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });

			expect(server.isUserInControl()).toBe(false);
			expect(server.giveControlToUser()).toBeUndefined();
			expect(server.isUserInControl()).toBe(true);
			expect(await server.returnControlToAgent()).toEqual({
				returned: true,
				loginWillBeSaved: false,
			});
			expect(server.isUserInControl()).toBe(false);
		});

		it('holds a tool call until control returns, then skips it', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			server.giveControlToUser();

			const call = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await server.returnControlToAgent();

			expect(await call).toEqual(skippedResult);
			expect(clickOn(toolkits[0])).not.toHaveBeenCalled();
		});

		describe('user control notes', () => {
			it('keeps the note out of the skipped tool result and queues it for the agent', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();

				const call = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
				await server.returnControlToAgent('I accepted the cookie banner');

				expect(await call).toEqual(skippedResult);
				expect(server.drainUserControlNotes()).toEqual(['I accepted the cookie banner']);
			});

			it('queues the note when no tool call was waiting', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();

				await server.returnControlToAgent('I signed in');

				expect(server.drainUserControlNotes()).toEqual(['I signed in']);
			});

			it('returns the notes oldest first and clears them', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();
				await server.returnControlToAgent('first');
				server.giveControlToUser();
				await server.returnControlToAgent('second');

				expect(server.drainUserControlNotes()).toEqual(['first', 'second']);
				expect(server.drainUserControlNotes()).toEqual([]);
			});

			it('queues nothing when the user gives no note', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();

				await server.returnControlToAgent();

				expect(server.drainUserControlNotes()).toEqual([]);
			});

			it('queues nothing when the user is not in control', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });

				await server.returnControlToAgent('x');

				expect(server.drainUserControlNotes()).toEqual([]);
			});
		});

		it('skips a call when the user takes control while it waits for the access check', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			const click = toolkits[0].tools.find(({ name }) => name === 'browser_click')!;
			click.getAffectedResources = () => {
				server.giveControlToUser();
				return [hostResource('current.example.com')];
			};

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual(skippedResult);
			expect(clickOn(toolkits[0])).not.toHaveBeenCalled();
		});

		it('runs tool calls again after control returns', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			server.giveControlToUser();
			await server.returnControlToAgent();

			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
			expect(clickOn(toolkits[0])).toHaveBeenCalledTimes(1);
		});

		it('returns the released error to a held tool call on release', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			server.giveControlToUser();

			const call = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			await server.release();

			expect(await call).toEqual({
				content: [{ type: 'text', text: releasedMessage }],
				isError: true,
			});
			expect(server.isUserInControl()).toBe(false);
			expect(clickOn(toolkits[0])).not.toHaveBeenCalled();
		});

		it('refuses to return control when the user is not in control', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });
			const listener = vi.fn();
			server.setControlReturnedListener(listener);

			expect(await server.returnControlToAgent('x')).toEqual({
				returned: false,
				error: 'The user does not have control of the browser.',
			});
			expect(listener).not.toHaveBeenCalled();
		});

		it('tells the listener when the user gives control back', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });
			const listener = vi.fn();
			server.setControlReturnedListener(listener);
			server.giveControlToUser();

			await server.returnControlToAgent();

			expect(listener).toHaveBeenCalledTimes(1);
		});

		it('keeps one wait when control is given twice', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });
			server.giveControlToUser();

			const first = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			expect(server.giveControlToUser()).toBeUndefined();
			const second = server.callTool({ name: 'browser_click', arguments: { ref: 'e2' } });
			await server.returnControlToAgent('done');

			expect(await first).toEqual(skippedResult);
			expect(await second).toEqual(skippedResult);
			expect(server.isUserInControl()).toBe(false);
		});

		describe('requestUserAction', () => {
			it('gives the user control and resolves when they return it', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });

				const request = server.requestUserAction({ isLoginRequest: false });
				expect(server.isUserInControl()).toBe(true);
				await server.returnControlToAgent('Signed in');

				expect(await request).toEqual({ returned: true });
				expect(server.drainUserControlNotes()).toEqual(['Signed in']);
			});

			it('does not give control when no session is open', async () => {
				const { server } = setup();

				expect(await server.requestUserAction({ isLoginRequest: false })).toEqual({
					returned: false,
					error:
						'No browser session is open. Call browser_start_session with a URL to open a session.',
				});
				expect(server.isUserInControl()).toBe(false);
			});

			it('resolves as not returned when the browser is released', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });

				const request = server.requestUserAction({ isLoginRequest: false });
				await server.release();

				expect(await request).toEqual({ returned: false, error: releasedMessage });
			});
		});

		describe('idle limit', () => {
			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('keeps the session open for the longer limit while the user is in control', async () => {
				const { server, openSessions, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();

				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

				expect([...openSessions]).toEqual(['sess-1']);

				await vi.advanceTimersByTimeAsync(USER_CONTROL_TIMEOUT_MS - SESSION_IDLE_TIMEOUT_MS);

				expect(openSessions.size).toBe(0);
			});

			it('ends the wait when the user does not return control in time', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });

				const request = server.requestUserAction({ isLoginRequest: false });
				const call = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
				await vi.advanceTimersByTimeAsync(USER_CONTROL_TIMEOUT_MS);

				expect(await request).toEqual({ returned: false, error: userControlTimeoutMessage });
				expect(await call).toEqual({
					content: [{ type: 'text', text: userControlTimeoutMessage }],
					isError: true,
				});
				expect(server.isUserInControl()).toBe(false);
			});

			it('refuses a new session after the user does not return control in time', async () => {
				const { server, openSessions, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();
				await vi.advanceTimersByTimeAsync(USER_CONTROL_TIMEOUT_MS);

				expect(await start({ url: 'https://example.com' })).toEqual({
					content: [{ type: 'text', text: userControlTimeoutMessage }],
					isError: true,
				});
				expect(openSessions.size).toBe(0);
			});

			it('opens a new session after a normal idle timeout', async () => {
				const { server, openSessions, start } = setup();
				await start({ url: 'https://example.com' });
				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

				await start({ url: 'https://example.com' });

				expect(openSessions.size).toBe(1);
				expect(server.isUserInControl()).toBe(false);
			});

			it('uses the normal limit again after control returns', async () => {
				const { server, openSessions, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();
				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS + 1000);

				await server.returnControlToAgent();
				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS - 1000);

				expect([...openSessions]).toEqual(['sess-1']);

				await vi.advanceTimersByTimeAsync(1000);

				expect(openSessions.size).toBe(0);
				const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
				expect(result).toEqual(idleResult);
			});
		});
	});

	describe('getLiveView', () => {
		it('has no session before the agent opens one', async () => {
			const { server } = setup();

			expect(await server.getLiveView()).toEqual({ status: 'no-session' });
		});

		it('is starting while the session opens', async () => {
			const { server, sessionProvider, start } = setup();
			let openSession!: () => void;
			sessionProvider.createSession.mockImplementationOnce(async () => {
				await new Promise<void>((resolve) => (openSession = resolve));
				return { id: 'sess-1', connectUrl: 'wss://connect/1', regionId: 'eu-central-1' };
			});

			const started = start({ url: 'https://example.com' });
			await vi.waitFor(() => expect(sessionProvider.createSession).toHaveBeenCalled());

			expect(await server.getLiveView()).toEqual({ status: 'starting' });
			openSession();
			await started;
		});

		it('has no session after a session failed to open', async () => {
			const { server, sessionProvider, start } = setup();
			sessionProvider.createSession.mockRejectedValueOnce(new Error('HTTP 502'));

			const result = await start({ url: 'https://example.com' });

			expect(result.isError).toBe(true);
			expect(await server.getLiveView()).toEqual({ status: 'no-session' });
		});

		it('rejects when the live view link cannot be fetched', async () => {
			const { server, sessionProvider, start } = setup();
			sessionProvider.getSessionLiveViewUrl.mockRejectedValue(new Error('HTTP 502'));
			await start({ url: 'https://example.com' });

			await expect(server.getLiveView()).rejects.toThrow('HTTP 502');
		});

		it("returns the session's live view link", async () => {
			const { server, sessionProvider, start } = setup();
			sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');
			await start({ url: 'https://example.com' });

			expect(await server.getLiveView()).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
				loginProfile: { domain: 'example.com' },
			});
			expect(sessionProvider.getSessionLiveViewUrl).toHaveBeenCalledWith(
				scope,
				'sess-1',
				undefined,
			);
		});

		it('says the user is in control while they have the browser', async () => {
			const { server, sessionProvider, start } = setup();
			sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');
			await start({ url: 'https://example.com' });
			server.giveControlToUser();

			expect(await server.getLiveView()).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
				loginProfile: { domain: 'example.com' },
				userHasTakenOver: true,
			});

			await server.returnControlToAgent();

			expect(await server.getLiveView()).toEqual({
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
				loginProfile: { domain: 'example.com' },
			});
		});

		it('says the user is in control only after they take over, when the agent asked', async () => {
			const { server, sessionProvider, start } = setup();
			sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');
			await start({ url: 'https://example.com' });
			const live = {
				status: 'live',
				liveViewUrl: 'https://live.example.com/1',
				windowId: 'page-1',
				loginProfile: { domain: 'example.com' },
			};

			const request = server.requestUserAction({ isLoginRequest: false });
			expect(server.isUserInControl()).toBe(true);
			expect(await server.getLiveView()).toEqual(live);

			expect(server.giveControlToUser()).toBeUndefined();
			expect(await server.getLiveView()).toEqual({ ...live, userHasTakenOver: true });

			await server.returnControlToAgent();
			expect(await request).toEqual({ returned: true });
			expect(await server.getLiveView()).toEqual(live);
		});

		it('is starting when a new session replaced the one it asked about', async () => {
			const { server, sessionProvider, start } = setup();
			await start({ url: 'https://example.com' });
			sessionProvider.createSession.mockResolvedValueOnce({
				id: 'sess-2',
				connectUrl: 'wss://connect/2',
				regionId: 'eu-central-1',
			});
			sessionProvider.getSessionLiveViewUrl.mockImplementation(async (_scope, sessionId) => {
				// The agent opens a new session while the gateway answers for the first one.
				if (sessionId === 'sess-1') await start({ url: 'https://example.org' });
				return `https://live.example.com/${sessionId}`;
			});

			expect(await server.getLiveView()).toEqual({ status: 'starting' });
		});

		it('is disconnected when the connection dropped', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			toolkits[0].connection.isConnected = false;

			expect(await server.getLiveView()).toEqual({
				status: 'disconnected',
				reason: 'connectionLost',
			});
		});

		it('is not found once the task released its browser', async () => {
			const { server, start } = setup();
			await start({ url: 'https://example.com' });
			await server.release();

			expect(await server.getLiveView()).toEqual({ status: 'not-found' });
		});

		describe('after an idle timeout', () => {
			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('is disconnected', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

				expect(await server.getLiveView()).toEqual({
					status: 'disconnected',
					reason: 'idleTimeout',
				});
			});

			it('is disconnected for a user control timeout when the user had the browser', async () => {
				const { server, start } = setup();
				await start({ url: 'https://example.com' });
				server.giveControlToUser();
				await vi.advanceTimersByTimeAsync(USER_CONTROL_TIMEOUT_MS);

				expect(await server.getLiveView()).toEqual({
					status: 'disconnected',
					reason: 'userControlTimeout',
				});
			});
		});
	});

	describe('windows', () => {
		const otherWindowResult = {
			content: [
				{
					type: 'text',
					text: 'Browser tools work only in the current window. When a site opens a new window, the tools move to it.',
				},
			],
			isError: true,
		};
		const openedNote = (pageId: string, host?: string) =>
			`A new window opened${host ? ` on ${host}` : ''}. Browser tools now act in it. ` +
			`If you do not need it, close it with browser_tab_close and pageId "${pageId}". ` +
			'When it closes, the tools act on the previous window again.';
		const closedNote = (host: string) =>
			`The window closed. Browser tools act on the previous window on ${host} again.`;

		async function setupWithSession() {
			const context = setup();
			await context.start({ url: 'https://example.com' });
			const toolkit = context.toolkits[0];
			const toolOn = (name: string) => toolkit.tools.find((tool) => tool.name === name)!;
			return {
				...context,
				toolkit,
				toolOn,
				openWindow: (pageId: string) => toolkit.adapter.onPageChange?.({ type: 'opened', pageId }),
				closeWindow: (pageId: string) => toolkit.adapter.onPageChange?.({ type: 'closed', pageId }),
				currentWindow: () => toolkit.connection.getConnection().activePageId,
				click: async () =>
					await context.server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } }),
			};
		}

		describe('current window', () => {
			it('makes a window that opens the current window', async () => {
				const { openWindow, currentWindow } = await setupWithSession();

				openWindow('page-2');

				expect(currentWindow()).toBe('page-2');
			});

			it('makes the previous window current again when the current one closes', async () => {
				const { openWindow, closeWindow, currentWindow } = await setupWithSession();
				openWindow('page-2');

				closeWindow('page-2');

				expect(currentWindow()).toBe('page-1');
			});

			it('follows a popup that opens from a popup', async () => {
				const { openWindow, closeWindow, currentWindow } = await setupWithSession();

				openWindow('page-2');
				openWindow('page-3');
				expect(currentWindow()).toBe('page-3');

				closeWindow('page-3');
				expect(currentWindow()).toBe('page-2');

				closeWindow('page-2');
				expect(currentWindow()).toBe('page-1');
			});

			it('moves the tools to a window that a tool call opened only after the call returns', async () => {
				const { server, toolOn, openWindow, currentWindow, click } = await setupWithSession();
				const listener = vi.fn();
				server.setCurrentWindowListener(listener);
				let windowWhileRunning: string | undefined;
				vi.mocked(toolOn('browser_click').execute).mockImplementationOnce(async () => {
					openWindow('page-2');
					// The toolkit builds the result from the active page at this point.
					windowWhileRunning = currentWindow();
					return { content: [{ type: 'text', text: 'clicked e1' }] };
				});

				await click();

				expect(windowWhileRunning).toBe('page-1');
				expect(currentWindow()).toBe('page-2');
				// The live view still shows the new window at once.
				expect(listener).toHaveBeenCalledTimes(1);
			});

			it('moves the tools to a new window only after every parallel tool call returns', async () => {
				const { toolOn, openWindow, currentWindow, click } = await setupWithSession();
				let finishFirst: () => void = () => {};
				let finishSecond: () => void = () => {};
				vi.mocked(toolOn('browser_click').execute)
					.mockImplementationOnce(async () => {
						await new Promise<void>((resolve) => {
							finishFirst = resolve;
						});
						return { content: [{ type: 'text', text: 'clicked e1' }] };
					})
					.mockImplementationOnce(async () => {
						await new Promise<void>((resolve) => {
							finishSecond = resolve;
						});
						return { content: [{ type: 'text', text: 'clicked e2' }] };
					});

				const first = click();
				const second = click();
				await vi.waitFor(() => expect(toolOn('browser_click').execute).toHaveBeenCalledTimes(2));
				openWindow('page-2');
				finishFirst();
				await first;

				// The second call still runs in the first window.
				expect(currentWindow()).toBe('page-1');

				finishSecond();
				await second;

				expect(currentWindow()).toBe('page-2');
			});

			it('moves the tools to the current window when a tool call fails', async () => {
				const { toolOn, openWindow, currentWindow, click } = await setupWithSession();
				vi.mocked(toolOn('browser_click').execute).mockImplementationOnce(async () => {
					openWindow('page-2');
					throw new Error('Click failed');
				});

				await click();

				expect(currentWindow()).toBe('page-2');
			});

			it('keeps the top window current when a window below it closes', async () => {
				const { openWindow, closeWindow, currentWindow } = await setupWithSession();
				openWindow('page-2');
				openWindow('page-3');

				closeWindow('page-2');
				expect(currentWindow()).toBe('page-3');

				closeWindow('page-3');
				expect(currentWindow()).toBe('page-1');
			});
		});

		describe('current window listener', () => {
			it('is called only when the current window changes', async () => {
				const { server, openWindow, closeWindow } = await setupWithSession();
				const listener = vi.fn();
				server.setCurrentWindowListener(listener);

				openWindow('page-2');
				expect(listener).toHaveBeenCalledTimes(1);

				// Known windows, unknown windows and windows below the top change nothing.
				openWindow('page-2');
				closeWindow('page-9');
				openWindow('page-3');
				closeWindow('page-2');
				expect(listener).toHaveBeenCalledTimes(2);

				closeWindow('page-3');
				expect(listener).toHaveBeenCalledTimes(3);
			});

			it('is not called for a session that was replaced', async () => {
				const { server, toolkits, start } = setup();
				const listener = vi.fn();
				server.setCurrentWindowListener(listener);
				await start({ url: 'https://one.example.com' });
				await start({ url: 'https://two.example.com' });

				toolkits[0].adapter.onPageChange?.({ type: 'opened', pageId: 'page-2' });
				expect(listener).not.toHaveBeenCalled();

				toolkits[1].adapter.onPageChange?.({ type: 'opened', pageId: 'page-2' });
				expect(listener).toHaveBeenCalledTimes(1);
			});

			it('is not called when the connection is gone', async () => {
				const { server, toolkit, openWindow } = await setupWithSession();
				const listener = vi.fn();
				server.setCurrentWindowListener(listener);
				toolkit.connection.getConnection = () => {
					throw new Error('Not connected');
				};

				openWindow('page-2');

				expect(listener).not.toHaveBeenCalled();
			});
		});

		describe('window change note', () => {
			it('notes a window that a tool call opened', async () => {
				const { toolkit, toolOn, openWindow, click } = await setupWithSession();
				toolkit.adapter.getPageUrl.mockReturnValue('https://login.example.com/sign-in');
				vi.mocked(toolOn('browser_click').execute).mockImplementationOnce(async () => {
					openWindow('page-2');
					return { content: [{ type: 'text', text: 'clicked e1' }] };
				});

				const result = await click();

				expect(result).toEqual({
					content: [
						{ type: 'text', text: 'clicked e1' },
						{ type: 'text', text: openedNote('page-2', 'login.example.com') },
					],
				});
				expect(toolkit.adapter.getPageUrl).toHaveBeenCalledWith('page-2');
			});

			it('notes a window change once', async () => {
				const { openWindow, click } = await setupWithSession();
				openWindow('page-2');
				await click();

				const result = await click();

				expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
			});

			it('notes a window that closed', async () => {
				const { toolkit, openWindow, closeWindow, click } = await setupWithSession();
				toolkit.adapter.getPageUrl.mockReturnValue('https://example.com/');
				openWindow('page-2');
				await click();
				closeWindow('page-2');

				const result = await click();

				expect(result.content).toEqual([
					{ type: 'text', text: 'clicked e1' },
					{ type: 'text', text: closedNote('example.com') },
				]);
			});

			it('notes a window that opened while the user had control', async () => {
				const { server, openWindow, click } = await setupWithSession();
				server.giveControlToUser();
				openWindow('page-2');
				await server.returnControlToAgent();

				const result = await click();

				expect(result.content).toEqual([
					{ type: 'text', text: 'clicked e1' },
					{ type: 'text', text: openedNote('page-2') },
				]);
			});

			it('notes nothing when a window opened and closed between two calls', async () => {
				const { openWindow, closeWindow, click } = await setupWithSession();
				openWindow('page-2');
				closeWindow('page-2');

				const result = await click();

				expect(result).toEqual({ content: [{ type: 'text', text: 'clicked e1' }] });
			});

			it('puts the note first in the structured content', async () => {
				const { toolOn, openWindow, click } = await setupWithSession();
				vi.mocked(toolOn('browser_click').execute).mockResolvedValueOnce({
					content: [{ type: 'text', text: 'clicked e1' }],
					structuredContent: { clicked: true },
				});
				openWindow('page-2');

				const result = await click();

				expect(result.structuredContent).toEqual({
					windowChange: openedNote('page-2'),
					clicked: true,
				});
				expect(Object.keys(result.structuredContent ?? {})[0]).toBe('windowChange');
			});
		});

		describe('tool calls', () => {
			it('runs a call that names the current window', async () => {
				const { server, toolOn, openWindow } = await setupWithSession();
				openWindow('page-2');

				await server.callTool({
					name: 'browser_click',
					arguments: { ref: 'e1', pageId: 'page-2' },
				});

				expect(toolOn('browser_click').execute).toHaveBeenCalled();
			});

			it('refuses a call with the pageId of a window below the current one', async () => {
				const { server, toolOn, openWindow } = await setupWithSession();
				openWindow('page-2');

				const result = await server.callTool({
					name: 'browser_click',
					arguments: { ref: 'e1', pageId: 'page-1' },
				});

				expect(result).toEqual(otherWindowResult);
				expect(toolOn('browser_click').execute).not.toHaveBeenCalled();
			});

			it('refuses to close the first window', async () => {
				const { server, toolOn } = await setupWithSession();

				const result = await server.callTool({
					name: 'browser_tab_close',
					arguments: { pageId: 'page-1' },
				});

				expect(result).toEqual({
					content: [
						{
							type: 'text',
							text: 'This is the first window of the session, so it cannot be closed. Only a window that a site opened can be closed.',
						},
					],
					isError: true,
				});
				expect(toolOn('browser_tab_close').execute).not.toHaveBeenCalled();
			});

			it('closes a window that a site opened', async () => {
				const { server, toolOn, openWindow, closeWindow, currentWindow } = await setupWithSession();
				openWindow('page-2');
				vi.mocked(toolOn('browser_tab_close').execute).mockImplementationOnce(async () => {
					closeWindow('page-2');
					return { content: [{ type: 'text', text: 'closed page-2' }] };
				});

				const result = await server.callTool({
					name: 'browser_tab_close',
					arguments: { pageId: 'page-2' },
				});

				// The agent never saw page-2, so no change is noted.
				expect(result).toEqual({ content: [{ type: 'text', text: 'closed page-2' }] });
				expect(currentWindow()).toBe('page-1');
			});

			it('refuses to close a window other than the current one', async () => {
				const { server, toolOn, openWindow } = await setupWithSession();
				openWindow('page-2');

				const result = await server.callTool({
					name: 'browser_tab_close',
					arguments: { pageId: 'page-1' },
				});

				expect(result).toEqual(otherWindowResult);
				expect(toolOn('browser_tab_close').execute).not.toHaveBeenCalled();
			});
		});

		describe('live view', () => {
			it('looks up no target id with one window', async () => {
				const { server, sessionProvider, toolkit } = await setupWithSession();
				sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');

				expect(await server.getLiveView()).toEqual({
					status: 'live',
					liveViewUrl: 'https://live.example.com/1',
					windowId: 'page-1',
					loginProfile: { domain: 'example.com' },
				});
				expect(toolkit.adapter.getTargetId).not.toHaveBeenCalled();
				expect(sessionProvider.getSessionLiveViewUrl).toHaveBeenCalledWith(
					scope,
					'sess-1',
					undefined,
				);
			});

			it('shows the current window when a site opened one', async () => {
				const { server, sessionProvider, toolkit, openWindow } = await setupWithSession();
				sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/2');
				openWindow('page-2');

				expect(await server.getLiveView()).toEqual({
					status: 'live',
					liveViewUrl: 'https://live.example.com/2',
					windowId: 'page-2',
					loginProfile: { domain: 'example.com' },
				});
				expect(toolkit.adapter.getTargetId).toHaveBeenCalledWith('page-2');
				expect(sessionProvider.getSessionLiveViewUrl).toHaveBeenCalledWith(
					scope,
					'sess-1',
					'target-page-2',
				);
			});

			it('asks for the first tab when the current window has no target id', async () => {
				const { server, sessionProvider, toolkit, openWindow } = await setupWithSession();
				sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');
				toolkit.adapter.getTargetId.mockResolvedValue(undefined);
				openWindow('page-2');

				expect(await server.getLiveView()).toMatchObject({ status: 'live', windowId: 'page-2' });
				expect(sessionProvider.getSessionLiveViewUrl).toHaveBeenCalledWith(
					scope,
					'sess-1',
					undefined,
				);
			});

			it('shows the first window again when the popup closes', async () => {
				const { server, sessionProvider, toolkit, openWindow, closeWindow } =
					await setupWithSession();
				sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');
				openWindow('page-2');
				closeWindow('page-2');

				expect(await server.getLiveView()).toMatchObject({ status: 'live', windowId: 'page-1' });
				expect(toolkit.adapter.getTargetId).not.toHaveBeenCalled();
			});
		});
	});

	// Tests for ending the session when its connection drops.
	describe('connection drop', () => {
		const dropConnection = (toolkit: ReturnType<typeof fakeToolkit>) =>
			toolkit.adapter.onDisconnect?.('browser_closed');

		it('releases the session and says the connection was lost', async () => {
			const { server, openSessions, sessionProvider, toolkits, logger, start } = setup();
			await start({ url: 'https://example.com' });

			dropConnection(toolkits[0]);

			await vi.waitFor(() => expect(openSessions.size).toBe(0));
			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
			expect(logger.warn).toHaveBeenCalledWith('Cloud browser session lost', {
				taskId: 'task-1',
				sessionId: 'sess-1',
			});
			expect(await server.getLiveView()).toEqual({
				status: 'disconnected',
				reason: 'connectionLost',
			});
			const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });
			expect(result).toEqual(disconnectedResult);
		});

		it('ends a wait for the user with the closed unexpectedly error', async () => {
			const { server, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			const request = server.requestUserAction({ isLoginRequest: false });
			const heldCall = server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

			dropConnection(toolkits[0]);

			expect(await request).toEqual({
				returned: false,
				error: disconnectedResult.content[0].text,
			});
			expect(await heldCall).toEqual(disconnectedResult);
			expect(server.isUserInControl()).toBe(false);
		});

		it("runs the connection's own disconnect hook first", async () => {
			const { sessionProvider, toolkits, start } = setup();
			await start({ url: 'https://example.com' });
			const details = { blockingExtensionIds: [] };

			toolkits[0].adapter.onDisconnect?.('browser_closed', details);

			const { connectionOnDisconnect } = toolkits[0];
			expect(connectionOnDisconnect).toHaveBeenCalledWith('browser_closed', details);
			await vi.waitFor(() => expect(sessionProvider.releaseSession).toHaveBeenCalled());
			expect(connectionOnDisconnect.mock.invocationCallOrder[0]).toBeLessThan(
				sessionProvider.releaseSession.mock.invocationCallOrder[0],
			);
		});

		it('keeps the reason of a session the task released', async () => {
			const { server, sessionProvider, toolkits, logger, start } = setup();
			await start({ url: 'https://example.com' });
			await server.release();

			dropConnection(toolkits[0]);

			expect(await server.getLiveView()).toEqual({ status: 'not-found' });
			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
			expect(logger.warn).not.toHaveBeenCalledWith('Cloud browser session lost', expect.anything());
		});

		it('does not touch the new session when a replaced session drops', async () => {
			const { server, openSessions, sessionProvider, toolkits, start } = setup();
			sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/2');
			await start({ url: 'https://one.example.com' });
			await start({ url: 'https://two.example.com' });

			dropConnection(toolkits[0]);

			expect([...openSessions]).toEqual(['sess-2']);
			expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
			expect(await server.getLiveView()).toMatchObject({ status: 'live' });
		});

		describe('after an idle timeout', () => {
			beforeEach(() => vi.useFakeTimers());
			afterEach(() => vi.useRealTimers());

			it('keeps the idle timeout reason', async () => {
				const { server, sessionProvider, toolkits, logger, start } = setup();
				await start({ url: 'https://example.com' });
				await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

				dropConnection(toolkits[0]);

				expect(await server.getLiveView()).toEqual({
					status: 'disconnected',
					reason: 'idleTimeout',
				});
				expect(sessionProvider.releaseSession).toHaveBeenCalledTimes(1);
				expect(logger.warn).not.toHaveBeenCalledWith(
					'Cloud browser session lost',
					expect.anything(),
				);
			});
		});
	});

	describe('saved logins', () => {
		/** The login profile of the session, as the gateway returns it once saved. */
		const savedResult = {
			id: 'login-profile-1',
			domain: 'example.com',
			savedAt: new Date('2026-10-01T00:00:00Z'),
		};
		/** Lets `requestUserAction` note the site of the page before the test goes on. */
		const settle = async () => await new Promise((resolve) => setTimeout(resolve, 0));

		async function setupSignIn({
			regionId = 'eu-central-1',
			url = 'https://example.com',
			proxyCountry,
		}: { regionId?: string; url?: string; proxyCountry?: string } = {}) {
			const context = setup();
			const { sessionProvider, start, toolkits } = context;
			sessionProvider.createSession.mockResolvedValueOnce({
				id: 'sess-1',
				connectUrl: 'wss://connect/1',
				regionId,
			});
			sessionProvider.saveLoginProfile.mockResolvedValue(savedResult);
			await start({ url, ...(proxyCountry ? { proxyCountry } : {}) });
			const pageUrl = toolkits[0].adapter.getPageUrl;
			pageUrl.mockReturnValue('https://login.example.com/sign-in');
			return { ...context, pageUrl };
		}

		async function askToSignIn(server: CloudBrowserLocalMcpServer) {
			const request = server.requestUserAction({ isLoginRequest: true });
			await settle();
			return { request };
		}

		/** Signs in on example.com and asks to save the login, so it is saved when the session ends. */
		async function setupSavedLogin() {
			const context = await setupSignIn();
			await askToSignIn(context.server);
			await context.server.returnControlToAgent(undefined, true);
			return context;
		}

		describe('opening a session', () => {
			it('creates a login profile for the registrable domain of the URL', async () => {
				const { server, sessionProvider, start } = setup();

				await start({ url: 'https://accounts.example.co.uk/login' });

				expect(sessionProvider.createLoginProfile).toHaveBeenCalledWith(scope);
				expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
					proxyCountry: undefined,
					loginProfileId: 'login-profile-1',
				});
				expect(await server.getLiveView()).toMatchObject({
					loginProfile: { domain: 'example.co.uk' },
				});
			});

			it.each(['http://127.0.0.1:5678', 'http://[::1]:5678', 'http://localhost:5678'])(
				'opens a session without a login profile on %s',
				async (url) => {
					const { server, sessionProvider, start } = setup();
					sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');

					const result = await start({ url });

					expect(result.isError).toBeUndefined();
					expect(sessionProvider.createLoginProfile).not.toHaveBeenCalled();
					expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
						proxyCountry: undefined,
						loginProfileId: undefined,
					});
					expect(await server.getLiveView()).not.toHaveProperty('loginProfile');
				},
			);

			it('opens a session without a login profile when saved logins are turned off', async () => {
				const { server, sessionProvider, start } = setup({
					savedLoginPolicy: { mode: 'off', sites: [] },
				});
				sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');

				const result = await start({ url: 'https://example.com' });

				expect(result.isError).toBeUndefined();
				expect(sessionProvider.createLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.createSession).toHaveBeenCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: undefined }),
				);
				expect(await server.getLiveView()).not.toHaveProperty('loginProfile');

				await server.release();
				expect(sessionProvider.deleteLoginProfile).not.toHaveBeenCalled();
			});

			it('does not save a login when saved logins are turned off', async () => {
				const { server, sessionProvider, toolkits, start } = setup({
					savedLoginPolicy: { mode: 'off', sites: [] },
				});
				await start({ url: 'https://example.com' });
				toolkits[0].adapter.getPageUrl.mockReturnValue('https://example.com/home');
				await askToSignIn(server);

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				await server.release();

				expect(toolkits[0].adapter.clearSiteDataExcept).not.toHaveBeenCalled();
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('opens a session without a login profile when there is no saved login policy', async () => {
				const { sessionProvider, start } = setup({ savedLoginPolicy: undefined });

				await start({ url: 'https://example.com' });

				expect(sessionProvider.listSavedLoginProfiles).not.toHaveBeenCalled();
				expect(sessionProvider.createLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.createSession).toHaveBeenCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: undefined }),
				);
			});

			it.each([
				{ mode: 'only' as const, sites: ['github.com'], url: 'https://example.com' },
				{ mode: 'except' as const, sites: ['example.com'], url: 'https://accounts.example.com' },
			])(
				'opens a session without a login profile on a site the admin blocks ($mode)',
				async ({ mode, sites, url }) => {
					const { server, sessionProvider, start } = setup({ savedLoginPolicy: { mode, sites } });
					sessionProvider.getSessionLiveViewUrl.mockResolvedValue('https://live.example.com/1');

					const result = await start({ url });

					expect(result.isError).toBeUndefined();
					expect(sessionProvider.listSavedLoginProfiles).not.toHaveBeenCalled();
					expect(sessionProvider.createLoginProfile).not.toHaveBeenCalled();
					expect(sessionProvider.createSession).toHaveBeenCalledWith(
						scope,
						expect.objectContaining({ loginProfileId: undefined }),
					);
					expect(await server.getLiveView()).not.toHaveProperty('loginProfile');
				},
			);

			it.each([
				{ mode: 'only' as const, sites: ['example.com'], url: 'https://accounts.example.com' },
				{ mode: 'except' as const, sites: ['github.com'], url: 'https://example.com' },
			])(
				'opens a session with a login profile on a site the admin allows ($mode)',
				async ({ mode, sites, url }) => {
					const { sessionProvider, start } = setup({ savedLoginPolicy: { mode, sites } });

					await start({ url });

					expect(sessionProvider.listSavedLoginProfiles).toHaveBeenCalledWith(scope, 'example.com');
					expect(sessionProvider.createSession).toHaveBeenCalledWith(
						scope,
						expect.objectContaining({ loginProfileId: 'login-profile-1' }),
					);
				},
			);

			it('opens a session without a login profile when creating one fails', async () => {
				const { sessionProvider, logger, start } = setup();
				sessionProvider.createLoginProfile.mockRejectedValue(new Error('HTTP 502'));

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual({ content: [{ type: 'text', text: 'opened https://example.com' }] });
				expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
					proxyCountry: undefined,
					loginProfileId: undefined,
				});
				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to create a login profile, opening the cloud browser session without one',
					expect.objectContaining({ errorName: 'Error' }),
				);
			});

			it('deletes the new login profile when the session cannot be created', async () => {
				const { sessionProvider, start } = setup();
				sessionProvider.createSession.mockRejectedValue(new Error('HTTP 402'));

				const result = await start({ url: 'https://example.com' });

				expect(result.isError).toBe(true);
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});
		});

		describe('session context', () => {
			const navigateResult = {
				content: [{ type: 'text' as const, text: 'opened https://example.com' }],
				structuredContent: { url: 'https://example.com' },
			};

			function setupWithStructuredResult() {
				const context = setup();
				context.createToolkit.mockImplementationOnce(() => {
					const toolkit = fakeToolkit();
					vi.mocked(toolkit.tools[0].execute).mockResolvedValue(navigateResult);
					return toolkit;
				});
				return context;
			}

			it('does not tell the agent about the login profile', async () => {
				const { start } = setupWithStructuredResult();

				const result = await start({ url: 'https://example.com' });

				expect(result).toEqual(navigateResult);
			});
		});

		describe('saving a login', () => {
			it('saves the login on the site the agent asked about after the session ends', async () => {
				const { server, sessionProvider } = await setupSignIn();
				const { request } = await askToSignIn(server);

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: true,
				});
				expect(await request).toEqual({ returned: true });
				expect(server.isUserInControl()).toBe(false);
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();

				await server.release();

				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledWith(scope, {
					id: 'login-profile-1',
					domain: 'example.com',
					location: { regionId: 'eu-central-1', proxyCountry: undefined, proxyCity: undefined },
				});
				expect(sessionProvider.releaseSession.mock.invocationCallOrder[0]).toBeLessThan(
					sessionProvider.saveLoginProfile.mock.invocationCallOrder[0],
				);
			});

			it('saves the login with the proxy country of the session', async () => {
				const { server, sessionProvider } = await setupSignIn({ proxyCountry: 'de' });
				await askToSignIn(server);
				await server.returnControlToAgent(undefined, true);

				await server.release();

				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledWith(
					scope,
					expect.objectContaining({
						location: { regionId: 'eu-central-1', proxyCountry: 'DE', proxyCity: undefined },
					}),
				);
			});

			it('shows in the live view that the login will be saved', async () => {
				const { server } = await setupSignIn();
				await askToSignIn(server);

				await server.returnControlToAgent(undefined, true);

				expect(await server.getLiveView()).toMatchObject({
					loginProfile: { domain: 'example.com', willBeSavedOnSessionEnd: true },
				});
			});

			it('does not save without shouldSaveLogin', async () => {
				const { server, sessionProvider } = await setupSignIn();
				await askToSignIn(server);

				expect(await server.returnControlToAgent()).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('does not save when the user took over without a login request', async () => {
				const { server, sessionProvider } = await setupSignIn();
				server.giveControlToUser();

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(server.isUserInControl()).toBe(false);
			});

			it('does not save when the agent asked for an action that is not a sign-in', async () => {
				const { server, sessionProvider } = await setupSignIn();
				void server.requestUserAction({ isLoginRequest: false });
				await settle();

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('does not save when the user is on another site than the session is for', async () => {
				const { server, sessionProvider, pageUrl } = await setupSignIn();
				await askToSignIn(server);
				pageUrl.mockReturnValue('https://other.example.org/');

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(server.isUserInControl()).toBe(false);
			});

			it('saves a login that the user made through another site, such as Google', async () => {
				const { server, pageUrl } = await setupSignIn();
				pageUrl.mockReturnValue('https://accounts.example.org/sign-in');
				await askToSignIn(server);
				pageUrl.mockReturnValue('https://login.example.com/welcome');

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: true,
				});
			});

			it('does not mark a login to save twice', async () => {
				const { server, sessionProvider } = await setupSavedLogin();
				await askToSignIn(server);

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});

				await server.release();

				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledTimes(1);
			});

			it('does not save when the session has no login profile', async () => {
				const { server, sessionProvider, toolkits, start } = setup();
				sessionProvider.createLoginProfile.mockRejectedValue(new Error('HTTP 502'));
				sessionProvider.createSession.mockResolvedValueOnce({
					id: 'sess-1',
					connectUrl: 'wss://connect/1',
					regionId: 'eu-central-1',
				});
				await start({ url: 'https://example.com' });
				toolkits[0].adapter.getPageUrl.mockReturnValue('https://example.com/');
				await askToSignIn(server);

				expect(await server.returnControlToAgent(undefined, true)).toEqual({
					returned: true,
					loginWillBeSaved: false,
				});
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('deletes the login profile when the save fails after the session ends', async () => {
				const { server, sessionProvider, logger } = await setupSavedLogin();
				sessionProvider.saveLoginProfile.mockRejectedValue(new Error('HTTP 502'));

				await server.release();

				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to save a cloud browser login',
					expect.objectContaining({ errorName: 'Error' }),
				);
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			describe('one saved login for each site', () => {
				/** The saved logins for the site, with the new one, as the gateway lists them. */
				const savedLoginProfiles = [
					{ ...savedResult, id: 'login-profile-1' },
					{ ...savedResult, id: 'old-login-1' },
					{ ...savedResult, id: 'old-login-2' },
				];

				it('deletes the other saved logins for the site after the save', async () => {
					const { server, sessionProvider } = await setupSavedLogin();
					sessionProvider.listSavedLoginProfiles.mockResolvedValue(savedLoginProfiles);

					await server.release();

					expect(sessionProvider.listSavedLoginProfiles).toHaveBeenCalledWith(scope, 'example.com');
					expect(sessionProvider.deleteLoginProfile.mock.calls).toEqual([
						[scope, 'old-login-1'],
						[scope, 'old-login-2'],
					]);
					// Listed after the save, not only when the session opened.
					expect(sessionProvider.saveLoginProfile.mock.invocationCallOrder[0]).toBeLessThan(
						sessionProvider.listSavedLoginProfiles.mock.invocationCallOrder.at(-1)!,
					);
				});

				it('reports the login as saved when the other saved logins cannot be listed', async () => {
					const { server, sessionProvider, logger } = await setupSavedLogin();
					sessionProvider.listSavedLoginProfiles.mockRejectedValue(new Error('HTTP 502'));

					await server.release();

					expect(logger.warn).toHaveBeenCalledWith(
						'Failed to list the other saved cloud browser logins for a site',
						expect.objectContaining({ errorName: 'Error' }),
					);
					expect(server.getLoginSaveResults()).toEqual([
						{ domain: 'example.com', status: 'saved' },
					]);
				});

				it('deletes no other saved login when the save fails', async () => {
					const { server, sessionProvider } = await setupSavedLogin();
					sessionProvider.listSavedLoginProfiles.mockResolvedValue(savedLoginProfiles);
					sessionProvider.saveLoginProfile.mockRejectedValue(new Error('HTTP 502'));

					await server.release();

					expect(sessionProvider.deleteLoginProfile.mock.calls).toEqual([
						[scope, 'login-profile-1'],
					]);
				});

				it('tries every old one and reports the login as saved when one cannot be deleted', async () => {
					const { server, sessionProvider, logger } = await setupSavedLogin();
					sessionProvider.listSavedLoginProfiles.mockResolvedValue(savedLoginProfiles);
					sessionProvider.deleteLoginProfile.mockRejectedValueOnce(new Error('HTTP 502'));

					await server.release();

					expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledTimes(2);
					expect(logger.warn).toHaveBeenCalledWith(
						'Failed to delete a cloud browser login profile',
						expect.objectContaining({ isSaved: true, errorName: 'Error' }),
					);
					expect(server.getLoginSaveResults()).toEqual([
						{ domain: 'example.com', status: 'saved' },
					]);
				});
			});
		});

		describe('when the admin changes the rules while the task runs', () => {
			it('opens the next session without a saved login or a login profile', async () => {
				const { sessionProvider, start, setSavedLoginPolicy } = setup();
				await start({ url: 'https://example.com' });
				sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedResult]);
				setSavedLoginPolicy({ mode: 'off', sites: [] });

				const result = await start({ url: 'https://example.com' });

				expect(result.isError).toBeUndefined();
				expect(sessionProvider.createSession).toHaveBeenLastCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: undefined }),
				);
			});

			it('does not offer to save a login on a site that is no longer allowed', async () => {
				const { server, setSavedLoginPolicy } = await setupSignIn();
				await askToSignIn(server);
				setSavedLoginPolicy({ mode: 'except', sites: ['example.com'] });

				expect(await server.getLoginToSave()).toBeUndefined();
			});

			it('does not save a login that the user chose to save before the change', async () => {
				const { server, sessionProvider, setSavedLoginPolicy } = await setupSavedLogin();
				setSavedLoginPolicy({ mode: 'off', sites: [] });

				await server.release();

				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
				expect(server.getLoginSaveResults()).toEqual([
					{ domain: 'example.com', status: 'notSaved' },
				]);
			});
		});

		describe('getLoginSaveResults', () => {
			it('returns a login that was saved when its session ended', async () => {
				const { server } = await setupSavedLogin();

				await server.release();

				expect(server.getLoginSaveResults()).toEqual([{ domain: 'example.com', status: 'saved' }]);
			});

			it('returns a login that was not saved when the save failed', async () => {
				const { server, sessionProvider } = await setupSavedLogin();
				sessionProvider.saveLoginProfile.mockRejectedValue(new Error('HTTP 502'));

				await server.release();

				expect(server.getLoginSaveResults()).toEqual([
					{ domain: 'example.com', status: 'notSaved' },
				]);
			});

			it('returns a login that was not saved because the connection dropped', async () => {
				const { server, toolkits } = await setupSavedLogin();
				toolkits[0].connection.isConnected = false;
				toolkits[0].adapter.onDisconnect?.('browser_closed');

				await server.release();

				expect(server.getLoginSaveResults()).toEqual([
					{ domain: 'example.com', status: 'notSaved' },
				]);
			});

			it('returns a site once when the user saved its login in two sessions', async () => {
				const { server, sessionProvider, toolkits, start } = await setupSavedLogin();
				sessionProvider.createSession.mockResolvedValueOnce({
					id: 'sess-2',
					connectUrl: 'wss://connect/2',
					regionId: 'eu-central-1',
				});
				sessionProvider.createLoginProfile.mockResolvedValueOnce('login-profile-2');
				await start({ url: 'https://example.com' });
				toolkits[1].adapter.getPageUrl.mockReturnValue('https://example.com/');
				sessionProvider.saveLoginProfile.mockRejectedValue(new Error('HTTP 502'));
				await askToSignIn(server);
				await server.returnControlToAgent(undefined, true);

				await server.release();

				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledTimes(2);
				expect(server.getLoginSaveResults()).toEqual([{ domain: 'example.com', status: 'saved' }]);
			});

			it('returns nothing when the user did not choose to save a login', async () => {
				const { server } = await setupSignIn();
				await askToSignIn(server);
				await server.returnControlToAgent();

				await server.release();

				expect(server.getLoginSaveResults()).toEqual([]);
			});
		});

		describe('getLoginToSave', () => {
			it('returns the site of the login after a sign-in request on that site', async () => {
				const { server } = await setupSignIn();
				await askToSignIn(server);

				expect(await server.getLoginToSave()).toEqual({ domain: 'example.com' });
			});

			it('returns when the user saved the login that a save replaces', async () => {
				const { server, sessionProvider } = await setupSignIn();
				await askToSignIn(server);
				sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedResult]);

				expect(await server.getLoginToSave()).toEqual({
					domain: 'example.com',
					replacesSavedLoginFrom: savedResult.savedAt,
				});
				expect(sessionProvider.listSavedLoginProfiles).toHaveBeenLastCalledWith(
					scope,
					'example.com',
				);
			});

			it('returns nothing when the current page is on another site', async () => {
				const { server, pageUrl } = await setupSignIn();
				await askToSignIn(server);
				pageUrl.mockReturnValue('https://other.example.org/');

				expect(await server.getLoginToSave()).toBeUndefined();
			});

			it('returns nothing when the agent did not ask the user to sign in', async () => {
				const { server } = await setupSignIn();
				server.giveControlToUser();

				expect(await server.getLoginToSave()).toBeUndefined();
			});

			it('returns nothing when the login is already marked to be saved', async () => {
				const { server } = await setupSavedLogin();
				await askToSignIn(server);

				expect(await server.getLoginToSave()).toBeUndefined();
			});

			it('returns nothing when no session is open', async () => {
				const { server } = setup();

				expect(await server.getLoginToSave()).toBeUndefined();
			});

			it('does not mark the login to be saved', async () => {
				const { server } = await setupSignIn();
				await askToSignIn(server);

				await server.getLoginToSave();

				expect(await server.getLiveView()).not.toMatchObject({
					loginProfile: { willBeSavedOnSessionEnd: true },
				});
			});
		});

		describe('ending a session', () => {
			const dropConnection = (toolkit: ReturnType<typeof fakeToolkit>) =>
				toolkit.adapter.onDisconnect?.('browser_closed');

			it('deletes an unsaved login profile after its session is released', async () => {
				const { server, sessionProvider, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				await server.release();

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
				expect(sessionProvider.releaseSession.mock.invocationCallOrder[0]).toBeLessThan(
					sessionProvider.deleteLoginProfile.mock.invocationCallOrder[0],
				);
				expect(toolkits[0].adapter.clearSiteDataExcept).not.toHaveBeenCalled();
			});

			it('deletes the login profile of a session that a new session replaces', async () => {
				const { sessionProvider, start } = setup();
				sessionProvider.createLoginProfile
					.mockResolvedValueOnce('login-profile-1')
					.mockResolvedValueOnce('login-profile-2');
				await start({ url: 'https://example.com' });

				await start({ url: 'https://example.org' });

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledTimes(1);
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			it('deletes the login profile when connecting to the session fails', async () => {
				const { sessionProvider, createToolkit, start } = setup();
				createToolkit.mockImplementationOnce(() => {
					const toolkit = fakeToolkit();
					toolkit.connection.connect.mockRejectedValue(new Error('CDP refused'));
					return toolkit;
				});

				await start({ url: 'https://example.com' });

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			it('deletes the login profile when the connection drops', async () => {
				const { sessionProvider, toolkits, start } = setup();
				await start({ url: 'https://example.com' });

				dropConnection(toolkits[0]);

				await vi.waitFor(() =>
					expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1'),
				);
			});

			it('deletes the login profile when a tool call finds the connection dropped', async () => {
				const { server, sessionProvider, toolkits, start } = setup();
				await start({ url: 'https://example.com' });
				toolkits[0].connection.isConnected = false;

				await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			it('deletes the login profile after an idle timeout', async () => {
				vi.useFakeTimers();
				try {
					const { sessionProvider, start } = setup();
					await start({ url: 'https://example.com' });

					await vi.advanceTimersByTimeAsync(SESSION_IDLE_TIMEOUT_MS);

					expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
				} finally {
					vi.useRealTimers();
				}
			});

			it('logs a failed delete instead of throwing', async () => {
				const { server, sessionProvider, logger, start } = setup();
				await start({ url: 'https://example.com' });
				sessionProvider.deleteLoginProfile.mockRejectedValue(new Error('HTTP 502'));

				await expect(server.release()).resolves.toBeUndefined();

				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to delete a cloud browser login profile',
					expect.objectContaining({ errorName: 'Error' }),
				);
			});

			it('clears the other sites, releases the session, then saves the login', async () => {
				const { server, sessionProvider, toolkits } = await setupSavedLogin();

				await server.release();

				const { adapter, connection } = toolkits[0];
				expect(adapter.clearSiteDataExcept).toHaveBeenCalledWith('example.com');
				const order = (mock: { mock: { invocationCallOrder: number[] } }) =>
					mock.mock.invocationCallOrder[0];
				expect(order(adapter.clearSiteDataExcept)).toBeLessThan(order(connection.disconnect));
				expect(order(connection.disconnect)).toBeLessThan(order(sessionProvider.releaseSession));
				expect(order(sessionProvider.releaseSession)).toBeLessThan(
					order(sessionProvider.saveLoginProfile),
				);
				expect(sessionProvider.deleteLoginProfile).not.toHaveBeenCalled();
			});

			it('does not save the login when clearing the other sites fails', async () => {
				const { server, sessionProvider, toolkits, logger } = await setupSavedLogin();
				toolkits[0].adapter.clearSiteDataExcept.mockRejectedValue(new Error('CDP error'));

				await server.release();

				expect(logger.warn).toHaveBeenCalledWith(
					'Failed to clear other sites from a cloud browser login',
					expect.objectContaining({ errorName: 'Error' }),
				);
				expect(sessionProvider.releaseSession).toHaveBeenCalledWith(scope, 'sess-1');
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			it('does not save the login when the browser cannot clear site data', async () => {
				const { server, sessionProvider, toolkits } = await setupSavedLogin();
				Object.assign(toolkits[0].adapter, { clearSiteDataExcept: undefined });

				await server.release();

				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});

			it('does not save the login when the connection drops', async () => {
				const { sessionProvider, toolkits } = await setupSavedLogin();

				dropConnection(toolkits[0]);

				await vi.waitFor(() =>
					expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1'),
				);
				expect(toolkits[0].adapter.clearSiteDataExcept).not.toHaveBeenCalled();
				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
			});

			it('does not save the login when a tool call finds the connection dropped', async () => {
				const { server, sessionProvider, toolkits } = await setupSavedLogin();
				toolkits[0].connection.isConnected = false;

				await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

				expect(sessionProvider.saveLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'login-profile-1');
			});
		});

		describe('asking before a saved login is used', () => {
			const savedLogin = {
				id: 'saved-login-1',
				domain: 'example.com',
				savedAt: new Date('2026-11-01T10:00:00Z'),
				savedLocation: { regionId: 'us-west-2', proxyCountry: 'US' },
			};
			const savedLoginRequest = (host: string) => ({
				toolGroup: 'browser',
				kind: 'host-with-saved-login',
				resource: host,
				description: `Browser: ${host}`,
				options: ['allowWithSavedLogin', 'allowWithoutSavedLogin', 'denyOnce'],
				savedLogin: { domain: 'example.com', savedAt: '2026-11-01T10:00:00.000Z' },
			});

			function setupWithSavedLogin() {
				const context = setup();
				context.sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);
				return context;
			}

			it('asks the user and opens no session, also when the site is approved', async () => {
				const { sessionProvider, start } = setupWithSavedLogin();

				const result = await start({ url: 'https://mail.example.com/inbox' });

				expect(confirmationRequest(result)).toEqual(savedLoginRequest('mail.example.com'));
				expect(sessionProvider.listSavedLoginProfiles).toHaveBeenCalledWith(scope, 'example.com');
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('asks the user when the admin allows every site', async () => {
				const { domainGate, start } = setupWithSavedLogin();
				domainGate.permissionMode = 'always_allow';

				const result = await start({ url: 'https://example.com' });

				expect(confirmationRequest(result)).toEqual(savedLoginRequest('example.com'));
			});

			it('refuses without asking when the admin blocks browser access', async () => {
				const { sessionProvider, domainGate, start } = setupWithSavedLogin();
				domainGate.permissionMode = 'blocked';

				const result = await start({
					url: 'https://example.com',
					_confirmation: 'allowWithSavedLogin',
				});

				expect(result).toEqual({
					content: [{ type: 'text', text: 'Browser access blocked by admin' }],
					isError: true,
				});
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('opens the session with the saved login where it was saved', async () => {
				const { sessionProvider, tracker, start } = setupWithSavedLogin();

				const result = await start({
					url: 'https://example.com',
					proxyCountry: 'DE',
					_confirmation: 'allowWithSavedLogin',
				});

				expect(result.isError).toBeUndefined();
				expect(tracker.approveOnce).toHaveBeenCalledWith('run-1', 'example.com');
				expect(sessionProvider.createLoginProfile).not.toHaveBeenCalled();
				expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
					regionId: 'us-west-2',
					proxyCountry: 'US',
					loginProfileId: 'saved-login-1',
				});
			});

			it('opens the session with a new login profile without the saved login', async () => {
				const { server, sessionProvider, tracker, start } = setupWithSavedLogin();

				const result = await start({
					url: 'https://example.com',
					proxyCountry: 'DE',
					_confirmation: 'allowWithoutSavedLogin',
				});

				expect(result.isError).toBeUndefined();
				expect(tracker.approveOnce).toHaveBeenCalledWith('run-1', 'example.com');
				expect(sessionProvider.createSession).toHaveBeenCalledWith(scope, {
					proxyCountry: 'DE',
					loginProfileId: 'login-profile-1',
				});
				expect(await server.getLiveView()).toMatchObject({
					loginProfile: { domain: 'example.com' },
				});
			});

			it('opens no session when the user denies, and asks again on the next start', async () => {
				const { sessionProvider, start } = setupWithSavedLogin();

				const denied = await start({ url: 'https://example.com', _confirmation: 'denyOnce' });
				const next = await start({ url: 'https://example.com' });

				expect(denied).toEqual({
					content: [{ type: 'text', text: 'Access denied by user' }],
					isError: true,
				});
				expect(confirmationRequest(next)).toEqual(savedLoginRequest('example.com'));
				expect(sessionProvider.createSession).not.toHaveBeenCalled();
			});

			it('keeps the answer for the host for the rest of the task', async () => {
				const { sessionProvider, start } = setupWithSavedLogin();
				await start({ url: 'https://example.com', _confirmation: 'allowWithoutSavedLogin' });

				const result = await start({ url: 'https://example.com/invoices' });

				expect(result.isError).toBeUndefined();
				expect(sessionProvider.createSession).toHaveBeenCalledTimes(2);
				expect(sessionProvider.createSession).toHaveBeenLastCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: 'login-profile-1' }),
				);
			});

			it('asks again on another host of the same site', async () => {
				const { start } = setupWithSavedLogin();
				await start({ url: 'https://example.com', _confirmation: 'allowWithSavedLogin' });

				const result = await start({ url: 'https://mail.example.com' });

				expect(confirmationRequest(result)).toEqual(savedLoginRequest('mail.example.com'));
			});

			it('asks again on another site', async () => {
				const { sessionProvider, start } = setupWithSavedLogin();
				await start({ url: 'https://example.com', _confirmation: 'allowWithSavedLogin' });
				sessionProvider.listSavedLoginProfiles.mockResolvedValue([
					{
						...savedLogin,
						id: 'saved-login-2',
						domain: 'other.com',
					},
				]);

				const result = await start({ url: 'https://other.com' });

				expect(confirmationRequest(result)).toMatchObject({
					kind: 'host-with-saved-login',
					resource: 'other.com',
				});
			});

			it('opens with a new login profile when the saved login is gone after the answer', async () => {
				const { sessionProvider, tracker, start } = setup();
				tracker.isHostAllowed.mockReturnValue(false);

				const result = await start({
					url: 'https://example.com',
					_confirmation: 'allowWithSavedLogin',
				});

				expect(result.isError).toBeUndefined();
				expect(tracker.approveOnce).toHaveBeenCalledWith('run-1', 'example.com');
				expect(sessionProvider.createSession).toHaveBeenCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: 'login-profile-1' }),
				);
			});

			describe('browser tools after the answer', () => {
				/** Answers the card, then drops the run's grants, as the end of the chat run does. */
				async function setupAnswered() {
					const context = setupWithSavedLogin();
					await context.start({
						url: 'https://example.com',
						_confirmation: 'allowWithSavedLogin',
					});
					context.tracker.isHostAllowed.mockReturnValue(false);
					return context;
				}
				const navigate = { name: 'browser_navigate', arguments: { url: 'https://example.com/a' } };

				it('runs them on the host without asking again', async () => {
					const { server } = await setupAnswered();

					const result = await server.callTool(navigate);

					expect(result).toEqual({
						content: [{ type: 'text', text: 'opened https://example.com/a' }],
					});
				});

				it('runs them in a later run of the task', async () => {
					const { server, tracker } = await setupAnswered();
					server.setDomainGate({ tracker, runId: 'run-2' });

					const result = await server.callTool(navigate);

					expect(result.isError).toBeUndefined();
				});

				it('still asks about another host of the same site', async () => {
					const { server } = await setupAnswered();

					// browser_click acts on current.example.com.
					const result = await server.callTool({ name: 'browser_click', arguments: { ref: 'e1' } });

					expect(confirmationRequest(result)).toMatchObject({
						kind: 'host',
						resource: 'current.example.com',
					});
				});

				it('still asks about another site', async () => {
					const { server } = await setupAnswered();

					const result = await server.callTool({
						name: 'browser_navigate',
						arguments: { url: 'https://other.org' },
					});

					expect(confirmationRequest(result)).toMatchObject({
						kind: 'host',
						resource: 'other.org',
					});
				});

				it('refuses them when the admin blocks browser access later', async () => {
					const { server, tracker } = await setupAnswered();
					server.setDomainGate({ tracker, runId: 'run-2', permissionMode: 'blocked' });

					const result = await server.callTool(navigate);

					expect(result).toEqual({
						content: [{ type: 'text', text: 'Browser access blocked by admin' }],
						isError: true,
					});
				});
			});

			it.each([
				['there are no saved login rules', undefined],
				[
					"the admin's rules do not allow the site",
					{ mode: 'except' as const, sites: ['example.com'] },
				],
			])('does not ask when %s', async (_, savedLoginPolicy) => {
				const { sessionProvider, start } = setup({ savedLoginPolicy });
				sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);

				const result = await start({ url: 'https://example.com' });

				expect(result.isError).toBeUndefined();
				expect(sessionProvider.listSavedLoginProfiles).not.toHaveBeenCalled();
				expect(sessionProvider.createSession).toHaveBeenCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: undefined }),
				);
			});
		});

		describe('a saved login that the session uses', () => {
			const savedLogin = {
				id: 'saved-login-1',
				domain: 'example.com',
				savedAt: new Date('2026-11-01T10:00:00Z'),
				savedLocation: { regionId: 'eu-central-1' },
			};

			async function setupReusedLogin() {
				const context = setup();
				context.sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);
				await context.start({ url: 'https://example.com', _confirmation: 'allowWithSavedLogin' });
				return context;
			}

			function dropConnection(toolkit: ReturnType<typeof fakeToolkit>) {
				toolkit.connection.isConnected = false;
				toolkit.adapter.onDisconnect?.('browser_closed');
			}

			it('keeps the saved login and reports nothing after a clean release', async () => {
				const { server, sessionProvider } = await setupReusedLogin();

				await server.release();

				expect(sessionProvider.deleteLoginProfile).not.toHaveBeenCalled();
				expect(server.getLoginSaveResults()).toEqual([]);
			});

			it('deletes the saved login after a drop and reports it as removed', async () => {
				const { server, sessionProvider, toolkits } = await setupReusedLogin();

				dropConnection(toolkits[0]);
				await server.release();

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-login-1');
				expect(server.getLoginSaveResults()).toEqual([
					{ domain: 'example.com', status: 'removed' },
				]);
			});

			it('does not report a saved login as removed when its delete fails', async () => {
				const { server, sessionProvider, toolkits } = await setupReusedLogin();
				sessionProvider.deleteLoginProfile.mockRejectedValue(new Error('HTTP 502'));

				dropConnection(toolkits[0]);
				await server.release();

				expect(sessionProvider.deleteLoginProfile).toHaveBeenCalledWith(scope, 'saved-login-1');
				expect(server.getLoginSaveResults()).toEqual([]);
			});

			it('keeps the saved login after a drop when the session stayed on its site', async () => {
				const { server, sessionProvider, toolkits } = await setupReusedLogin();
				toolkits[0].adapter.hasVisitedOnlySite.mockReturnValue(true);

				dropConnection(toolkits[0]);
				await server.release();

				expect(toolkits[0].adapter.hasVisitedOnlySite).toHaveBeenCalledWith('example.com');
				expect(sessionProvider.deleteLoginProfile).not.toHaveBeenCalled();
				expect(server.getLoginSaveResults()).toEqual([]);
			});

			it('saves a new login after a drop when the session stayed on its site', async () => {
				const { server, sessionProvider, toolkits } = await setupSavedLogin();
				toolkits[0].adapter.hasVisitedOnlySite.mockReturnValue(true);
				toolkits[0].connection.isConnected = false;
				toolkits[0].adapter.onDisconnect?.('browser_closed');

				await server.release();

				expect(toolkits[0].adapter.clearSiteDataExcept).not.toHaveBeenCalled();
				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledTimes(1);
				expect(server.getLoginSaveResults()).toEqual([{ domain: 'example.com', status: 'saved' }]);
			});

			it('reports a login as removed when it was saved earlier in the task', async () => {
				const { server, sessionProvider, toolkits, start } = await setupSavedLogin();
				sessionProvider.listSavedLoginProfiles.mockResolvedValue([savedLogin]);
				// The new session replaces the first one, which saves its login.
				await start({ url: 'https://example.com', _confirmation: 'allowWithSavedLogin' });

				dropConnection(toolkits[1]);
				await server.release();

				expect(sessionProvider.saveLoginProfile).toHaveBeenCalledTimes(1);
				expect(server.getLoginSaveResults()).toEqual([
					{ domain: 'example.com', status: 'removed' },
				]);
			});

			it('opens the next session only after the dropped saved login is deleted', async () => {
				const { sessionProvider, toolkits, start } = await setupReusedLogin();
				let isDeleted = false;
				sessionProvider.deleteLoginProfile.mockImplementation(async () => {
					await new Promise((resolve) => setTimeout(resolve, 10));
					isDeleted = true;
				});
				sessionProvider.listSavedLoginProfiles.mockImplementation(async () =>
					isDeleted ? [] : [savedLogin],
				);

				dropConnection(toolkits[0]);
				await start({ url: 'https://example.com' });

				expect(sessionProvider.createSession).toHaveBeenLastCalledWith(
					scope,
					expect.objectContaining({ loginProfileId: 'login-profile-1' }),
				);
			});
		});
	});
});
