import type {
	AiApplySuggestionRequestDto,
	AiChatRequestDto,
	AiBuilderChatRequestDto,
	AiGatewayUsageQueryDto,
} from '@n8n/api-types';
import type { GlobalConfig } from '@n8n/config';
import { Person, type AuthenticatedRequest } from '@n8n/db';
import { APIResponseError, NetworkError, type AiAssistantSDK } from '@n8n_io/ai-assistant-sdk';
import { mock } from 'vitest-mock-extended';

import {
	BadRequestError,
	ForbiddenError,
	InternalServerError,
	NotFoundError,
	ServiceUnavailableError,
} from '@n8n/errors';
import type { AiGatewayService } from '@/services/ai-gateway.service';
import type { AiModelPricesService } from '@/services/ai-model-prices.service';
import type { AiUsageService } from '@/services/ai-usage.service';
import type { WorkflowBuilderService } from '@/services/ai-workflow-builder.service';
import type { AiService } from '@/services/ai.service';
import type { FreeAiCreditsService } from '@/services/free-ai-credits.service';

import { AiController, type FlushableResponse } from '../ai.controller';

describe('AiController', () => {
	const aiService = mock<AiService>();
	const workflowBuilderService = mock<WorkflowBuilderService>();
	const freeAiCreditsService = mock<FreeAiCreditsService>();
	const aiUsageService = mock<AiUsageService>();
	const aiGatewayService = mock<AiGatewayService>();
	const aiModelPricesService = mock<AiModelPricesService>();
	const globalConfig = mock<GlobalConfig>({ ai: { allowSendingParameterValues: true } });
	const controller = new AiController(
		aiService,
		workflowBuilderService,
		freeAiCreditsService,
		aiUsageService,
		aiGatewayService,
		aiModelPricesService,
		globalConfig,
	);

	const request = mock<AuthenticatedRequest>({
		user: Object.assign(new Person(), { id: 'user123' }),
	});
	const response = mock<FlushableResponse>();

	beforeEach(() => {
		vi.clearAllMocks();
		aiGatewayService.assertEnabled.mockImplementation(() => {});
		globalConfig.ai.allowSendingParameterValues = true;
		globalConfig.ai.allowModelTraining = undefined;

		response.header.mockReturnThis();
		response.status.mockReturnThis();
	});

	describe('chat', () => {
		const payload = mock<AiChatRequestDto>();

		it('should handle chat request successfully', async () => {
			aiService.chat.mockResolvedValue(
				mock<Response>({
					body: mock({
						pipeTo: vi.fn().mockImplementation(async (writableStream) => {
							// Simulate stream writing
							const writer = writableStream.getWriter();
							await writer.write(JSON.stringify({ message: 'test response' }));
							await writer.close();
						}),
					}),
				}),
			);

			await controller.chat(request, response, payload);

			expect(aiService.chat).toHaveBeenCalledWith(payload, request.user.toIUser());
			expect(response.header).toHaveBeenCalledWith('Content-type', 'application/json-lines');
			expect(response.flush).toHaveBeenCalled();
			expect(response.end).toHaveBeenCalled();
		});

		it('should throw InternalServerError if chat fails', async () => {
			const mockError = new Error('Chat failed');

			aiService.chat.mockRejectedValue(mockError);

			await expect(controller.chat(request, response, payload)).rejects.toThrow(
				InternalServerError,
			);
		});

		it('should map missing AI assistant sessions to NotFoundError', async () => {
			aiService.chat.mockRejectedValue(new APIResponseError('Session not found', 404));

			await expect(controller.chat(request, response, payload)).rejects.toThrow(NotFoundError);
		});

		it('should map an unreachable AI assistant service to ServiceUnavailableError', async () => {
			aiService.chat.mockRejectedValue(new NetworkError(new TypeError('fetch failed')));

			await expect(controller.chat(request, response, payload)).rejects.toThrow(
				ServiceUnavailableError,
			);
		});

		it('should register a close handler on the response for abort', async () => {
			aiService.chat.mockResolvedValue(
				mock<Response>({
					body: mock({
						pipeTo: vi.fn().mockResolvedValue(undefined),
					}),
				}),
			);

			await controller.chat(request, response, payload);

			expect(response.on).toHaveBeenCalledWith('close', expect.any(Function));
		});

		it('should remove close handler after streaming completes', async () => {
			aiService.chat.mockResolvedValue(
				mock<Response>({
					body: mock({
						pipeTo: vi.fn().mockResolvedValue(undefined),
					}),
				}),
			);

			await controller.chat(request, response, payload);

			expect(response.off).toHaveBeenCalledWith('close', expect.any(Function));
		});

		it('should silently return when pipeTo throws an AbortError', async () => {
			const abortError = new DOMException('The operation was aborted', 'AbortError');

			aiService.chat.mockResolvedValue(
				mock<Response>({
					body: mock({
						pipeTo: vi.fn().mockRejectedValue(abortError),
					}),
				}),
			);

			// Should not throw
			await controller.chat(request, response, payload);

			expect(response.end).not.toHaveBeenCalled();
		});

		it('should pass abort signal to pipeTo', async () => {
			const pipeToMock = vi.fn().mockResolvedValue(undefined);

			aiService.chat.mockResolvedValue(
				mock<Response>({
					body: mock({
						pipeTo: pipeToMock,
					}),
				}),
			);

			await controller.chat(request, response, payload);

			expect(pipeToMock).toHaveBeenCalledWith(expect.any(WritableStream), {
				signal: expect.any(AbortSignal),
			});
		});
	});

	describe('applySuggestion', () => {
		const payload = mock<AiApplySuggestionRequestDto>();

		it('should apply suggestion successfully', async () => {
			const clientResponse = mock<AiAssistantSDK.ApplySuggestionResponse>();
			aiService.applySuggestion.mockResolvedValue(clientResponse);

			const result = await controller.applySuggestion(request, response, payload);

			expect(aiService.applySuggestion).toHaveBeenCalledWith(payload, request.user.toIUser());
			expect(result).toEqual(clientResponse);
		});

		it('should throw InternalServerError if applying suggestion fails', async () => {
			const mockError = new Error('Apply suggestion failed');
			aiService.applySuggestion.mockRejectedValue(mockError);

			await expect(controller.applySuggestion(request, response, payload)).rejects.toThrow(
				InternalServerError,
			);
		});
	});

	describe('build', () => {
		const payload: AiBuilderChatRequestDto = {
			payload: {
				id: '12345',
				text: 'Create a workflow',
				type: 'message',
				role: 'user',
				workflowContext: {
					currentWorkflow: { id: 'workflow123' },
				},
			},
		};

		it('should handle build request successfully', async () => {
			const mockChunks = [
				{ messages: [{ role: 'assistant', type: 'message', text: 'Building...' } as const] },
				{ messages: [{ role: 'assistant', type: 'workflow-updated', codeSnippet: '{}' } as const] },
			];

			// Create an async generator that yields chunks
			async function* mockChatGenerator() {
				for (const chunk of mockChunks) {
					yield chunk;
				}
			}

			workflowBuilderService.chat.mockReturnValue(mockChatGenerator());

			await controller.build(request, response, payload);

			expect(workflowBuilderService.chat).toHaveBeenCalledWith(
				{
					id: '12345',
					featureFlags: undefined,
					message: 'Create a workflow',
					workflowContext: {
						currentWorkflow: { id: 'workflow123' },
						executionData: undefined,
						executionSchema: undefined,
					},
				},
				request.user.toIUser(),
				expect.any(AbortSignal),
			);
			expect(response.header).toHaveBeenCalledWith('Content-type', 'application/json-lines');
			expect(response.flush).toHaveBeenCalled();
			expect(response.write).toHaveBeenCalledTimes(2);
			expect(response.write).toHaveBeenNthCalledWith(
				1,
				JSON.stringify(mockChunks[0]) + '⧉⇋⇋➽⌑⧉§§\n',
			);
			expect(response.write).toHaveBeenNthCalledWith(
				2,
				JSON.stringify(mockChunks[1]) + '⧉⇋⇋➽⌑⧉§§\n',
			);
			expect(response.end).toHaveBeenCalled();
		});

		it('should handle errors during streaming and send error chunk', async () => {
			const mockError = new Error('Tool execution failed');

			// Create an async generator that throws an error
			async function* mockChatGeneratorWithError() {
				yield { messages: [{ role: 'assistant', type: 'message', text: 'Starting...' } as const] };
				throw mockError;
			}

			workflowBuilderService.chat.mockReturnValue(mockChatGeneratorWithError());

			await controller.build(request, response, payload);

			expect(workflowBuilderService.chat).toHaveBeenCalled();
			expect(response.header).toHaveBeenCalledWith('Content-type', 'application/json-lines');
			expect(response.write).toHaveBeenCalledTimes(2);
			// First chunk
			expect(response.write).toHaveBeenNthCalledWith(
				1,
				JSON.stringify({
					messages: [{ role: 'assistant', type: 'message', text: 'Starting...' }],
				}) + '⧉⇋⇋➽⌑⧉§§\n',
			);
			// Error chunk
			expect(response.write).toHaveBeenNthCalledWith(
				2,
				JSON.stringify({
					messages: [
						{
							role: 'assistant',
							type: 'error',
							content: 'Tool execution failed',
						},
					],
				}) + '⧉⇋⇋➽⌑⧉§§\n',
			);
			expect(response.end).toHaveBeenCalled();
		});

		it('should handle errors before streaming starts', async () => {
			const mockError = new Error('Failed to initialize');

			workflowBuilderService.chat.mockImplementation(() => {
				throw mockError;
			});

			response.headersSent = false;

			await controller.build(request, response, payload);

			expect(response.status).toHaveBeenCalledWith(500);
			expect(response.json).toHaveBeenCalledWith({
				code: 500,
				message: 'Failed to initialize',
			});
			expect(response.write).not.toHaveBeenCalled();
			expect(response.end).not.toHaveBeenCalled();
		});

		it('should not try to send error response if headers already sent', async () => {
			const mockError = new Error('Failed after headers');

			workflowBuilderService.chat.mockImplementation(() => {
				throw mockError;
			});

			response.headersSent = true;

			await controller.build(request, response, payload);

			expect(response.status).not.toHaveBeenCalled();
			expect(response.json).not.toHaveBeenCalled();
			expect(response.end).toHaveBeenCalled();
		});

		describe('Abort handling', () => {
			it('should create AbortController and handle connection close', async () => {
				let abortHandler: (() => void) | undefined;
				let abortSignalPassed: AbortSignal | undefined;

				// Mock response.on to capture the close handler
				response.on.mockImplementation((event: string | symbol, handler: () => void) => {
					if (event === 'close') {
						abortHandler = handler;
					}
					return response;
				});

				// Create a generator that yields once then checks for abort
				async function* testGenerator() {
					yield {
						messages: [{ role: 'assistant', type: 'message', text: 'Processing...' } as const],
					};
					// Check if aborted and throw if so
					if (abortSignalPassed?.aborted) {
						throw new Error('Aborted');
					}
				}

				workflowBuilderService.chat.mockImplementation((_payload, _user, signal) => {
					abortSignalPassed = signal;
					return testGenerator();
				});

				// Start the request (but don't await it)
				const buildPromise = controller.build(request, response, payload);

				// Wait a bit to ensure the generator is created and starts processing
				await new Promise((resolve) => setTimeout(resolve, 50));

				// Verify abort signal was passed to the service
				expect(abortSignalPassed).toBeDefined();
				expect(abortSignalPassed).toBeInstanceOf(AbortSignal);
				expect(abortSignalPassed?.aborted).toBe(false);

				// Verify close handler was registered
				expect(response.on).toHaveBeenCalledWith('close', expect.any(Function));
				expect(abortHandler).toBeDefined();

				// Simulate connection close
				abortHandler!();

				// Verify the signal was aborted
				expect(abortSignalPassed?.aborted).toBe(true);

				// Wait for the promise to settle
				await buildPromise.catch(() => {
					// Expected to throw due to abort
				});

				// Verify response was ended
				expect(response.end).toHaveBeenCalled();
			});

			it('should pass abort signal to workflow builder service', async () => {
				let capturedSignal: AbortSignal | undefined;

				async function* mockGenerator() {
					yield { messages: [{ role: 'assistant', type: 'message', text: 'Test' } as const] };
				}

				workflowBuilderService.chat.mockImplementation((_payload, _user, signal) => {
					capturedSignal = signal;
					return mockGenerator();
				});

				await controller.build(request, response, payload);

				expect(capturedSignal).toBeDefined();
				expect(capturedSignal).toBeInstanceOf(AbortSignal);
				expect(workflowBuilderService.chat).toHaveBeenCalledWith(
					expect.any(Object),
					request.user.toIUser(),
					capturedSignal,
				);
			});

			it('should handle stream interruption when connection closes', async () => {
				let abortHandler: (() => void) | undefined;
				let abortSignalPassed: AbortSignal | undefined;

				response.on.mockImplementation((event: string | symbol, handler: () => void) => {
					if (event === 'close') {
						abortHandler = handler;
					}
					return response;
				});

				// Create a generator that yields multiple chunks
				async function* mockChatGenerator() {
					yield { messages: [{ role: 'assistant', type: 'message', text: 'Chunk 1' } as const] };

					// Check if aborted before yielding next chunk
					if (abortSignalPassed?.aborted) {
						throw new Error('Aborted');
					}

					// This second chunk should not be reached if aborted
					yield { messages: [{ role: 'assistant', type: 'message', text: 'Chunk 2' } as const] };
				}

				workflowBuilderService.chat.mockImplementation((_payload, _user, signal) => {
					abortSignalPassed = signal;
					return mockChatGenerator();
				});

				// Start the build process
				const buildPromise = controller.build(request, response, payload);

				// Wait for first chunk to be written
				await new Promise((resolve) => setTimeout(resolve, 20));

				// Should have written at least one chunk
				expect(response.write).toHaveBeenCalled();
				const writeCallsBeforeAbort = response.write.mock.calls.length;

				// Simulate connection close
				abortHandler!();

				// Wait for the build to complete
				await buildPromise.catch(() => {
					// Expected to catch abort error
				});

				// Should not have written additional chunks after abort
				expect(response.write).toHaveBeenCalledTimes(writeCallsBeforeAbort);
				expect(response.end).toHaveBeenCalled();
			});

			it('should cleanup abort listener on successful completion', async () => {
				const onSpy = response.on;
				const offSpy = response.off;

				async function* mockGenerator() {
					yield { messages: [{ role: 'assistant', type: 'message', text: 'Complete' } as const] };
				}

				workflowBuilderService.chat.mockReturnValue(mockGenerator());

				await controller.build(request, response, payload);

				// Verify close handler was registered and then removed
				expect(onSpy).toHaveBeenCalledWith('close', expect.any(Function));
				expect(offSpy).toHaveBeenCalledWith('close', expect.any(Function));
			});
		});
	});

	describe('aiCredits', () => {
		it('keeps the 403 when a service account claims the free credits', async () => {
			const forbidden = new ForbiddenError('Only a person can do this action');
			freeAiCreditsService.claim.mockRejectedValue(forbidden);

			await expect(controller.aiCredits(request, response, {})).rejects.toBe(forbidden);
		});

		it('turns an unexpected failure into a 500', async () => {
			freeAiCreditsService.claim.mockRejectedValue(new Error('Something went wrong'));

			await expect(controller.aiCredits(request, response, {})).rejects.toThrow(
				InternalServerError,
			);
		});
	});

	describe('getBuilderCredits', () => {
		it('should return builder instance credits successfully', async () => {
			const expectedCredits: AiAssistantSDK.BuilderInstanceCreditsResponse = {
				creditsQuota: 100,
				creditsClaimed: 25,
			};

			workflowBuilderService.getBuilderInstanceCredits.mockResolvedValue(expectedCredits);

			const result = await controller.getBuilderCredits(request, response);

			expect(workflowBuilderService.getBuilderInstanceCredits).toHaveBeenCalledWith(
				request.user.toIUser(),
			);
			expect(result).toEqual(expectedCredits);
		});

		it('should throw InternalServerError if getting credits fails', async () => {
			const mockError = new Error('Failed to get credits');
			workflowBuilderService.getBuilderInstanceCredits.mockRejectedValue(mockError);

			await expect(controller.getBuilderCredits(request, response)).rejects.toThrow(
				InternalServerError,
			);
			expect(workflowBuilderService.getBuilderInstanceCredits).toHaveBeenCalledWith(
				request.user.toIUser(),
			);
		});

		it('should map an unreachable AI assistant service to ServiceUnavailableError', async () => {
			workflowBuilderService.getBuilderInstanceCredits.mockRejectedValue(
				new NetworkError(new TypeError('fetch failed')),
			);

			await expect(controller.getBuilderCredits(request, response)).rejects.toThrow(
				ServiceUnavailableError,
			);
		});
	});

	describe('clearSession', () => {
		it('should call workflowBuilderService.clearSession with correct parameters', async () => {
			const payload = {
				workflowId: 'workflow123',
			};

			workflowBuilderService.clearSession.mockResolvedValue(undefined);

			const result = await controller.clearSession(request, response, payload);

			expect(workflowBuilderService.clearSession).toHaveBeenCalledWith(
				payload.workflowId,
				request.user.toIUser(),
			);
			expect(result).toEqual({ success: true });
		});

		it('should throw InternalServerError when service throws an error', async () => {
			const payload = {
				workflowId: 'workflow123',
			};

			const mockError = new Error('Database error');
			workflowBuilderService.clearSession.mockRejectedValue(mockError);

			await expect(controller.clearSession(request, response, payload)).rejects.toThrow(
				InternalServerError,
			);
		});
	});

	describe('getSessions', () => {
		it('should call workflowBuilderService.getSessions with correct parameters', async () => {
			const mockSessions = { sessions: [] };
			const payload = { workflowId: 'workflow123' };

			workflowBuilderService.getSessions.mockResolvedValue(mockSessions);

			const result = await controller.getSessions(request, response, payload);

			expect(workflowBuilderService.getSessions).toHaveBeenCalledWith(
				payload.workflowId,
				request.user.toIUser(),
				undefined,
			);
			expect(result).toEqual(mockSessions);
		});

		it('should forward the codeBuilder flag to the service', async () => {
			const mockSessions = { sessions: [] };
			const payload = { workflowId: 'workflow123', codeBuilder: true as const };

			workflowBuilderService.getSessions.mockResolvedValue(mockSessions);

			const result = await controller.getSessions(request, response, payload);

			expect(workflowBuilderService.getSessions).toHaveBeenCalledWith(
				payload.workflowId,
				request.user.toIUser(),
				true,
			);
			expect(result).toEqual(mockSessions);
		});

		it('should throw InternalServerError when service throws an error', async () => {
			const payload = { workflowId: 'workflow123' };
			const mockError = new Error('Database error');

			workflowBuilderService.getSessions.mockRejectedValue(mockError);

			await expect(controller.getSessions(request, response, payload)).rejects.toThrow(
				InternalServerError,
			);
		});
	});

	describe('truncateMessages', () => {
		it('should call workflowBuilderService.truncateMessagesAfter with correct parameters', async () => {
			const payload = {
				workflowId: 'workflow123',
				messageId: 'message456',
				codeBuilder: true,
			};

			workflowBuilderService.truncateMessagesAfter.mockResolvedValue(true);

			const result = await controller.truncateMessages(request, response, payload);

			expect(workflowBuilderService.truncateMessagesAfter).toHaveBeenCalledWith(
				payload.workflowId,
				request.user.toIUser(),
				payload.messageId,
				undefined,
			);
			expect(result).toEqual({ success: true });
		});

		it('should return success: true when truncation succeeds', async () => {
			const payload = {
				workflowId: 'workflow123',
				messageId: 'message456',
			};

			workflowBuilderService.truncateMessagesAfter.mockResolvedValue(true);

			const result = await controller.truncateMessages(request, response, payload);

			expect(result).toEqual({ success: true });
		});

		it('should return success: false when truncation fails', async () => {
			const payload = {
				workflowId: 'workflow123',
				messageId: 'message456',
			};

			workflowBuilderService.truncateMessagesAfter.mockResolvedValue(false);

			const result = await controller.truncateMessages(request, response, payload);

			expect(result).toEqual({ success: false });
		});

		it('should throw InternalServerError when service throws an error', async () => {
			const payload = {
				workflowId: 'workflow123',
				messageId: 'message456',
			};

			const mockError = new Error('Database error');
			workflowBuilderService.truncateMessagesAfter.mockRejectedValue(mockError);

			await expect(controller.truncateMessages(request, response, payload)).rejects.toThrow(
				InternalServerError,
			);
			expect(workflowBuilderService.truncateMessagesAfter).toHaveBeenCalledWith(
				payload.workflowId,
				request.user.toIUser(),
				payload.messageId,
				undefined,
			);
		});
	});

	describe('getGatewayModelPrices', () => {
		it('returns the prices of the requested models', async () => {
			const prices = { 'openai/gpt-4.1': { input: 2, output: 8 }, 'acme/unknown': null };
			aiModelPricesService.getPrices.mockResolvedValue(prices);

			const result = await controller.getGatewayModelPrices(request, response, {
				models: ['openai/gpt-4.1', 'acme/unknown'],
			});

			expect(aiModelPricesService.getPrices).toHaveBeenCalledWith([
				'openai/gpt-4.1',
				'acme/unknown',
			]);
			expect(result).toEqual(prices);
		});

		it('rejects when Gateway credits are off', async () => {
			aiGatewayService.assertEnabled.mockImplementation(() => {
				throw new Error('Gateway credits are not enabled on this instance');
			});

			await expect(
				controller.getGatewayModelPrices(request, response, { models: ['openai/gpt-4.1'] }),
			).rejects.toThrow('Gateway credits are not enabled');
			expect(aiModelPricesService.getPrices).not.toHaveBeenCalled();
		});
	});

	describe('getGatewayWallet', () => {
		it('should reject gateway requests when n8n Connect is disabled', async () => {
			aiGatewayService.assertEnabled.mockImplementation(() => {
				throw new BadRequestError('Gateway credits are not enabled on this instance');
			});
			const query = mock<AiGatewayUsageQueryDto>({ offset: 0, limit: 10 });

			await expect(controller.getGatewayConfig()).rejects.toThrow(BadRequestError);
			await expect(controller.getGatewayWallet(request)).rejects.toThrow(BadRequestError);
			await expect(controller.getGatewayUsage(request, response, query)).rejects.toThrow(
				BadRequestError,
			);

			expect(aiGatewayService.getGatewayConfig).not.toHaveBeenCalled();
			expect(aiGatewayService.getWallet).not.toHaveBeenCalled();
			expect(aiGatewayService.getUsage).not.toHaveBeenCalled();
		});

		it('should return wallet from aiGatewayService', async () => {
			const walletData = { budget: 10, balance: 7, hasEverToppedUp: false };
			aiGatewayService.getWallet.mockResolvedValue(walletData);

			const result = await controller.getGatewayWallet(request);

			expect(aiGatewayService.getWallet).toHaveBeenCalledWith(request.user.id);
			expect(result).toEqual(walletData);
		});

		it('should throw InternalServerError when aiGatewayService throws', async () => {
			aiGatewayService.getWallet.mockRejectedValue(new Error('Gateway unreachable'));

			await expect(controller.getGatewayWallet(request)).rejects.toThrow(InternalServerError);
		});
	});

	describe('updateUsageSettings', () => {
		it('should reject turning sharing off and store nothing', async () => {
			await expect(
				controller.updateUsageSettings(request, response, {
					allowSendingParameterValues: false,
				}),
			).rejects.toThrow(BadRequestError);

			expect(aiUsageService.updateAiUsageSettings).not.toHaveBeenCalled();
		});

		it('should reject turning sharing on while the env var turns it off', async () => {
			globalConfig.ai.allowSendingParameterValues = false;

			const promise = controller.updateUsageSettings(request, response, {
				allowSendingParameterValues: true,
			});

			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow(/N8N_AI_ALLOW_SENDING_PARAMETER_VALUES/);

			expect(aiUsageService.updateAiUsageSettings).not.toHaveBeenCalled();
		});

		it('should store the setting when turning sharing on', async () => {
			await controller.updateUsageSettings(request, response, {
				allowSendingParameterValues: true,
			});

			expect(aiUsageService.updateAiUsageSettings).toHaveBeenCalledWith(true);
		});
	});

	describe('updateModelTrainingSettings', () => {
		it.each([true, false])('should store allowModelTraining=%s', async (allowModelTraining) => {
			await controller.updateModelTrainingSettings(request, response, { allowModelTraining });

			expect(aiUsageService.updateModelTrainingSetting).toHaveBeenCalledWith(allowModelTraining);
		});

		it('should reject a different value while the env var sets it and store nothing', async () => {
			globalConfig.ai.allowModelTraining = false;

			const promise = controller.updateModelTrainingSettings(request, response, {
				allowModelTraining: true,
			});

			await expect(promise).rejects.toThrow(BadRequestError);
			await expect(promise).rejects.toThrow(/N8N_AI_ALLOW_MODEL_TRAINING/);
			expect(aiUsageService.updateModelTrainingSetting).not.toHaveBeenCalled();
		});

		it('should accept the value the env var sets and store nothing', async () => {
			globalConfig.ai.allowModelTraining = false;

			await controller.updateModelTrainingSettings(request, response, {
				allowModelTraining: false,
			});

			expect(aiUsageService.updateModelTrainingSetting).not.toHaveBeenCalled();
		});
	});
});
