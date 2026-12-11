import type { BuiltTool } from '@n8n/agents';
import type { Logger } from '@n8n/backend-common';
import type { BrowserToolkit, CallToolResult } from '@n8n/mcp-browser';
import { OperationalError, UserError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';
import type { z } from 'zod';

import type { CloudBrowserSessionManager } from '../cloud-browser-session-manager';
import { createCloudBrowserTools } from '../cloud-browser-tools';

describe('createCloudBrowserTools', () => {
	const sessions = mock<CloudBrowserSessionManager>();
	const isAvailable = vi.fn(async () => true);
	const logger = mock<Logger>();
	/** The toolkit of the open session of each thread. */
	const toolkits = new Map<string, BrowserToolkit>();
	const runContext = {
		persistence: { threadId: 'thread-1', resourceId: 'resource-1' },
		hostContext: { requester: { id: 'user-1' } },
	};
	let tools: BuiltTool[];

	/** What the model gets for a result with this text. */
	const modelText = (text: string) => ({ type: 'content', value: [{ type: 'text', text }] });
	/** The handler threw with this message, so the run records the call as failed. */
	const failedWith = (message: string) => ({ failedWith: message });

	/** Opens a session for `thread-1` whose toolkit has one tool with this name. */
	function openSessionWith(toolName: string, result: CallToolResult) {
		const execute = vi.fn(async () => result);
		const toolkit = { tools: [{ name: toolName, execute }] } as unknown as BrowserToolkit;
		toolkits.set('thread-1', toolkit);
		return execute;
	}

	/** Calls the tool as the runtime does, and returns what the model gets. */
	async function callTool(name: string, input: unknown, ctx: object = runContext) {
		const tool = tools.find((candidate) => candidate.name === name);
		if (!tool?.handler) throw new Error(`No tool ${name}`);
		let output: unknown;
		try {
			// The runtime gives the handler the parsed input.
			output = await tool.handler((tool.inputSchema as z.ZodType).parse(input), ctx);
		} catch (error) {
			return failedWith((error as Error).message);
		}
		return tool.toModelOutput ? tool.toModelOutput(output) : output;
	}

	beforeEach(async () => {
		vi.clearAllMocks();
		isAvailable.mockResolvedValue(true);
		toolkits.clear();
		sessions.use.mockImplementation(async (threadId, fn) => await fn(toolkits.get(threadId)));
		sessions.start.mockResolvedValue({ id: 'sess-1', regionId: 'us-east-1' });
		sessions.closedReason.mockReturnValue(undefined);
		tools = await createCloudBrowserTools({
			sessions,
			isAvailable,
			agentId: 'agent-1',
			projectId: 'project-1',
			logger,
		});
	});

	it('gives the model the start tool and only the allowed browser tools', () => {
		expect(tools.map((tool) => tool.name).sort()).toEqual([
			'browser_back',
			'browser_click',
			'browser_console',
			'browser_content',
			'browser_dialog',
			'browser_drag',
			'browser_forward',
			'browser_hover',
			'browser_navigate',
			'browser_network',
			'browser_press',
			'browser_reload',
			'browser_scroll',
			'browser_select',
			'browser_snapshot',
			'browser_start_session',
			'browser_type',
			'browser_wait',
		]);
		expect(tools.every((tool) => tool.outputTrust === 'untrusted')).toBe(true);
	});

	it('runs a browser tool on the session of the thread and gives its result to the model', async () => {
		const execute = openSessionWith('browser_navigate', {
			content: [{ type: 'text', text: 'ignored' }],
			structuredContent: { url: 'https://example.com/', title: 'Example' },
		});

		const output = await callTool('browser_navigate', { url: 'https://example.com' });

		expect(execute).toHaveBeenCalledWith(
			expect.objectContaining({ url: 'https://example.com' }),
			expect.anything(),
		);
		expect(output).toEqual(modelText('{"url":"https://example.com/","title":"Example"}'));
	});

	it('gives the text of a result without structured content', async () => {
		openSessionWith('browser_back', {
			content: [
				{ type: 'text', text: 'No previous page.' },
				{ type: 'text', text: 'Stay here.' },
			],
			isError: true,
		});

		expect(await callTool('browser_back', {})).toEqual(failedWith('No previous page.\nStay here.'));
	});

	it('gives only the text parts of a result to the model', async () => {
		openSessionWith('browser_back', {
			content: [
				{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' },
				{ type: 'text', text: 'Went back.' },
			],
		});

		expect(await callTool('browser_back', {})).toEqual(modelText('Went back.'));
	});

	it('runs no browser tool for a run without a thread', async () => {
		openSessionWith('browser_back', { content: [{ type: 'text', text: 'Went back.' }] });

		expect(await callTool('browser_back', {}, { hostContext: runContext.hostContext })).toEqual(
			failedWith('The browser is not available in this run.'),
		);
		expect(sessions.use).not.toHaveBeenCalled();
	});

	it('tells the model to start a session when the thread has none', async () => {
		expect(await callTool('browser_back', {})).toEqual(
			failedWith(
				'No browser session is open. Call browser_start_session with a URL to open a session.',
			),
		);
	});

	it.each([
		[
			'idleTimeout' as const,
			'The browser session was closed because no browser tool was used for 15 minutes. Its pages, sign-ins and cookies are gone. Call browser_start_session with a URL to open a session.',
		],
		[
			'connectionLost' as const,
			'The browser session closed unexpectedly. Its pages, sign-ins and cookies are gone. Call browser_start_session with a URL to open a session.',
		],
	])('tells the model why the session of the thread closed: %s', async (reason, message) => {
		sessions.closedReason.mockReturnValue(reason);

		expect(await callTool('browser_back', {})).toEqual(failedWith(message));
		expect(sessions.closedReason).toHaveBeenCalledWith('thread-1');
	});

	it('gives the model a fixed text and logs no message when a browser tool throws', async () => {
		const execute = openSessionWith('browser_back', { content: [] });
		// The message can contain the connect URL of the session.
		execute.mockRejectedValue(new Error('wss://connect.example.com?signingKey=secret'));

		expect(await callTool('browser_back', {})).toEqual(failedWith('The browser tool failed.'));
		expect(logger.warn).toHaveBeenCalledWith('A cloud browser tool failed outside the toolkit', {
			threadId: 'thread-1',
			tool: 'browser_back',
			errorName: 'Error',
		});
	});

	it('does not tell the model to start a session when the session has no such tool', async () => {
		openSessionWith('browser_navigate', { content: [] });

		expect(await callTool('browser_back', {})).toEqual(
			failedWith('This browser tool is not available.'),
		);
	});

	describe('browser_start_session', () => {
		it('opens no session for a run that was cancelled while the availability check ran', async () => {
			const run = new AbortController();
			isAvailable.mockImplementation(async () => {
				run.abort();
				return true;
			});

			const output = await callTool(
				'browser_start_session',
				{ url: 'https://example.com' },
				{ ...runContext, abortSignal: run.signal },
			);

			expect(sessions.start).not.toHaveBeenCalled();
			expect(output).toEqual(
				failedWith('The run was cancelled, so no browser session was opened.'),
			);
		});

		it('opens no session when the cloud browser was turned off after the run started', async () => {
			isAvailable.mockResolvedValue(false);

			const output = await callTool('browser_start_session', { url: 'https://example.com' });

			expect(sessions.start).not.toHaveBeenCalled();
			expect(output).toEqual(
				failedWith('The cloud browser is no longer available, so no browser session was opened.'),
			);
		});

		it('opens a session for the user and the thread of the run, then loads the URL', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [],
					structuredContent: { url: 'https://example.com/' },
				});
				return { id: 'sess-1', regionId: 'us-east-1' };
			});

			const output = await callTool('browser_start_session', {
				url: 'https://example.com',
				proxyCountry: 'de',
			});

			expect(sessions.start).toHaveBeenCalledWith(
				{
					userId: 'user-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					attribution: { agentId: 'agent-1', projectId: 'project-1' },
				},
				{ proxyCountry: 'DE' },
			);
			expect(toolkits.get('thread-1')?.tools[0].execute).toHaveBeenCalledWith(
				{ url: 'https://example.com' },
				expect.anything(),
			);
			expect(output).toEqual(modelText('{"url":"https://example.com/"}'));
		});

		it('tells the model where sites see the browser, before the page', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [],
					structuredContent: { url: 'https://example.com/' },
				});
				return { id: 'sess-1', regionId: 'us-east-1', regionCountry: 'US', proxyCountry: 'DE' };
			});

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				modelText(
					'{"browserLocation":{"regionCountry":"US","proxyCountry":"DE"},"url":"https://example.com/"}',
				),
			);
		});

		it('tells the model the region country of a session without a proxy', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [],
					structuredContent: { url: 'https://example.com/' },
				});
				return { id: 'sess-1', regionId: 'us-east-1', regionCountry: 'US' };
			});

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				modelText('{"browserLocation":{"regionCountry":"US"},"url":"https://example.com/"}'),
			);
		});

		it('adds no location to a session whose countries are not known', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [],
					structuredContent: { url: 'https://example.com/' },
				});
				return { id: 'sess-1', regionId: 'us-east-1' };
			});

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				modelText('{"url":"https://example.com/"}'),
			);
		});

		it('adds no location to a page that failed to load, also when the error has structured content', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [],
					structuredContent: { error: 'Navigation failed' },
					isError: true,
				});
				return { id: 'sess-1', regionId: 'us-east-1', regionCountry: 'US' };
			});

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				failedWith('{"error":"Navigation failed"}'),
			);
		});

		it('opens a session for an http address', async () => {
			await callTool('browser_start_session', { url: 'http://example.com' });

			expect(sessions.start).toHaveBeenCalledTimes(1);
		});

		it('opens no session for a URL that does not parse', async () => {
			const tool = tools.find((candidate) => candidate.name === 'browser_start_session');

			const call = tool?.handler?.({ url: 'not a url' }, runContext);

			await expect(call).rejects.toThrow(
				'This browser action only works on websites. Use a website address.',
			);
			await expect(call).rejects.toBeInstanceOf(OperationalError);
			expect(sessions.start).not.toHaveBeenCalled();
		});

		it.each(['DEU', 'D', 'D1'])('refuses %s as a proxy country', (proxyCountry) => {
			const schema = tools.find((candidate) => candidate.name === 'browser_start_session')
				?.inputSchema as z.ZodType;

			const parsed = schema.safeParse({
				url: 'https://example.com',
				proxyCountry,
			});

			expect(parsed.error?.issues.map((issue) => issue.message)).toEqual([
				'proxyCountry must be a two-letter country code, for example "DE".',
			]);
		});

		it('adds no location to a page that failed to load', async () => {
			sessions.start.mockImplementation(async () => {
				openSessionWith('browser_navigate', {
					content: [{ type: 'text', text: 'Navigation failed' }],
					isError: true,
				});
				return { id: 'sess-1', regionId: 'us-east-1', regionCountry: 'US' };
			});

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				failedWith('Navigation failed'),
			);
		});

		it('attributes the session of an agent without a project to the agent alone', async () => {
			tools = await createCloudBrowserTools({ sessions, isAvailable, agentId: 'agent-1', logger });

			await callTool('browser_start_session', { url: 'https://example.com' });

			expect(sessions.start).toHaveBeenCalledWith(
				{
					userId: 'user-1',
					agentId: 'agent-1',
					threadId: 'thread-1',
					attribution: { agentId: 'agent-1' },
				},
				{ proxyCountry: undefined },
			);
		});

		it.each([
			'data:text/html,hello',
			'javascript://example.com/%0Aalert(1)',
			'ftp://example.com/file',
			'chrome://settings',
		])('opens no session for %s, which is not a website', async (url) => {
			const output = await callTool('browser_start_session', { url });

			expect(sessions.start).not.toHaveBeenCalled();
			expect(output).toEqual(
				failedWith('This browser action only works on websites. Use a website address.'),
			);
		});

		it.each([
			['a user', { persistence: runContext.persistence }],
			['a thread', { hostContext: runContext.hostContext }],
		])('opens no session for a run without %s', async (_, ctx) => {
			const output = await callTool('browser_start_session', { url: 'https://example.com' }, ctx);

			expect(sessions.start).not.toHaveBeenCalled();
			expect(output).toEqual(failedWith('The browser is not available in this run.'));
		});

		it('gives the reason to the model when the session cannot open for a reason the user can act on', async () => {
			sessions.start.mockRejectedValue(new UserError('Not enough credits'));

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				failedWith('Could not open a browser session: Not enough credits'),
			);
		});

		it('keeps the text of any other error from the model', async () => {
			sessions.start.mockRejectedValue(new Error('connect failed: wss://host?signingKey=secret'));

			expect(await callTool('browser_start_session', { url: 'https://example.com' })).toEqual(
				failedWith('Could not open a browser session.'),
			);
		});
	});
});
