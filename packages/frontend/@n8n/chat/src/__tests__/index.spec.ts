import { fireEvent, waitFor } from '@testing-library/vue';

import {
	createFetchResponse,
	createGetLatestMessagesResponse,
	createSendMessageResponse,
	createMockStreamingFetchResponse,
	getChatInputSendButton,
	getChatInputTextarea,
	getChatMessage,
	getChatMessageByText,
	getChatMessages,
	getChatMessageTyping,
	getChatWindowToggle,
	getChatWindowWrapper,
	getChatWrapper,
	getGetStartedButton,
	getMountingTarget,
} from '@n8n/chat/__tests__/utils';
import { createChat } from '@n8n/chat/index';

describe('createChat()', () => {
	let app: ReturnType<typeof createChat>;

	afterEach(() => {
		vi.clearAllMocks();

		app.unmount();
	});

	describe('mode', () => {
		it('should create fullscreen chat app with default options', () => {
			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()));

			app = createChat({
				mode: 'fullscreen',
			});

			expect(getMountingTarget()).toBeVisible();
			expect(getChatWrapper()).toBeVisible();
			expect(getChatWindowWrapper()).not.toBeInTheDocument();
		});

		it('should create window chat app with default options', () => {
			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()));

			app = createChat({
				mode: 'window',
			});

			expect(getMountingTarget()).toBeDefined();
			expect(getChatWindowWrapper()).toBeVisible();
			expect(getChatWrapper()).not.toBeVisible();
		});

		it('should open window chat app using toggle button', async () => {
			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()));

			app = createChat();

			expect(getMountingTarget()).toBeVisible();
			expect(getChatWindowWrapper()).toBeVisible();

			const trigger = getChatWindowToggle();
			await fireEvent.click(trigger as HTMLElement);

			expect(getChatWrapper()).toBeVisible();
		});
	});

	describe('loadPreviousMessages', () => {
		it('should load previous messages on mount', async () => {
			const fetchSpy = vi.spyOn(global, 'fetch');
			fetchSpy.mockImplementation(createFetchResponse(createGetLatestMessagesResponse()));

			app = createChat({
				mode: 'fullscreen',
				showWelcomeScreen: true,
			});

			const getStartedButton = getGetStartedButton();
			await fireEvent.click(getStartedButton as HTMLElement);

			expect(fetchSpy.mock.calls[0][1]).toEqual(
				expect.objectContaining({
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
					},
					body: expect.stringContaining('"action":"loadPreviousSession"') as unknown,
					mode: 'cors',
					cache: 'no-cache',
				}),
			);
		});
	});

	describe('initialMessages', () => {
		it.each(['fullscreen', 'window'] as Array<'fullscreen' | 'window'>)(
			'should show initial default messages in %s mode',
			async (mode) => {
				const fetchSpy = vi.spyOn(window, 'fetch');
				fetchSpy.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()));

				const initialMessages = ['Hello tester!', 'How are you?'];
				app = createChat({
					mode,
					initialMessages,
				});

				if (mode === 'window') {
					const trigger = getChatWindowToggle();
					await fireEvent.click(trigger as HTMLElement);
				}

				expect(getChatMessages().length).toBe(initialMessages.length);
				expect(getChatMessageByText(initialMessages[0])).toBeInTheDocument();
				expect(getChatMessageByText(initialMessages[1])).toBeInTheDocument();
			},
		);
	});

	describe('sendMessage', () => {
		it.each(['window', 'fullscreen'] as Array<'fullscreen' | 'window'>)(
			'should send a message and render a text message in %s mode',
			async (mode) => {
				const input = 'Hello User World!';
				const output = 'Hello Bot World!';

				const fetchSpy = vi.spyOn(window, 'fetch');
				fetchSpy
					.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse))
					.mockImplementationOnce(createFetchResponse(createSendMessageResponse(output)));

				app = createChat({
					mode,
				});

				if (mode === 'window') {
					const trigger = getChatWindowToggle();
					await fireEvent.click(trigger as HTMLElement);
				}

				expect(getChatMessageTyping()).not.toBeInTheDocument();
				expect(getChatMessages().length).toBe(2);

				await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

				const textarea = getChatInputTextarea();
				const sendButton = getChatInputSendButton();
				await fireEvent.update(textarea as HTMLElement, input);
				expect(sendButton).not.toBeDisabled();
				await fireEvent.click(sendButton as HTMLElement);

				expect(fetchSpy.mock.calls[1][1]).toEqual(
					expect.objectContaining({
						method: 'POST',
						headers: {
							'Content-Type': 'application/json',
						},
						body: expect.stringMatching(/"action":"sendMessage"/) as unknown,
						mode: 'cors',
						cache: 'no-cache',
					}),
				);
				expect(fetchSpy.mock.calls[1][1]?.body).toContain(`"${input}"`);

				expect(getChatMessages().length).toBe(3);
				expect(getChatMessageByText(input)).toBeInTheDocument();
				expect(getChatMessageTyping()).toBeVisible();

				await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());
				expect(getChatMessageByText(output)).toBeInTheDocument();
			},
		);

		it.each(['fullscreen', 'window'] as Array<'fullscreen' | 'window'>)(
			'should send a message and render a code markdown message in %s mode',
			async (mode) => {
				const input = 'Teach me javascript!';
				const output = '# Code\n```js\nconsole.log("Hello World!");\n```';

				const fetchSpy = vi.spyOn(window, 'fetch');
				fetchSpy
					.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse))
					.mockImplementationOnce(createFetchResponse(createSendMessageResponse(output)));

				app = createChat({
					mode,
				});

				if (mode === 'window') {
					const trigger = getChatWindowToggle();
					await fireEvent.click(trigger as HTMLElement);
				}

				await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

				const textarea = getChatInputTextarea();
				const sendButton = getChatInputSendButton();
				await fireEvent.update(textarea as HTMLElement, input);
				await fireEvent.click(sendButton as HTMLElement);

				expect(getChatMessageByText(input)).toBeInTheDocument();
				expect(getChatMessages().length).toBe(3);

				await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());

				const lastMessage = getChatMessage(-1);
				expect(lastMessage).toBeInTheDocument();

				expect(lastMessage.querySelector('h1')).toHaveTextContent('Code');
				expect(lastMessage.querySelector('code')).toHaveTextContent('console.log("Hello World!");');
			},
		);
	});

	describe('streaming', () => {
		it('should handle streaming responses when enableStreaming is true', async () => {
			const input = 'Tell me a story!';
			const chunks = [
				{
					type: 'begin',
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'Test Node',
						timestamp: Date.now(),
					},
				},
				{
					type: 'item',
					content: 'Once upon ',
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'Test Node',
						timestamp: Date.now(),
					},
				},
				{
					type: 'item',
					content: 'a time, ',
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'Test Node',
						timestamp: Date.now(),
					},
				},
				{
					type: 'item',
					content: 'there was a test.',
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'Test Node',
						timestamp: Date.now(),
					},
				},
				{
					type: 'end',
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'Test Node',
						timestamp: Date.now(),
					},
				},
			];

			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy
				.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse))
				.mockImplementationOnce(createMockStreamingFetchResponse(chunks));

			app = createChat({
				mode: 'fullscreen',
				enableStreaming: true,
			});

			await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

			const textarea = getChatInputTextarea();
			const sendButton = getChatInputSendButton();
			await fireEvent.update(textarea as HTMLElement, input);
			await fireEvent.click(sendButton as HTMLElement);

			expect(getChatMessageByText(input)).toBeInTheDocument();
			expect(getChatMessages().length).toBe(3);

			await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());

			const expectedOutput = 'Once upon a time, there was a test.';
			await waitFor(() => expect(getChatMessageByText(expectedOutput)).toBeInTheDocument());

			expect(fetchSpy.mock.calls[1][1]).toEqual(
				expect.objectContaining({
					method: 'POST',
					headers: {
						'Content-Type': 'application/json',
						Accept: 'text/plain',
					},
					body: expect.stringMatching(/"action":"sendMessage"/) as unknown,
				}),
			);
		});

		it('should fall back to regular API when enableStreaming is false', async () => {
			const input = 'Hello!';
			const output = 'Hello Bot World!';

			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy
				.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse))
				.mockImplementationOnce(createFetchResponse(createSendMessageResponse(output)));

			app = createChat({
				mode: 'fullscreen',
				enableStreaming: false,
			});

			await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

			const textarea = getChatInputTextarea();
			const sendButton = getChatInputSendButton();
			await fireEvent.update(textarea as HTMLElement, input);
			await fireEvent.click(sendButton as HTMLElement);

			expect(getChatMessageByText(input)).toBeInTheDocument();

			await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());
			expect(getChatMessageByText(output)).toBeInTheDocument();
		});

		it('should handle streaming errors gracefully', async () => {
			const input = 'This should fail!';

			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy
				.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse))
				.mockImplementationOnce(async () => {
					throw new Error('Network error');
				});

			app = createChat({
				mode: 'fullscreen',
				enableStreaming: true,
			});

			await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

			const textarea = getChatInputTextarea();
			const sendButton = getChatInputSendButton();
			await fireEvent.update(textarea as HTMLElement, input);
			await fireEvent.click(sendButton as HTMLElement);

			expect(getChatMessageByText(input)).toBeInTheDocument();

			await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());
			expect(getChatMessageByText('Error: Failed to receive response')).toBeInTheDocument();
		});
	});

	// GOV-566: Non-streaming chat must mark an execution limit refusal as an error, matching streaming chat.
	describe('policy refusal', () => {
		const limitMessage =
			'The execution limit of this project is reached (1 of 1). It resets on 1 May 2026 at 00:00 UTC.';

		it('should display an execution limit refusal as an error when streaming is enabled', async () => {
			const input = 'Hello!';
			const chunks = [
				{
					type: 'error',
					content: limitMessage,
					metadata: {
						nodeId: 'node-1',
						itemIndex: 0,
						runIndex: 0,
						nodeName: 'When chat message received',
						timestamp: Date.now(),
					},
				},
			];

			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy
				.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()))
				.mockImplementationOnce(createMockStreamingFetchResponse(chunks));

			app = createChat({
				mode: 'fullscreen',
				enableStreaming: true,
			});

			await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

			const textarea = getChatInputTextarea();
			const sendButton = getChatInputSendButton();
			await fireEvent.update(textarea as HTMLElement, input);
			await fireEvent.click(sendButton as HTMLElement);

			expect(getChatMessageByText(input)).toBeInTheDocument();

			await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());
			expect(getChatMessage(-1)).toHaveTextContent(`Error: ${limitMessage}`);
		});

		it('should display an execution limit refusal as an error when streaming is disabled', async () => {
			const input = 'Hello!';

			const fetchSpy = vi.spyOn(window, 'fetch');
			fetchSpy
				.mockImplementationOnce(createFetchResponse(createGetLatestMessagesResponse()))
				.mockImplementationOnce(
					async () =>
						new Response(
							JSON.stringify({
								code: 429,
								message: limitMessage,
								meta: { code: 'policy_refusal' },
							}),
							{
								status: 429,
								statusText: 'Too Many Requests',
								headers: {
									'Content-Type': 'application/json',
									'Retry-After': '3600',
								},
							},
						),
				);

			app = createChat({
				mode: 'fullscreen',
				enableStreaming: false,
			});

			await waitFor(() => expect(getChatInputTextarea()).toBeInTheDocument());

			const textarea = getChatInputTextarea();
			const sendButton = getChatInputSendButton();
			await fireEvent.update(textarea as HTMLElement, input);
			await fireEvent.click(sendButton as HTMLElement);

			expect(getChatMessageByText(input)).toBeInTheDocument();

			await waitFor(() => expect(getChatMessageTyping()).not.toBeInTheDocument());
			expect(getChatMessage(-1)).toHaveTextContent(`Error: ${limitMessage}`);
		});
	});
});
