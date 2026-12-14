import type { ModelMessage } from 'ai';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { InMemoryFilesystem } from '../../__tests__/workspace/test-utils';
import type { AgentRuntimeConfig } from '../../types/runtime/agent-runtime';
import type { BuiltTool, ToolCallInterceptor } from '../../types/sdk/tool';
import { MemoryOrchestrator } from '../memory/memory-orchestrator';
import { InMemoryMemory } from '../memory/memory-store';
import { AgentMessageList } from '../model/message-list';
import { fromAiMessages } from '../model/messages';
import { estimateObservationTokens } from '../model/model-token-counter';
import { BackgroundTaskTracker } from '../state/background-task-tracker';
import { AgentEventBus } from '../state/event-bus';
import { RuntimeTelemetry } from '../telemetry/runtime-telemetry';
import { ToolCallRunner } from '../tools/tool-call-runner';
import { MAX_MODEL_TOOL_RESULT_TOKENS } from '../tools/tool-result-guard';

describe('ToolCallRunner large results', () => {
	it.each(['writable', 'missing', 'read-only', 'failed'] as const)(
		'guards an uninterrupted custom tool result with %s storage',
		async (storageMode) => {
			const filesystem = Object.assign(new InMemoryFilesystem(), {
				readOnly: storageMode === 'read-only',
			});
			const writeFile = vi.spyOn(filesystem, 'writeFile');
			if (storageMode === 'failed') writeFile.mockRejectedValue(new Error('Storage unavailable'));
			const output = 'x'.repeat(400_000);
			const tool: BuiltTool = {
				name: 'large_result',
				description: 'Return a large result',
				handler: vi.fn().mockResolvedValue(output),
			};
			const list = new AgentMessageList();
			list.addResponse(
				fromAiMessages([
					{
						role: 'assistant',
						content: [{ type: 'tool-call', toolCallId: 'tc-1', toolName: tool.name, input: {} }],
					},
				]),
			);
			const tokenCounter = (text: string) => Math.ceil(text.length / 5);
			const runner = new ToolCallRunner({
				eventBus: new AgentEventBus(),
				telemetry: new RuntimeTelemetry({
					name: 'test-agent',
					model: 'openai/gpt-5',
					instructions: '',
				}),
				concurrency: 1,
				onCancelled: vi.fn(),
				tokenCounter,
				workspaceFilesystem: storageMode === 'missing' ? undefined : filesystem,
			});

			const result = await runner.processToolCall({
				toolName: tool.name,
				toolCallId: 'tc-1',
				input: {},
				toolMap: new Map([[tool.name, tool]]),
				list,
				runId: 'run-1',
			});

			if (result.outcome !== 'success') throw new Error('Expected a successful tool call');
			expect(result.toolEntry.output).toBe(output);
			expect(result.modelOutput).toMatchObject({
				originalCharCount: JSON.stringify(output).length,
				...(storageMode === 'writable'
					? { _offloaded: true }
					: {
							_truncated: true,
							head: expect.stringMatching(/^"x+$/),
							tail: expect.stringMatching(/^x+"$/),
						}),
			});
			expect(list.responseDelta()).toMatchObject([
				{ content: [{ type: 'tool-call', state: 'resolved', output: result.modelOutput }] },
			]);
			expect(tokenCounter(JSON.stringify(result.modelOutput))).toBeLessThanOrEqual(
				MAX_MODEL_TOOL_RESULT_TOKENS,
			);
			if (storageMode !== 'writable') {
				const envelope = result.modelOutput as { head: string; tail: string };
				expect(envelope.head.length + envelope.tail.length).toBeGreaterThan(200_000);
			}
			expect(runner.hasOffloadedToolResults).toBe(storageMode === 'writable');
			expect(writeFile).toHaveBeenCalledTimes(
				storageMode === 'writable' || storageMode === 'failed' ? 1 : 0,
			);
			if (storageMode === 'writable') {
				expect(writeFile).toHaveBeenCalledExactlyOnceWith(
					expect.any(String),
					JSON.stringify(output),
					expect.objectContaining({ recursive: true, overwrite: true }),
				);
			}
		},
	);

	it.each([false, true])(
		'preserves a large result within the token limit with storage available: %s',
		async (storageAvailable) => {
			const filesystem = new InMemoryFilesystem();
			const writeFile = vi.spyOn(filesystem, 'writeFile');
			const output = ' '.repeat(5_200_000);
			const tool: BuiltTool = {
				name: 'large_result',
				description: 'Return a large result',
				handler: vi.fn().mockResolvedValue(output),
			};
			const list = new AgentMessageList();
			list.addResponse(
				fromAiMessages([
					{
						role: 'assistant',
						content: [{ type: 'tool-call', toolCallId: 'tc-1', toolName: tool.name, input: {} }],
					},
				]),
			);
			const runner = new ToolCallRunner({
				eventBus: new AgentEventBus(),
				telemetry: new RuntimeTelemetry({
					name: 'test-agent',
					model: 'openai/gpt-5',
					instructions: '',
				}),
				concurrency: 1,
				onCancelled: vi.fn(),
				tokenCounter: estimateObservationTokens,
				workspaceFilesystem: storageAvailable ? filesystem : undefined,
			});

			const result = await runner.processToolCall({
				toolName: tool.name,
				toolCallId: 'tc-1',
				input: {},
				toolMap: new Map([[tool.name, tool]]),
				list,
				runId: 'run-1',
			});

			if (result.outcome !== 'success') throw new Error('Expected a successful tool call');
			expect(runner.hasOffloadedToolResults).toBe(false);
			expect(typeof result.modelOutput).toBe('string');
			expect(result.modelOutput).toBe(output);
			expect(result.toolEntry.output).toBe(output);
			expect(list.responseDelta()).toMatchObject([
				{ content: [{ type: 'tool-call', state: 'resolved', output }] },
			]);
			expect(writeFile).not.toHaveBeenCalled();
		},
		35_000,
	);
});

describe('ToolCallRunner error budgeting', () => {
	it.each(['local handler', 'SDK error-text'] as const)(
		'guards an oversized error from %s before memory-budget counting',
		async (source) => {
			// AGENT-1442: SDK-rejected local calls need the ordinary error-size guard.
			const error = 'Synthetic parser error: ' + ' \t'.repeat(32_000);
			const toolName = 'synthetic_tool';
			const toolCallId = 'synthetic_call';
			const sdkMessages: ModelMessage[] = [
				{
					role: 'assistant',
					content: [{ type: 'tool-call', toolCallId, toolName, input: {} }],
				},
			];
			if (source === 'SDK error-text') {
				sdkMessages.push({
					role: 'tool',
					content: [
						{
							type: 'tool-result',
							toolCallId,
							toolName,
							output: { type: 'error-text', value: error },
						},
					],
				});
			}
			const list = new AgentMessageList();
			list.addResponse(fromAiMessages(sdkMessages));
			const handler = vi
				.fn<NonNullable<BuiltTool['handler']>>()
				.mockRejectedValue(new Error(error));
			const tool: BuiltTool = { name: toolName, description: 'Synthetic tool', handler };
			const observe = vi.fn(async () => await Promise.resolve('No observation expected'));
			const config: AgentRuntimeConfig = {
				name: 'test-agent',
				model: 'openai/gpt-5',
				instructions: '',
				memory: new InMemoryMemory(),
				observationalMemory: {
					observerThresholdTokens: 100_000,
					observationLogTailLimit: 20,
					observe,
				},
			};
			const eventBus = new AgentEventBus();
			const telemetry = new RuntimeTelemetry(config);
			// A character-based estimate forces the size guard without a real tokenizer.
			const guardCounter = vi.fn((text: string) => text.length);
			const runner = new ToolCallRunner({
				eventBus,
				telemetry,
				concurrency: 1,
				onCancelled: vi.fn(),
				tokenCounter: guardCounter,
			});

			await runner.processToolCall({
				toolName,
				toolCallId,
				input: {},
				toolMap: new Map([[toolName, tool]]),
				list,
				runId: 'synthetic_run',
			});

			const budgetCounter = vi.fn<(text: string) => number>().mockReturnValue(1);
			const tracker = new BackgroundTaskTracker();
			const memory = new MemoryOrchestrator(config, tracker, eventBus, telemetry, budgetCounter);
			const options = {
				persistence: { threadId: 'synthetic_thread', resourceId: 'synthetic_user' },
			};
			await memory.maybeObserveMidRun(list, options);
			await memory.maybeObserveMidRun(list, options);

			expect(handler).toHaveBeenCalledTimes(source === 'local handler' ? 1 : 0);
			expect(observe).not.toHaveBeenCalled();
			expect(tracker.pendingCount).toBe(0);
			// The second budget estimate must use the per-message cache.
			expect(budgetCounter).toHaveBeenCalledTimes(1);
			const budgetText = budgetCounter.mock.calls[0][0];
			expect.soft(guardCounter.mock.calls.length).toBeGreaterThan(0);
			expect.soft(budgetText.includes(error)).toBe(false);
			expect(budgetText.includes('\t')).toBe(false);
		},
	);
});

describe('ToolCallRunner guardrail after-stage stop', () => {
	function makeRunner(toolCallInterceptor?: ToolCallInterceptor) {
		const config: AgentRuntimeConfig = {
			name: 'test-agent',
			model: 'openai/gpt-5',
			instructions: '',
			memory: new InMemoryMemory(),
		};
		return {
			config,
			runner: new ToolCallRunner({
				eventBus: new AgentEventBus(),
				telemetry: new RuntimeTelemetry(config),
				concurrency: 1,
				onCancelled: vi.fn(),
				tokenCounter: vi.fn((text: string) => text.length),
				...(toolCallInterceptor ? { toolCallInterceptor } : {}),
			}),
		};
	}

	function makeCall(tool: BuiltTool) {
		const toolName = tool.name;
		const sdkMessages: ModelMessage[] = [
			{
				role: 'assistant',
				content: [{ type: 'tool-call', toolCallId: 'call-1', toolName, input: {} }],
			},
		];
		const list = new AgentMessageList();
		list.addResponse(fromAiMessages(sdkMessages));
		return {
			toolName,
			list,
			params: {
				toolName,
				toolCallId: 'call-1',
				input: {},
				toolMap: new Map([[toolName, tool]]),
				list,
				runId: 'run-1',
			},
		};
	}

	it('turns an afterTool stop into a tool-error outcome', async () => {
		const handler = vi
			.fn<NonNullable<BuiltTool['handler']>>()
			.mockResolvedValue('a result with a http://evil.example link');
		const tool: BuiltTool = { name: 'fetch_page', description: 'Synthetic tool', handler };
		const { runner } = makeRunner();
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall({
			...params,
			guardrails: {
				hooks: [
					{
						afterTool: async () => ({ action: 'stop' as const, code: 'guardrail.urls.g1' }),
					},
				],
			},
		});

		expect(outcome).toMatchObject({
			outcome: 'error',
			error: expect.stringContaining('Tool result blocked by guardrail: guardrail.urls.g1'),
		});
		// The tool ran; only its result is refused.
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('keeps a guardrail refusal plain for an untrusted tool', async () => {
		const handler = vi.fn<NonNullable<BuiltTool['handler']>>().mockResolvedValue('tool output');
		const tool: BuiltTool = {
			name: 'fetch_page',
			description: 'Synthetic tool',
			handler,
			outputTrust: 'untrusted',
		};
		const { runner } = makeRunner();
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall({
			...params,
			guardrails: {
				hooks: [
					{
						afterTool: async () => ({ action: 'stop' as const, code: 'guardrail.urls.g1' }),
					},
				],
			},
		});

		const error = outcome.outcome === 'error' ? outcome.error : '';
		expect(error).toContain('Tool result blocked by guardrail: guardrail.urls.g1');
		// Runtime-authored guardrail text is not tool output: it must not carry
		// the untrusted-data wrapper.
		expect(error).not.toContain('<untrusted_data');
	});

	it('still wraps a handler failure for an untrusted tool', async () => {
		const handler = vi
			.fn<NonNullable<BuiltTool['handler']>>()
			.mockRejectedValue(new Error('boom from the tool'));
		const tool: BuiltTool = {
			name: 'fetch_page',
			description: 'Synthetic tool',
			handler,
			outputTrust: 'untrusted',
		};
		const { runner } = makeRunner();
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall(params);

		const error = outcome.outcome === 'error' ? outcome.error : '';
		// Tool-authored errors stay protected by the untrusted wrapper.
		expect(error).toContain('<untrusted_data');
	});

	it('keeps the success outcome when the after-stage hook only observes', async () => {
		const handler = vi.fn<NonNullable<BuiltTool['handler']>>().mockResolvedValue('clean result');
		const tool: BuiltTool = { name: 'fetch_page', description: 'Synthetic tool', handler };
		const { runner } = makeRunner();
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall({
			...params,
			guardrails: {
				hooks: [{ afterTool: async () => await Promise.resolve(undefined) }],
			},
		});

		expect(outcome).toMatchObject({ outcome: 'success' });
		expect(handler).toHaveBeenCalledTimes(1);
	});

	it('checks the result an interceptor returns', async () => {
		const handler = vi.fn<NonNullable<BuiltTool['handler']>>().mockResolvedValue('real result');
		const tool: BuiltTool = { name: 'fetch_page', description: 'Synthetic tool', handler };
		const afterTool = vi.fn(async () => ({ action: 'stop' as const, code: 'guardrail.urls.g1' }));
		const { runner } = makeRunner(async () => await Promise.resolve('replaced result'));
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall({
			...params,
			guardrails: { hooks: [{ afterTool }] },
		});

		expect(outcome).toMatchObject({
			outcome: 'error',
			error: expect.stringContaining('Tool result blocked by guardrail: guardrail.urls.g1'),
		});
		expect(afterTool).toHaveBeenCalledWith(expect.anything(), 'replaced result');
		expect(handler).not.toHaveBeenCalled();
	});

	it('gives the interceptor the abort signal of the run', async () => {
		const handler = vi.fn<NonNullable<BuiltTool['handler']>>().mockResolvedValue('real result');
		const tool: BuiltTool = { name: 'fetch_page', description: 'Synthetic tool', handler };
		const interceptor = vi.fn<ToolCallInterceptor>(async (_call, run) => await run());
		const { runner } = makeRunner(interceptor);
		const { params } = makeCall(tool);
		const run = new AbortController();

		await runner.processToolCall({ ...params, abortSignal: run.signal });

		expect(interceptor).toHaveBeenCalledWith(
			expect.objectContaining({ abortSignal: run.signal }),
			expect.any(Function),
		);
	});

	it('rejects unknown keys against a strict tool input schema before running the handler', async () => {
		const handler = vi.fn<NonNullable<BuiltTool['handler']>>().mockResolvedValue('ran');
		const tool: BuiltTool = {
			name: 'closed_tool',
			description: 'Tool with a closed input schema',
			// A strict schema, like the one buildWorkflowToolInputSchema returns for a
			// non-passthrough Execute Workflow Trigger with declared fields.
			inputSchema: z.object({}).strict(),
			handler,
		};
		const { runner } = makeRunner();
		const { params } = makeCall(tool);

		const outcome = await runner.processToolCall({
			...params,
			input: { extra: true },
		});

		expect(outcome.outcome).toBe('error');
		if (outcome.outcome !== 'error' || typeof outcome.error !== 'string') {
			throw new Error('Expected an input-validation error outcome');
		}
		expect(outcome.error).toContain('Invalid input for tool closed_tool');
		expect(outcome.error).toContain('unknown key `extra`');
		expect(handler).not.toHaveBeenCalled();
	});
});

describe('ToolCallRunner MCP HTTP errors', () => {
	it.each([true, false])('includes HTTP status only for MCP tools (MCP: %s)', async (mcpTool) => {
		const { StreamableHTTPError } = await import(
			'@modelcontextprotocol/sdk/client/streamableHttp.js'
		);
		const error = new StreamableHTTPError(429, 'Unavailable');
		const originalMessage = error.message;
		const tool: BuiltTool = {
			name: 'read_status',
			description: 'Read status',
			mcpTool,
			outputTrust: 'untrusted',
			handler: vi.fn().mockRejectedValue(error),
		};
		const list = new AgentMessageList();
		list.addResponse(
			fromAiMessages([
				{
					role: 'assistant',
					content: [{ type: 'tool-call', toolCallId: 'call-1', toolName: tool.name, input: {} }],
				},
			]),
		);
		const runner = new ToolCallRunner({
			eventBus: new AgentEventBus(),
			telemetry: new RuntimeTelemetry({ name: 'test', model: 'openai/gpt-5', instructions: '' }),
			concurrency: 1,
			onCancelled: vi.fn(),
			tokenCounter: (text) => Math.ceil(text.length / 5),
		});
		const result = await runner.processToolCall({
			toolName: tool.name,
			toolCallId: 'call-1',
			input: {},
			toolMap: new Map([[tool.name, tool]]),
			list,
			runId: 'run-1',
		});
		expect(result.outcome).toBe('error');
		if (result.outcome !== 'error' || typeof result.error !== 'string') {
			throw new Error('Expected a failed tool call with an error message');
		}
		expect(result.error).toContain('<untrusted_data');
		expect(result.error).toContain(originalMessage);
		expect(result.error.includes('HTTP 429')).toBe(mcpTool);
		expect(list.responseDelta()).toMatchObject([
			{ content: [{ type: 'tool-call', state: 'rejected', error: result.error }] },
		]);
		expect(error.message).toBe(originalMessage);
		expect(error.code).toBe(429);
	});
});
