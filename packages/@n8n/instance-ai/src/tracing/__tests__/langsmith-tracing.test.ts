/* eslint-disable import-x/order */
import { createRuntimeSkillRegistry, type BuiltTool } from '@n8n/agents';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import type { Context, ContextManager } from '@opentelemetry/api';
import * as langsmithModule from 'langsmith';
import { jsonParse } from 'n8n-workflow';
import type * as AsyncHooks from 'node:async_hooks';
import type { Mock } from 'vitest';

import { executeTool } from '../../__tests__/tool-test-utils';
import { AGENT_BUILDER_TEST_TOOL_NAME } from '@n8n/api-types';
import {
	recordAgentBuilderToolResult,
	recordAgentSelected,
} from '../../tools/orchestration/agent-build-metrics';
import type { AgentValidationSummary, OrchestrationContext } from '../../types';
import { createToolRegistry } from '../../tool-registry';
import { createAskUserTool } from '../../tools/shared/ask-user.tool';
import {
	getCurrentHelperTelemetry,
	buildAgentTraceInputs,
	canEmitTraceOnlyChildRun,
	createInstanceAiTraceContext,
	emitTraceOnlyChildRun,
	createInternalOperationTraceContext,
	createTraceReplayOnlyContext,
	continueInstanceAiTraceContext,
	mergeTraceRunInputs,
	redactLangSmithTelemetrySpan,
	releaseTraceClient,
	runDetachedInTrace,
	shutdownProductTelemetryProviders,
	setTraceApprovalMode,
	setTraceModelId,
	setTracePromptVersion,
	submitLangsmithUserFeedback,
	withCurrentTraceSpan,
	withSandboxLifecycleTrace,
} from '../langsmith-tracing';
import { traceSandboxOperation, sandboxCommandTraceResult } from '../sandbox-tracing';
import { runInSandbox } from '../../workspace/sandbox-fs';
import { writeWorkspaceFileMap } from '../../workspace/workspace-files';
import { TraceWriter, type TraceToolCall, type TraceToolSuspend } from '../trace-replay';

vi.mock('@n8n/agents', async () => {
	const actual = await vi.importActual<Record<string, unknown>>('@n8n/agents');
	const { AsyncLocalStorage } = await vi.importActual<typeof AsyncHooks>('node:async_hooks');
	const { ROOT_CONTEXT, context, trace } = await vi.importActual<{
		ROOT_CONTEXT: Context;
		context: {
			active(): Context;
			with<T>(
				ctx: Context,
				fn: (...args: unknown[]) => T,
				thisArg?: unknown,
				...args: unknown[]
			): T;
			setGlobalContextManager(contextManager: ContextManager): boolean;
		};
		trace: {
			getSpan(ctx: Context): unknown;
			setSpan(ctx: Context, span: unknown): Context;
		};
	}>('@opentelemetry/api');

	let spanCounter = 0;
	let buildError: Error | undefined;
	let lastTransformExportedSpan: ((span: unknown) => unknown) | undefined;
	let startSpanError: Error | undefined;
	const contextStorage = new AsyncLocalStorage<Context>();
	const contextManager: ContextManager = {
		active: () => contextStorage.getStore() ?? ROOT_CONTEXT,
		with: (ctx, fn, thisArg, ...args) => contextStorage.run(ctx, () => fn.call(thisArg, ...args)),
		bind: (_ctx, target) => target,
		enable: () => contextManager,
		disable: () => contextManager,
	};
	context.setGlobalContextManager(contextManager);

	const spans: Array<{
		id: string;
		traceId: string;
		parentSpanId?: string;
		name: string;
		attributes: Record<string, unknown>;
		status?: { code: number; message?: string };
		ended: boolean;
	}> = [];

	function nextHex(length: number): string {
		spanCounter += 1;
		return spanCounter.toString(16).padStart(length, '0').slice(-length);
	}

	class MockSpan {
		private readonly traceId: string;
		private readonly spanId: string;
		private readonly record: (typeof spans)[number];

		constructor(name: string, attributes: Record<string, unknown>, parentSpan?: MockSpan) {
			this.traceId = parentSpan?.spanContext().traceId ?? nextHex(32);
			this.spanId = nextHex(16);
			this.record = {
				id: this.spanId,
				traceId: this.traceId,
				...(parentSpan ? { parentSpanId: parentSpan.spanContext().spanId } : {}),
				name,
				attributes: { ...attributes },
				ended: false,
			};
			spans.push(this.record);
		}

		spanContext(): { traceId: string; spanId: string } {
			return { traceId: this.traceId, spanId: this.spanId };
		}

		setAttributes(attributes: Record<string, unknown>): void {
			Object.assign(this.record.attributes, attributes);
		}

		recordException(): void {}

		setStatus(status: { code: number; message?: string }): void {
			this.record.status = status;
		}

		end(): void {
			this.record.ended = true;
		}
	}

	const tracer = {
		startSpan: (
			name: string,
			options?: { attributes?: Record<string, unknown> },
			parentContext?: Context,
		) => {
			if (startSpanError) {
				throw startSpanError;
			}
			const parentSpan = trace.getSpan(parentContext ?? context.active()) as MockSpan | undefined;
			return new MockSpan(name, options?.attributes ?? {}, parentSpan);
		},
		startActiveSpan: async <T>(
			name: string,
			options: { attributes?: Record<string, unknown> },
			fn: (span: MockSpan) => Promise<T>,
		): Promise<T> => {
			const span = tracer.startSpan(name, options);
			const spanContext = trace.setSpan(context.active(), span as never);
			return await context.with(spanContext, async () => await fn(span));
		},
	};

	const provider = {
		forceFlush: vi.fn(async () => await Promise.resolve()),
		shutdown: vi.fn(async () => await Promise.resolve()),
	};

	class MockLangSmithTelemetry {
		constructor(config?: { transformExportedSpan?: (span: unknown) => unknown }) {
			lastTransformExportedSpan = config?.transformExportedSpan;
		}

		private functionIdValue?: string;
		private metadataValue?: Record<string, unknown>;
		private recordInputsValue = true;
		private recordOutputsValue = true;
		private runtimeRootSpanEnabledValue = true;

		functionId(value: string): this {
			this.functionIdValue = value;
			return this;
		}

		metadata(value: Record<string, unknown>): this {
			this.metadataValue = value;
			return this;
		}

		recordInputs(value: boolean): this {
			this.recordInputsValue = value;
			return this;
		}

		recordOutputs(value: boolean): this {
			this.recordOutputsValue = value;
			return this;
		}

		runtimeRootSpan(value: boolean): this {
			this.runtimeRootSpanEnabledValue = value;
			return this;
		}

		async build(): Promise<Record<string, unknown>> {
			if (buildError) {
				throw buildError;
			}
			return await Promise.resolve({
				enabled: true,
				functionId: this.functionIdValue,
				metadata: this.metadataValue,
				recordInputs: this.recordInputsValue,
				recordOutputs: this.recordOutputsValue,
				runtimeRootSpanEnabled: this.runtimeRootSpanEnabledValue,
				integrations: [],
				tracer,
				provider,
			});
		}
	}

	return {
		...actual,
		LangSmithTelemetry: MockLangSmithTelemetry,
		__mock: {
			reset: () => {
				spanCounter = 0;
				buildError = undefined;
				startSpanError = undefined;
				spans.length = 0;
				provider.forceFlush.mockReset();
				provider.forceFlush.mockImplementation(async () => await Promise.resolve());
				provider.shutdown.mockReset();
				provider.shutdown.mockImplementation(async () => await Promise.resolve());
			},
			setBuildError: (error: Error | undefined) => {
				buildError = error;
			},
			setStartSpanError: (error: Error | undefined) => {
				startSpanError = error;
			},
			getSpans: () => spans,
			getProvider: () => provider,
			getLastTransformExportedSpan: () => lastTransformExportedSpan,
		},
	};
});

vi.mock('langsmith', () => {
	const createFeedbackCalls: Array<{
		runId: string;
		key: string;
		options: Record<string, unknown>;
		clientApiUrl: string;
	}> = [];

	class ForbiddenRunTree {
		constructor() {
			throw new Error('Instance AI tracing must use OTel spans, not LangSmith RunTree');
		}
	}

	class MockClient {
		apiUrl: string;
		apiKey: string;

		constructor(config: { apiUrl?: string; apiKey?: string }) {
			this.apiUrl = config.apiUrl ?? '';
			this.apiKey = config.apiKey ?? '';
		}

		// eslint-disable-next-line @typescript-eslint/require-await
		async createFeedback(
			runId: string,
			key: string,
			options: Record<string, unknown>,
		): Promise<void> {
			createFeedbackCalls.push({ runId, key, options, clientApiUrl: this.apiUrl });
		}
	}

	return {
		Client: MockClient,
		RunTree: ForbiddenRunTree,
		__mock: {
			reset: () => {
				createFeedbackCalls.length = 0;
			},
			getCreateFeedbackCalls: () => createFeedbackCalls,
		},
	};
});

vi.mock('langsmith/traceable', () => {
	return {
		traceable: () => {
			throw new Error('Instance AI tracing must use OTel spans, not langsmith/traceable');
		},
		getCurrentRunTree: () => {
			throw new Error('Instance AI tracing must use OTel spans, not langsmith/traceable');
		},
		withRunTree: () => {
			throw new Error('Instance AI tracing must use OTel spans, not langsmith/traceable');
		},
	};
});

type LangSmithMockModule = {
	__mock: {
		reset: () => void;
		getCreateFeedbackCalls: () => Array<{
			runId: string;
			key: string;
			options: Record<string, unknown>;
			clientApiUrl: string;
		}>;
	};
};

type AgentsMockModule = {
	__mock: {
		reset: () => void;
		setBuildError: (error: Error | undefined) => void;
		setStartSpanError: (error: Error | undefined) => void;
		getSpans: () => Array<{
			id: string;
			traceId: string;
			parentSpanId?: string;
			name: string;
			attributes: Record<string, unknown>;
			status?: { code: number; message?: string };
			ended: boolean;
		}>;
		getProvider: () => {
			forceFlush: Mock<(...args: []) => Promise<void>>;
			shutdown: Mock<(...args: []) => Promise<void>>;
		};
		getLastTransformExportedSpan: () => ((span: unknown) => unknown) | undefined;
	};
};

function isExecutableTool(
	value: unknown,
): value is { handler: (input: unknown, context: unknown) => Promise<unknown> } {
	return (
		typeof value === 'object' &&
		value !== null &&
		'handler' in value &&
		typeof value.handler === 'function'
	);
}

async function startForegroundActor(
	tracing: NonNullable<Awaited<ReturnType<typeof createInstanceAiTraceContext>>>,
) {
	const actorRun = await tracing.startChildRun(tracing.rootRun, {
		name: 'agent: orchestrator',
		canonicalName: 'instance-ai.agent.orchestrator',
		tags: ['orchestrator'],
		metadata: {
			agent_role: 'orchestrator',
			execution_mode: 'foreground',
			trace_kind: tracing.traceKind,
		},
		inputs: { message: 'test' },
	});
	tracing.actorRun = actorRun;
	tracing.orchestratorRun = actorRun;
	return actorRun;
}

import * as agentsModule from '@n8n/agents';

const { __mock: langsmithMock } = langsmithModule as unknown as LangSmithMockModule;
const { __mock: agentsMock } = agentsModule as unknown as AgentsMockModule;

describe('createInstanceAiTraceContext', () => {
	const originalLangSmithApiKey = process.env.LANGSMITH_API_KEY;
	const originalLangSmithTracing = process.env.LANGSMITH_TRACING;
	const originalLangChainTracingV2 = process.env.LANGCHAIN_TRACING_V2;
	const originalLangSmithProject = process.env.LANGSMITH_PROJECT;
	const originalLangChainProject = process.env.LANGCHAIN_PROJECT;
	const originalTraceInternal = process.env.N8N_INSTANCE_AI_TRACE_INTERNAL;
	const originalDiagnosticsEnabled = process.env.N8N_DIAGNOSTICS_ENABLED;

	beforeEach(async () => {
		// Force-shut down any trace provider left outstanding by the previous
		// test (e.g. one with an unreleased memory-task lease) before resetting
		// the mock call counts, so it never contaminates the upcoming test's
		// assertions on `provider.shutdown`.
		await shutdownProductTelemetryProviders();
		langsmithMock.reset();
		agentsMock.reset();
		process.env.LANGSMITH_API_KEY = 'test-key';
		delete process.env.LANGSMITH_TRACING;
		delete process.env.LANGCHAIN_TRACING_V2;
		delete process.env.LANGSMITH_PROJECT;
		delete process.env.LANGCHAIN_PROJECT;
		delete process.env.N8N_INSTANCE_AI_TRACE_INTERNAL;
		delete process.env.N8N_DIAGNOSTICS_ENABLED;
	});

	afterAll(() => {
		process.env.LANGSMITH_API_KEY = originalLangSmithApiKey;
		if (originalLangSmithTracing === undefined) {
			delete process.env.LANGSMITH_TRACING;
		} else {
			process.env.LANGSMITH_TRACING = originalLangSmithTracing;
		}
		if (originalLangChainTracingV2 === undefined) {
			delete process.env.LANGCHAIN_TRACING_V2;
		} else {
			process.env.LANGCHAIN_TRACING_V2 = originalLangChainTracingV2;
		}
		if (originalLangSmithProject === undefined) {
			delete process.env.LANGSMITH_PROJECT;
		} else {
			process.env.LANGSMITH_PROJECT = originalLangSmithProject;
		}
		if (originalLangChainProject === undefined) {
			delete process.env.LANGCHAIN_PROJECT;
		} else {
			process.env.LANGCHAIN_PROJECT = originalLangChainProject;
		}
		if (originalTraceInternal === undefined) {
			delete process.env.N8N_INSTANCE_AI_TRACE_INTERNAL;
		} else {
			process.env.N8N_INSTANCE_AI_TRACE_INTERNAL = originalTraceInternal;
		}
		if (originalDiagnosticsEnabled === undefined) {
			delete process.env.N8N_DIAGNOSTICS_ENABLED;
		} else {
			process.env.N8N_DIAGNOSTICS_ENABLED = originalDiagnosticsEnabled;
		}
	});

	it('starts foreground agent spans under the message root when activated', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageGroupId: 'group-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
		});

		expect(tracing).toBeDefined();
		expect(tracing?.rootRun.name).toBe('turn');
		expect(tracing?.rootRun.metadata).toEqual(
			expect.objectContaining({
				display_name: 'turn',
				display_kind: 'turn',
				display_group: 'message-turn',
				'instance_ai.canonical_name': 'instance-ai.message_turn',
			}),
		);
		expect(typeof tracing?.rootRun.metadata?.agents_version).toBe('string');
		expect(typeof tracing?.rootRun.metadata?.workflow_sdk_version).toBe('string');
		await startForegroundActor(tracing!);
		expect(tracing?.orchestratorRun.parentRunId).toBe(tracing?.messageRun.id);
	});

	it('keeps a long user message whole in the turn inputs', async () => {
		const message = 'Plan the pilot budget. '.repeat(400);

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message },
		});

		expect(tracing?.rootRun.inputs?.message).toBe(message);
	});

	it('caps a very large user message in the turn inputs and marks the cut', async () => {
		const message = 'word '.repeat(30_000);

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message },
		});

		const traced = tracing?.rootRun.inputs?.message;
		expect(typeof traced).toBe('string');
		expect(traced).toMatch(/^(word ){20000}\[truncated 50000 chars\]$/);
	});

	it('scrubs a secret that crosses the user message cap', async () => {
		const secret = 'sk-proj-1234567890abcdefghijklmnopqrst';
		const message = `${'word '.repeat(19_998)}${secret} ${'word '.repeat(200)}`;

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message },
		});

		expect(tracing?.rootRun.inputs?.message).not.toContain('sk-proj');
	});

	it('cuts a long unbroken run inside the user message and keeps the words around it', async () => {
		const message = `Here is my data: ${'x'.repeat(50_000)} thanks`;

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message },
		});

		expect(tracing?.rootRun.inputs?.message).toBe(
			`Here is my data: ${'x'.repeat(2_000)} [truncated 48000 chars] thanks`,
		);
	});

	it('counts every dropped character when a long unbroken run fills the scan window', async () => {
		const tail = ' word'.repeat(10_000);
		const message = `${'x'.repeat(150_000)}${tail}.`;

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message },
		});

		expect(tracing?.rootRun.inputs?.message).toBe(
			`${'x'.repeat(2_000)} [truncated 148000 chars]${tail}.`,
		);
	});

	it('marks the unscanned tail of a message that stays long after the runs are cut', async () => {
		const keptRun = `${'x'.repeat(2_000)} [truncated 148000 chars]`;
		const words = ` ${'word '.repeat(30_000)}`;

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: `${'x'.repeat(150_000)}${words}` },
		});

		const afterCut = `${keptRun}${words}`;
		expect(tracing?.rootRun.inputs?.message).toBe(
			`${afterCut.slice(0, 100_000)}[truncated ${afterCut.length - 100_000} chars]`,
		);
	});

	it('keeps the 2,000-character cap on a message in a child run', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'hi' },
		});

		const child = await tracing!.startChildRun(tracing!.rootRun, {
			name: 'agent: orchestrator',
			inputs: { message: 'd'.repeat(5_000) },
		});

		expect(child.inputs?.message).toBe(`${'d'.repeat(2_000)}...`);
	});

	it('keeps a long assistant response whole in the turn outputs', async () => {
		const response = 'Here are the revised settings. '.repeat(300);
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'hi' },
		});

		await tracing!.finishRun(tracing!.rootRun, {
			outputs: { status: 'completed', response, note: 'c'.repeat(5_000) },
		});

		expect(tracing?.rootRun.outputs?.response).toBe(response);
		expect(tracing?.rootRun.outputs?.note).toBe(`${'c'.repeat(2_000)}...`);
	});

	it('keeps the capped user message stable when more inputs merge into the turn', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'word '.repeat(30_000) },
		});
		const capped = tracing?.rootRun.inputs?.message;

		mergeTraceRunInputs(tracing?.rootRun, { attachmentCount: 1 });

		expect(tracing?.rootRun.inputs?.message).toBe(capped);
		expect(tracing?.rootRun.inputs?.attachmentCount).toBe(1);
	});

	it('still caps long values other than the user message in the turn inputs', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'hi', note: 'b'.repeat(5_000) },
		});

		expect(tracing?.rootRun.inputs?.note).toBe(`${'b'.repeat(2_000)}...`);
	});

	it('creates native telemetry with thread and run metadata', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			conversationId: 'conversation-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
			metadata: {
				n8n_version: '2.19.0',
				self_healing: true,
				self_healing_workflow_id: 'workflow-1',
				self_healing_execution_id: 'execution-1',
				self_healing_project_id: 'project-1',
			},
			browserExtension: { connectionState: 'connected', version: '0.0.7' },
		});

		expect(tracing?.getTelemetry).toBeDefined();
		setTracePromptVersion(tracing, undefined);
		expect(tracing?.rootRun.metadata).not.toHaveProperty('prompt_version');

		const telemetryOrBuilder = tracing!.getTelemetry!({
			agentRole: 'orchestrator',
			functionId: 'instance-ai.orchestrator',
			executionMode: 'foreground',
			metadata: { custom_flag: true },
		});
		const telemetry =
			'build' in telemetryOrBuilder ? await telemetryOrBuilder.build() : telemetryOrBuilder;

		expect(telemetry.functionId).toBe('instance-ai.orchestrator');
		expect(telemetry.recordInputs).toBe(true);
		expect(telemetry.recordOutputs).toBe(true);
		expect(telemetry.runtimeRootSpanEnabled).toBe(false);
		expect(telemetry.metadata).not.toHaveProperty('prompt_version');
		expect(telemetry.metadata).toEqual(
			expect.objectContaining({
				thread_id: 'thread-1',
				conversation_id: 'conversation-1',
				message_group_id: 'group-1',
				message_id: 'message-1',
				run_id: 'run-1',
				user_id: 'user-1',
				agent_role: 'orchestrator',
				n8n_version: '2.19.0',
				browser_extension_version: '0.0.7',
				browser_connection_state: 'connected',
				execution_mode: 'foreground',
				trace_kind: 'message_turn',
				langsmith_trace_id: tracing?.rootRun.traceId,
				langsmith_root_run_id: tracing?.rootRun.id,
				langsmith_actor_run_id: tracing?.actorRun.id,
				custom_flag: true,
			}),
		);
		expect(typeof telemetry.metadata?.agents_version).toBe('string');
		expect(typeof telemetry.metadata?.workflow_sdk_version).toBe('string');
		const rootSpan = agentsMock.getSpans().find((span) => span.id === tracing?.rootRun.otelSpanId);
		expect(rootSpan?.attributes).toMatchObject({
			'langsmith.metadata.self_healing': true,
			'langsmith.metadata.self_healing_workflow_id': 'workflow-1',
			'langsmith.metadata.self_healing_execution_id': 'execution-1',
			'langsmith.metadata.self_healing_project_id': 'project-1',
		});

		await telemetry.provider?.shutdown();
	});

	it('records a connected extension that reports no version distinctly from no extension', async () => {
		const connected = await createInstanceAiTraceContext({
			threadId: 'thread-old-ext',
			messageId: 'message-old-ext',
			runId: 'run-old-ext',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
			browserExtension: { connectionState: 'connected' },
		});

		expect(connected?.rootRun.metadata).toEqual(
			expect.objectContaining({ browser_connection_state: 'connected' }),
		);
		expect(connected?.rootRun.metadata).not.toHaveProperty('browser_extension_version');

		const absent = await createInstanceAiTraceContext({
			threadId: 'thread-no-ext',
			messageId: 'message-no-ext',
			runId: 'run-no-ext',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
			browserExtension: { connectionState: 'disconnected' },
		});

		expect(absent?.rootRun.metadata).toEqual(
			expect.objectContaining({ browser_connection_state: 'disconnected' }),
		);
		expect(absent?.rootRun.metadata).not.toHaveProperty('browser_extension_version');
	});

	it('does not mutate LangSmith tracing environment flags while creating a context', async () => {
		delete process.env.LANGSMITH_TRACING;
		delete process.env.LANGCHAIN_TRACING_V2;

		await createInstanceAiTraceContext({
			threadId: 'thread-env',
			messageId: 'message-env',
			runId: 'run-env',
			userId: 'user-env',
			input: { message: 'hello' },
		});

		expect(process.env.LANGSMITH_TRACING).toBeUndefined();
		expect(process.env.LANGCHAIN_TRACING_V2).toBeUndefined();
	});

	it('defaults trace runs to the instance-ai project', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-project-default',
			messageId: 'message-project-default',
			runId: 'run-project-default',
			userId: 'user-project-default',
			input: { message: 'hello' },
		});

		expect(tracing?.rootRun.projectName).toBe('instance-ai');
	});

	it('routes trace runs to the project from LANGSMITH_PROJECT when set', async () => {
		process.env.LANGSMITH_PROJECT = 'instance-ai-evals';

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-project-env',
			messageId: 'message-project-env',
			runId: 'run-project-env',
			userId: 'user-project-env',
			input: { message: 'hello' },
		});

		expect(tracing?.rootRun.projectName).toBe('instance-ai-evals');
	});

	it('uses the current foreground actor run in native telemetry metadata', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			conversationId: 'conversation-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
		});
		const actorRun = await startForegroundActor(tracing!);
		setTracePromptVersion(tracing, 'default@1');

		const telemetryOrBuilder = tracing!.getTelemetry!({
			agentRole: 'orchestrator',
			functionId: 'instance-ai.orchestrator',
		});
		const telemetry =
			'build' in telemetryOrBuilder ? await telemetryOrBuilder.build() : telemetryOrBuilder;

		expect(telemetry.metadata).toEqual(
			expect.objectContaining({
				langsmith_root_run_id: tracing?.rootRun.id,
				langsmith_actor_run_id: actorRun.id,
				prompt_version: 'default@1',
			}),
		);
		expect(tracing?.rootRun.metadata).toHaveProperty('prompt_version', 'default@1');
		expect(actorRun.metadata).toHaveProperty('prompt_version', 'default@1');
		for (const run of [tracing!.rootRun, actorRun]) {
			const span = agentsMock.getSpans().find((entry) => entry.id === run.otelSpanId);
			expect(span?.attributes).toHaveProperty('langsmith.metadata.prompt_version', 'default@1');
		}

		await telemetry.provider?.shutdown();
	});

	it('writes span tags as one comma-separated string', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			conversationId: 'conversation-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'Hello' },
		});

		const span = agentsMock.getSpans().find((entry) => entry.id === tracing!.rootRun.otelSpanId);
		expect(span?.attributes['langsmith.span.tags']).toBe('instance-ai, message-turn');
	});

	it('stamps model_id on root and actor runs and native telemetry metadata', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			conversationId: 'conversation-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
		});
		const actorRun = await startForegroundActor(tracing!);
		setTraceModelId(tracing, {
			modelId: 'kimi-k3',
			config: { provider: 'moonshotai.chat' },
		});

		const telemetryOrBuilder = tracing!.getTelemetry!({
			agentRole: 'orchestrator',
			functionId: 'instance-ai.orchestrator',
		});
		const telemetry =
			'build' in telemetryOrBuilder ? await telemetryOrBuilder.build() : telemetryOrBuilder;

		expect(telemetry.metadata).toEqual(
			expect.objectContaining({
				model_id: 'moonshotai/kimi-k3',
			}),
		);
		expect(tracing?.rootRun.metadata).toHaveProperty('model_id', 'moonshotai/kimi-k3');
		expect(actorRun.metadata).toHaveProperty('model_id', 'moonshotai/kimi-k3');
		for (const run of [tracing!.rootRun, actorRun]) {
			const span = agentsMock.getSpans().find((entry) => entry.id === run.otelSpanId);
			expect(span?.attributes).toHaveProperty('langsmith.metadata.model_id', 'moonshotai/kimi-k3');
		}

		await telemetry.provider?.shutdown();
	});

	it.each([
		{ approvalMode: 'auto', recorded: 'auto' },
		// A run that is not a chat turn has no mode.
		{ approvalMode: undefined, recorded: undefined },
	] as const)(
		'stamps approval_mode "$recorded" on root and actor runs',
		async ({ approvalMode, recorded }) => {
			const tracing = await createInstanceAiTraceContext({
				threadId: 'thread-1',
				messageId: 'message-1',
				runId: 'run-1',
				userId: 'user-1',
				input: { message: 'Publish my workflow' },
			});
			const actorRun = await startForegroundActor(tracing!);

			setTraceApprovalMode(tracing, approvalMode);

			for (const run of [tracing!.rootRun, actorRun]) {
				expect(run.metadata?.approval_mode).toBe(recorded);
				const span = agentsMock.getSpans().find((entry) => entry.id === run.otelSpanId);
				expect(span?.attributes?.['langsmith.metadata.approval_mode']).toBe(recorded);
			}
		},
	);

	it('redacts secret-bearing native telemetry span attributes', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.prompt.messages': JSON.stringify([
					{
						role: 'user',
						content: [{ type: 'text', text: 'use access_token=secret-token' }],
						credentials: { apiKey: 'secret-key', id: 'cred-1' },
					},
				]),
				'ai.response.text': 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
				'ai.telemetry.metadata.thread_id': 'thread-1',
				'ai.usage.inputTokens': 123,
				'ai.usage.outputTokens': 45,
				'ai.usage.cachedInputTokens': 67,
				'ai.usage.inputTokenDetails.cacheReadTokens': 67,
				'gen_ai.usage.input_tokens': 123,
				'gen_ai.usage.input_token_details': JSON.stringify({ cache_read: 67 }),
				'headers.authorization': 'Bearer secret',
				'metadata.access_token': 'secret-token',
				'langsmith.span.parent_id': 'parent-run-1',
				'langsmith.is_root': true,
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};

		expect(redacted.attributes).toEqual(
			expect.objectContaining({
				'ai.prompt.messages': JSON.stringify([
					{
						role: 'user',
						content: [{ type: 'text', text: 'use [REDACTED:secret]' }],
						credentials: '[REDACTED:secret]',
					},
				]),
				// The Bearer value is redacted; the header label survives (the generic
				// assignment pattern skips already-redacted values for idempotency).
				'ai.response.text': 'Authorization: [REDACTED:secret]',
				'ai.telemetry.metadata.thread_id': 'thread-1',
				'ai.usage.inputTokens': 123,
				'ai.usage.outputTokens': 45,
				'ai.usage.cachedInputTokens': 67,
				'ai.usage.inputTokenDetails.cacheReadTokens': 67,
				'gen_ai.usage.input_tokens': 123,
				'gen_ai.usage.output_tokens': 45,
				'gen_ai.usage.total_tokens': 168,
				'gen_ai.usage.input_token_details': JSON.stringify({
					cache_read: 67,
					cache_creation: 0,
					regular: 56,
					original_input_tokens: 123,
				}),
				'langsmith.usage_metadata': JSON.stringify({
					input_tokens: 123,
					output_tokens: 45,
					total_tokens: 168,
					input_token_details: { cache_read: 67 },
				}),
				'headers.authorization': '[REDACTED:secret]',
				'metadata.access_token': '[REDACTED:secret]',
				'langsmith.span.parent_id': 'parent-run-1',
				'langsmith.span.kind': 'llm',
				'langsmith.is_root': true,
				'langsmith.metadata.original_input_tokens': 123,
				'langsmith.metadata.total_input_tokens': 123,
				'langsmith.metadata.regular_input_tokens': 56,
				'langsmith.metadata.cache_read_input_tokens': 67,
				'langsmith.metadata.cache_creation_input_tokens': 0,
				'langsmith.metadata.anthropic_original_input_tokens': 123,
				'langsmith.metadata.anthropic_total_input_tokens': 123,
				'langsmith.metadata.anthropic_regular_input_tokens': 56,
				'langsmith.metadata.anthropic_cache_read_input_tokens': 67,
				'langsmith.metadata.anthropic_cache_creation_input_tokens': 0,
				'ai_sdk.operation': 'ai.streamText.doStream',
			}),
		);
		expect(redacted.attributes['ai.operationId']).toBeUndefined();
		expect(redacted.attributes['instance_ai.usage.ai.usage.inputTokens']).toBeUndefined();
	});

	it('redacts common token formats inside telemetry strings', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.response.text':
					'openai=sk-proj-1234567890abcdefghijklmnopqrst slack=xoxb-1234567890-abcdef github=ghp_1234567890abcdefghijklmnop',
				'ai.prompt.messages': JSON.stringify([
					{
						role: 'user',
						content: 'use api_key=secret123 and Authorization: Bearer abcdefghijklmnopqrstuvwxyz',
					},
				]),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};
		const serialized = JSON.stringify(redacted.attributes);

		expect(serialized).not.toContain('sk-proj-1234567890abcdefghijklmnopqrst');
		expect(serialized).not.toContain('xoxb-1234567890-abcdef');
		expect(serialized).not.toContain('ghp_1234567890abcdefghijklmnop');
		expect(serialized).not.toContain('secret123');
		expect(serialized).not.toContain('abcdefghijklmnopqrstuvwxyz');
		expect(serialized).toContain('[REDACTED:secret]');
	});

	it('redacts PII (email, credit-card, SSN) from telemetry strings', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.response.text': 'reach me at jane.doe@example.com about card 4111 1111 1111 1111',
				'ai.prompt.messages': JSON.stringify([{ role: 'user', content: 'my ssn is 123-45-6789' }]),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};
		const serialized = JSON.stringify(redacted.attributes);

		expect(serialized).not.toContain('jane.doe@example.com');
		expect(serialized).not.toContain('4111 1111 1111 1111');
		expect(serialized).not.toContain('123-45-6789');
		expect(serialized).toContain('[REDACTED:email]');
		expect(serialized).toContain('[REDACTED:credit-card]');
		expect(serialized).toContain('[REDACTED:ssn-us]');
	});

	it('redacts dates (birthdates included) from telemetry strings and structured values', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.response.text': 'Saved Jane, born April 12, 1990, to the sheet.',
				'ai.prompt.messages': JSON.stringify([
					{ role: 'user', content: 'Mein Geburtsdatum ist 12.04.1990' },
				]),
				'ai.toolCall.result': JSON.stringify({ row: { name: 'Jane', dob: '1990-04-12' } }),
				'gen_ai.completion': JSON.stringify({ outputs: { note: 'Born 1990-04-12' } }),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span);
		const serialized = JSON.stringify(redacted);

		expect(serialized).not.toMatch(/1990|April 12/);
		expect(serialized).toContain('born [REDACTED:date], to the sheet');
		expect(serialized).toContain('Mein Geburtsdatum ist [REDACTED:date]');
	});

	it('keeps dates in span fields that are not conversation content', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.response.timestamp': '2026-12-04T10:15:12.000Z',
				'langsmith.metadata.started_at': '2026-12-04',
				'ai.response.text': 'Done on 2026-12-04, contact jane@example.com',
			},
			events: [{ name: 'row', attributes: { time: '12/04/2026' } }],
			status: { code: 2, message: 'Invalid date 2026-12-04T00:00:00Z for jane@example.com' },
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, string>;
			events: Array<{ attributes: Record<string, string> }>;
			status: { message: string };
		};

		expect(redacted.attributes['ai.response.timestamp']).toBe('2026-12-04T10:15:12.000Z');
		expect(redacted.attributes['langsmith.metadata.started_at']).toBe('2026-12-04');
		expect(redacted.events[0].attributes.time).toBe('12/04/2026');
		expect(redacted.status.message).toBe('Invalid date 2026-12-04T00:00:00Z for [REDACTED:email]');
		expect(redacted.attributes['ai.response.text']).toBe(
			'Done on [REDACTED:date], contact [REDACTED:email]',
		);
	});

	it('redacts birth-date values whatever they look like, and walks other objects', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				dateOfBirth: '12. huhtikuuta 1990',
				'ai.toolCall.result': JSON.stringify({
					row: {
						name: 'Jane',
						syntymäaika: '12. huhtikuuta 1990',
						dateOfBirth: 19900412,
						birth: { year: 1990, month: 4, day: 12 },
						adobe_id: 'kept',
					},
					connections: {
						'Check Birthdays': { main: [[{ node: 'Send Card', type: 'main', index: 0 }]] },
					},
				}),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, string>;
		};

		expect(redacted.attributes.dateOfBirth).toBe('[REDACTED:date]');
		expect(JSON.parse(redacted.attributes['ai.toolCall.result'])).toEqual({
			row: {
				name: 'Jane',
				syntymäaika: '[REDACTED:date]',
				dateOfBirth: '[REDACTED:date]',
				birth: '[REDACTED:date]',
				adobe_id: 'kept',
			},
			connections: {
				'Check Birthdays': { main: [[{ node: 'Send Card', type: 'main', index: 0 }]] },
			},
		});
	});

	it('uses cache-only Anthropic input tokens for LangSmith prompt totals', () => {
		const span = {
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.usage.inputTokens': 0,
				'ai.usage.outputTokens': 12,
				'ai.usage.cachedInputTokens': 100,
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};

		expect(redacted.attributes).toEqual(
			expect.objectContaining({
				'ai.usage.inputTokens': 100,
				'gen_ai.usage.input_tokens': 100,
				'gen_ai.usage.output_tokens': 12,
				'gen_ai.usage.total_tokens': 112,
				'langsmith.usage_metadata': JSON.stringify({
					input_tokens: 100,
					output_tokens: 12,
					total_tokens: 112,
					input_token_details: { cache_read: 100 },
				}),
				'langsmith.metadata.anthropic_total_input_tokens': 100,
				'langsmith.metadata.anthropic_regular_input_tokens': 0,
				'langsmith.metadata.anthropic_cache_read_input_tokens': 100,
				'langsmith.metadata.original_input_tokens': 0,
				'langsmith.metadata.total_input_tokens': 100,
				'langsmith.metadata.regular_input_tokens': 0,
				'langsmith.metadata.cache_read_input_tokens': 100,
				'langsmith.metadata.cache_creation_input_tokens': 0,
			}),
		);
	});

	it('keeps useful nested tool output fields while redacting secrets', () => {
		const span = {
			attributes: {
				'langsmith.span.kind': 'tool',
				'ai.toolCall.result': JSON.stringify({
					results: [
						{
							suggestedNodes: [
								{
									name: 'n8n-nodes-base.slack',
									displayName: 'Slack',
									credentials: { apiKey: 'secret-key' },
									defaults: {
										options: {
											nested: {
												value: 'kept',
											},
										},
									},
								},
							],
						},
					],
				}),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};
		const result = jsonParse<Record<string, unknown>>(
			redacted.attributes['ai.toolCall.result'] as string,
		);
		const serializedResult = JSON.stringify(result);

		expect(serializedResult).toContain('n8n-nodes-base.slack');
		expect(serializedResult).toContain('kept');
		expect(serializedResult).not.toContain('secret-key');
		expect(serializedResult).not.toContain('[redacted-depth-limit]');
	});

	it('adds action to native tool span display names', () => {
		const span = {
			name: 'ai.toolCall',
			attributes: {
				'ai.operationId': 'ai.toolCall',
				'langsmith.span.kind': 'tool',
				'ai.toolCall.name': 'nodes',
				'ai.toolCall.id': 'toolu-nodes',
				'ai.toolCall.args': JSON.stringify({ action: 'search', query: 'Slack' }),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			name: string;
			attributes: Record<string, unknown>;
		};

		expect(redacted.name).toBe('nodes[search]');
		expect(redacted.attributes['langsmith.trace.name']).toBe('nodes[search]');
		expect(redacted.attributes['langsmith.span.kind']).toBe('tool');
		expect(redacted.attributes['ai.toolCall.name']).toBe('nodes');
		expect(redacted.attributes['ai.toolCall.action']).toBe('search');
		expect(redacted.attributes['ai.toolCall.display_name']).toBe('nodes[search]');
		expect(redacted.attributes['langsmith.metadata.display_action']).toBe('search');
		expect(redacted.attributes['langsmith.metadata.ls_run_name']).toBe('nodes[search]');
		expect(redacted.attributes['instance_ai.canonical_name']).toBe('nodes');
	});

	it('moves counted usage attributes off non-LLM spans', () => {
		const span = {
			attributes: {
				'langsmith.span.kind': 'chain',
				'gen_ai.usage.input_tokens': 100,
				'ai.usage.outputTokens': 5,
				'langsmith.usage_metadata': JSON.stringify({
					input_tokens: 100,
					output_tokens: 5,
					total_tokens: 105,
				}),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};

		expect(redacted.attributes['gen_ai.usage.input_tokens']).toBeUndefined();
		expect(redacted.attributes['ai.usage.outputTokens']).toBeUndefined();
		expect(redacted.attributes['langsmith.usage_metadata']).toBeUndefined();
		expect(redacted.attributes['instance_ai.usage.gen_ai.usage.input_tokens']).toBe(100);
		expect(redacted.attributes['instance_ai.usage.ai.usage.outputTokens']).toBe(5);
		expect(redacted.attributes['instance_ai.usage.langsmith.usage_metadata']).toBe(
			JSON.stringify({ input_tokens: 100, output_tokens: 5, total_tokens: 105 }),
		);
	});

	it('adds LangSmith prompt input with tool specs for native AI SDK spans', () => {
		const span = {
			attributes: {
				'ai.prompt.messages': JSON.stringify([{ role: 'user', content: 'hello' }]),
				'ai.prompt.tools': [
					JSON.stringify({
						type: 'function',
						name: 'lookup',
						description: 'Lookup records',
						input_schema: {
							type: 'object',
							properties: {
								query: { type: 'string' },
							},
						},
					}),
				],
				'ai.prompt.toolChoice': JSON.stringify({ type: 'auto' }),
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};
		const prompt = jsonParse<Record<string, unknown>>(
			redacted.attributes['gen_ai.prompt'] as string,
		);

		expect(prompt).toEqual({
			input: [{ role: 'user', content: 'hello' }],
			tools: [
				{
					type: 'function',
					name: 'lookup',
					description: 'Lookup records',
					input_schema: {
						type: 'object',
						properties: {
							query: { type: 'string' },
						},
					},
				},
			],
			tool_choice: { type: 'auto' },
		});
		expect(redacted.attributes['llm.available_tool_names']).toEqual(['lookup']);
		expect(redacted.attributes['llm.available_tool_count']).toBe(1);
		expect(redacted.attributes['llm.tool_schema_hash']).toEqual(expect.any(String));
		expect(redacted.attributes['llm.tool_manifest_ref']).toBe(
			redacted.attributes['llm.tool_schema_hash'],
		);
		expect(redacted.attributes['llm.available_tools']).toBeUndefined();
		expect(jsonParse(redacted.attributes['tools'] as string)).toEqual(prompt.tools);
		expect(jsonParse(redacted.attributes['invocation_params.tools'] as string)).toEqual(
			prompt.tools,
		);
		expect(jsonParse(redacted.attributes['invocation_params.tool_choice'] as string)).toEqual({
			type: 'auto',
		});
	});

	it('renames native LLM spans for LangSmith display while keeping SDK operation metadata', () => {
		const span = {
			name: 'ai.streamText.doStream',
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.telemetry.metadata.agent_role': 'workflow-builder',
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			name: string;
			attributes: Record<string, unknown>;
		};

		expect(redacted.name).toBe('llm: workflow-builder');
		expect(redacted.attributes['langsmith.trace.name']).toBe('llm: workflow-builder');
		expect(redacted.attributes['langsmith.span.kind']).toBe('llm');
		expect(redacted.attributes['gen_ai.operation.name']).toBe('chat');
		expect(redacted.attributes['ai_sdk.operation']).toBe('ai.streamText.doStream');
		expect(redacted.attributes['ai.operationId']).toBeUndefined();
		expect(redacted.attributes['instance_ai.canonical_name']).toBe('ai.streamText.doStream');
		expect(redacted.attributes.display_kind).toBe('llm');
		expect(redacted.attributes.display_group).toBe('workflow-builder');
	});

	it('names memory-task LLM spans distinctly, overriding the host agent_role', () => {
		const observerSpan = {
			name: 'ai.streamText.doStream',
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.telemetry.functionId': 'instance-ai.orchestrator.memory-observer',
				'ai.telemetry.metadata.agent_role': 'orchestrator',
			},
		};
		const reflectorSpan = {
			name: 'ai.streamText.doStream',
			attributes: {
				'ai.operationId': 'ai.streamText.doStream',
				'ai.telemetry.functionId': 'instance-ai.orchestrator.memory-reflector',
				'ai.telemetry.metadata.agent_role': 'orchestrator',
			},
		};

		const redactedObserver = redactLangSmithTelemetrySpan(observerSpan) as { name: string };
		const redactedReflector = redactLangSmithTelemetrySpan(reflectorSpan) as { name: string };

		expect(redactedObserver.name).toBe('llm: memory observer');
		expect(redactedReflector.name).toBe('llm: memory reflector');
	});

	it('normalizes AI SDK tool messages for LangSmith chat rendering', () => {
		const span = {
			attributes: {
				'ai.prompt.messages': JSON.stringify([
					{
						role: 'user',
						content: [{ type: 'text', text: 'find my Slack credential' }],
					},
					{
						role: 'assistant',
						content: [
							{ type: 'text', text: 'Checking credentials.' },
							{
								type: 'tool-call',
								toolCallId: 'toolu-1',
								toolName: 'credentials',
								input: { action: 'list', name: 'Slack account' },
								providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } },
							},
						],
					},
					{
						role: 'tool',
						content: [
							{
								type: 'tool-result',
								toolCallId: 'toolu-1',
								toolName: 'credentials',
								output: {
									ok: true,
									items: [{ name: 'Slack account', apiKey: 'sk-secret' }],
								},
							},
						],
					},
				]),
				'ai.prompt.tools': [
					JSON.stringify({
						type: 'function',
						name: 'credentials',
						description: 'List credentials',
						input_schema: {
							type: 'object',
							properties: {
								action: { type: 'string' },
								name: { type: 'string' },
							},
						},
					}),
				],
			},
		};

		const redacted = redactLangSmithTelemetrySpan(span) as {
			attributes: Record<string, unknown>;
		};
		const prompt = jsonParse<{ input: Array<Record<string, unknown>> }>(
			redacted.attributes['gen_ai.prompt'] as string,
		);

		expect(prompt.input[1]).toEqual({
			role: 'assistant',
			content: 'Checking credentials.',
			tool_calls: [
				{
					id: 'toolu-1',
					type: 'function',
					function: {
						name: 'credentials',
						arguments: JSON.stringify({ action: 'list', name: 'Slack account' }),
					},
				},
			],
		});
		expect(prompt.input[2]).toEqual({
			role: 'tool',
			tool_call_id: 'toolu-1',
			name: 'credentials',
			content: JSON.stringify({
				ok: true,
				items: [{ name: 'Slack account', apiKey: '[REDACTED:secret]' }],
			}),
		});

		const originalMessages = jsonParse<Array<Record<string, unknown>>>(
			redacted.attributes['ai.prompt.messages'] as string,
		);
		expect(JSON.stringify(originalMessages)).toContain('Slack account');
		expect(JSON.stringify(originalMessages)).not.toContain('[redacted-depth-limit]');
		expect(JSON.stringify(prompt)).not.toContain('sk-secret');
	});

	it('finishes OTel child spans with their parent linkage', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'What workflows do I have?' },
		});

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);
		await expect(
			tracing?.finishRun(tracing.orchestratorRun, {
				outputs: { result: 'done' },
			}),
		).resolves.toBeUndefined();

		const spans = agentsMock.getSpans();
		const orchestratorSpan = spans.find((span) => span.id === tracing?.orchestratorRun.otelSpanId);
		expect(orchestratorSpan?.parentSpanId).toBe(tracing?.messageRun.otelSpanId);
		expect(orchestratorSpan?.ended).toBe(true);
		expect(orchestratorSpan?.attributes.gen_ai_completion).toBeUndefined();
		expect(orchestratorSpan?.attributes['gen_ai.completion']).toBe(
			JSON.stringify({ result: 'done' }),
		);
		expect(agentsMock.getProvider().forceFlush).not.toHaveBeenCalled();
	});

	it('shuts down product telemetry once when the root run finishes, with no outstanding memory-task leases', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-shutdown',
			messageId: 'message-shutdown',
			runId: 'run-shutdown',
			userId: 'user-shutdown',
			input: { message: 'hello' },
		});

		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });

		// The root trace is the only holder of this provider (no queued
		// memory-task lease), so releasing it flushes then shuts down exactly
		// once.
		expect(provider.forceFlush).toHaveBeenCalledTimes(1);
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
		expect(tracing?.isLive?.()).toBe(false);

		// Finishing again is a no-op: the trace was already released, so no
		// further flushes/shutdowns happen.
		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done again' } });
		expect(provider.forceFlush).toHaveBeenCalledTimes(1);
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('reports whether a trace-only child run can still export', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-can-emit',
			messageId: 'message-can-emit',
			runId: 'run-can-emit',
			userId: 'user-can-emit',
			input: { message: 'hello' },
		});

		expect(canEmitTraceOnlyChildRun(undefined)).toBe(false);
		expect(canEmitTraceOnlyChildRun(tracing)).toBe(true);

		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });

		expect(canEmitTraceOnlyChildRun(tracing)).toBe(false);
	});

	it('shuts down product telemetry once when releasing a trace client, with no outstanding memory-task leases', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-release',
			messageId: 'message-release',
			runId: 'run-release',
			userId: 'user-release',
			input: { message: 'hello' },
		});

		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		releaseTraceClient(tracing!.rootRun.traceId);
		await Promise.resolve();

		// A direct `releaseTraceClient` call (no prior `finishRun`) has no
		// spans to flush — only the provider shuts down.
		expect(provider.forceFlush).not.toHaveBeenCalled();
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('keeps the trace open for a background operation that outlives the root run', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-background-op',
			messageId: 'message-background-op',
			runId: 'run-background-op',
			userId: 'user-background-op',
			input: { message: 'hi' },
		});
		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);
		const provider = agentsMock.getProvider();

		const started = createDeferredPromise<undefined>();
		const operation = tracing!.withActiveSpan(tracing!.actorRun, async () => {
			await withCurrentTraceSpan({ name: 'background: start' }, async () => await started.promise);
			await withCurrentTraceSpan({ name: 'background: finish' }, async () => {});
		});
		tracing!.keepOpenUntilSettled?.(operation);

		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });
		expect(provider.shutdown).not.toHaveBeenCalled();
		expect(tracing?.isLive?.()).toBe(true);

		started.resolve(undefined);
		await operation;
		await vi.waitFor(() => expect(provider.shutdown).toHaveBeenCalledTimes(1));

		const spans = agentsMock.getSpans();
		const startSpan = spans.find((span) => span.name === 'background: start');
		expect(startSpan?.ended).toBe(true);
		expect(startSpan?.status?.message).toBeUndefined();
		expect(spans.find((span) => span.name === 'background: finish')?.ended).toBe(true);
		expect(tracing?.isLive?.()).toBe(false);
	});

	it('releases the trace after a time limit when a background operation does not settle', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-stuck-op',
			messageId: 'message-stuck-op',
			runId: 'run-stuck-op',
			userId: 'user-stuck-op',
			input: { message: 'hi' },
		});
		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		vi.useFakeTimers();
		try {
			tracing!.keepOpenUntilSettled?.(new Promise<void>(() => {}));
			await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });
			expect(provider.shutdown).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
			expect(provider.shutdown).toHaveBeenCalledTimes(1);
			expect(tracing?.isLive?.()).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it('falls back to a live fallback trace in runDetachedInTrace when the ambient trace is shut down', async () => {
		const ambientTracing = await createInstanceAiTraceContext({
			threadId: 'thread-ambient-shutdown',
			messageId: 'message-ambient-shutdown',
			runId: 'run-ambient-shutdown',
			userId: 'user-ambient-shutdown',
			input: { message: 'ambient' },
		});
		const fallbackTracing = await createInstanceAiTraceContext({
			threadId: 'thread-fallback-live',
			messageId: 'message-fallback-live',
			runId: 'run-fallback-live',
			userId: 'user-fallback-live',
			input: { message: 'fallback' },
		});
		await startForegroundActor(ambientTracing!);
		await startForegroundActor(fallbackTracing!);
		const provider = agentsMock.getProvider();
		const gate = createDeferredPromise<undefined>();

		await ambientTracing!.withActiveSpan(ambientTracing!.actorRun, async () => {
			await ambientTracing!.finishRun(ambientTracing!.rootRun, { outputs: { status: 'done' } });
			expect(ambientTracing!.isLive?.()).toBe(false);
			expect(canEmitTraceOnlyChildRun(fallbackTracing)).toBe(true);

			runDetachedInTrace(fallbackTracing, async () => {
				await gate.promise;
				await emitTraceOnlyChildRun(
					fallbackTracing,
					{ name: 'detached: fallback' },
					{ outputs: { ok: true } },
				);
			});
		});

		await fallbackTracing!.finishRun(fallbackTracing!.rootRun, { outputs: { status: 'done' } });
		expect(fallbackTracing!.isLive?.()).toBe(true);
		expect(provider.shutdown).toHaveBeenCalledTimes(1);

		gate.resolve(undefined);
		await vi.waitFor(() => expect(provider.shutdown).toHaveBeenCalledTimes(2));
		expect(fallbackTracing!.isLive?.()).toBe(false);

		const detachedSpan = agentsMock.getSpans().find((span) => span.name === 'detached: fallback');
		expect(detachedSpan?.traceId).toBe(fallbackTracing!.rootRun.otelTraceId);
		expect(detachedSpan?.ended).toBe(true);
	});

	it('falls back to a live fallback trace in emitTraceOnlyChildRun when the ambient trace is shut down', async () => {
		const ambientTracing = await createInstanceAiTraceContext({
			threadId: 'thread-ambient-emit-shutdown',
			messageId: 'message-ambient-emit-shutdown',
			runId: 'run-ambient-emit-shutdown',
			userId: 'user-ambient-emit-shutdown',
			input: { message: 'ambient' },
		});
		const fallbackTracing = await createInstanceAiTraceContext({
			threadId: 'thread-fallback-emit-live',
			messageId: 'message-fallback-emit-live',
			runId: 'run-fallback-emit-live',
			userId: 'user-fallback-emit-live',
			input: { message: 'fallback' },
		});
		await startForegroundActor(ambientTracing!);
		await startForegroundActor(fallbackTracing!);

		await ambientTracing!.withActiveSpan(ambientTracing!.actorRun, async () => {
			await ambientTracing!.finishRun(ambientTracing!.rootRun, { outputs: { status: 'done' } });

			const pathWithFallback = await emitTraceOnlyChildRun(
				fallbackTracing,
				{ name: 'fallback: child' },
				{ outputs: { ok: true } },
			);
			expect(pathWithFallback).toBe('handle');

			const pathWithoutFallback = await emitTraceOnlyChildRun(
				undefined,
				{ name: 'skipped: child' },
				{ outputs: { ok: true } },
			);
			expect(pathWithoutFallback).toBe('skipped');
		});

		await fallbackTracing!.finishRun(fallbackTracing!.rootRun, { outputs: { status: 'done' } });

		const fallbackSpan = agentsMock.getSpans().find((span) => span.name === 'fallback: child');
		expect(fallbackSpan?.traceId).toBe(fallbackTracing!.rootRun.otelTraceId);
		expect(fallbackSpan?.ended).toBe(true);
		expect(agentsMock.getSpans().find((span) => span.name === 'skipped: child')).toBeUndefined();
	});

	it('keeps the provider alive for a queued memory task until it releases, then exports its span and shuts down', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-late-memory-task',
			messageId: 'message-late-memory-task',
			runId: 'run-late-memory-task',
			userId: 'user-late-memory-task',
			input: { message: 'hello' },
		});
		expect(tracing).toBeDefined();

		// Matches RuntimeTelemetry.resolve() threading the run's telemetry into
		// a scheduled observer job before the turn finishes. The runner emits
		// `queued` synchronously at schedule time (see
		// ScopedMemoryTaskRunner.schedule), before the turn's stream `finish`
		// chunk — this retains the trace's provider before its async body starts.
		tracing!.onMemoryTaskEvent?.({
			type: 'queued',
			task: {
				id: 'memory-task-1',
				taskKind: 'observer',
				observationScopeId: 'thread-late-memory-task',
				status: 'queued',
				queuedAt: new Date(),
			},
		} as never);

		const telemetryOrBuilder = tracing!.getTelemetry!({
			agentRole: 'orchestrator',
			functionId: 'instance-ai.orchestrator.memory-observer',
			executionMode: 'background_subagent',
		});
		const memoryTelemetry =
			'build' in telemetryOrBuilder ? await telemetryOrBuilder.build() : telemetryOrBuilder;
		const provider = agentsMock.getProvider();

		// The turn finishes — and its trace bookkeeping is released — while the
		// observer call built above is still pending. The queued memory-task
		// lease keeps the provider alive past this point.
		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });
		expect(provider.shutdown).not.toHaveBeenCalled();

		// The deferred observer LLM call completes after the turn is done,
		// using the telemetry snapshot captured before finish.
		const tracer = memoryTelemetry.tracer as {
			startSpan: (
				name: string,
				options?: { attributes?: Record<string, unknown> },
			) => {
				end(): void;
			};
		};
		const observerSpan = tracer.startSpan('ai.streamText.doStream', {
			attributes: { 'ai.telemetry.functionId': 'instance-ai.orchestrator.memory-observer' },
		});
		observerSpan.end();

		const exportedObserverSpan = agentsMock
			.getSpans()
			.find(
				(span) =>
					span.attributes['ai.telemetry.functionId'] === 'instance-ai.orchestrator.memory-observer',
			);
		expect(exportedObserverSpan?.ended).toBe(true);
		expect(provider.shutdown).not.toHaveBeenCalled();

		// Releasing the memory task's own lease is what finally shuts the
		// provider down.
		tracing!.onMemoryTaskEvent?.({
			type: 'completed',
			task: {
				id: 'memory-task-1',
				taskKind: 'observer',
				observationScopeId: 'thread-late-memory-task',
				status: 'running',
				queuedAt: new Date(),
			},
			value: undefined,
		} as never);
		await Promise.resolve();

		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('requires every queued memory-task lease to release before shutting down the provider', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-two-memory-tasks',
			messageId: 'message-two-memory-tasks',
			runId: 'run-two-memory-tasks',
			userId: 'user-two-memory-tasks',
			input: { message: 'hello' },
		});
		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		const scope = 'thread-two-memory-tasks';
		const observerTask = {
			id: 'memory-task-observer',
			taskKind: 'observer' as const,
			observationScopeId: scope,
			status: 'queued' as const,
			queuedAt: new Date(),
		};
		const reflectorTask = {
			id: 'memory-task-reflector',
			taskKind: 'reflector' as const,
			observationScopeId: scope,
			status: 'queued' as const,
			queuedAt: new Date(),
		};
		tracing!.onMemoryTaskEvent?.({ type: 'queued', task: observerTask } as never);
		tracing!.onMemoryTaskEvent?.({ type: 'queued', task: reflectorTask } as never);

		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });
		expect(provider.shutdown).not.toHaveBeenCalled();

		tracing!.onMemoryTaskEvent?.({
			type: 'completed',
			task: observerTask,
			value: undefined,
		} as never);
		await Promise.resolve();
		expect(provider.shutdown).not.toHaveBeenCalled();

		tracing!.onMemoryTaskEvent?.({
			type: 'failed',
			task: reflectorTask,
			error: new Error('x'),
		} as never);
		await Promise.resolve();
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('releases a memory-task lease on a skipped event, and ignores a duplicate terminal event for the same task', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-skipped-memory-task',
			messageId: 'message-skipped-memory-task',
			runId: 'run-skipped-memory-task',
			userId: 'user-skipped-memory-task',
			input: { message: 'hello' },
		});
		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		const task = {
			id: 'memory-task-skipped',
			taskKind: 'observer' as const,
			observationScopeId: 'thread-skipped-memory-task',
			status: 'queued' as const,
			queuedAt: new Date(),
		};
		tracing!.onMemoryTaskEvent?.({ type: 'queued', task } as never);
		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });
		expect(provider.shutdown).not.toHaveBeenCalled();

		tracing!.onMemoryTaskEvent?.({ type: 'skipped', task, reason: 'lock-held' } as never);
		await Promise.resolve();
		expect(provider.shutdown).toHaveBeenCalledTimes(1);

		// A duplicate terminal event for the same (already-released) task id
		// must not double-release the already-shut-down provider.
		tracing!.onMemoryTaskEvent?.({
			type: 'completed',
			task,
			value: undefined,
		} as never);
		await Promise.resolve();
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('shuts down a trace provider on shutdownProductTelemetryProviders even with an outstanding memory-task lease', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-drain',
			messageId: 'message-drain',
			runId: 'run-drain',
			userId: 'user-drain',
			input: { message: 'hello' },
		});
		expect(tracing).toBeDefined();
		const provider = agentsMock.getProvider();

		tracing!.onMemoryTaskEvent?.({
			type: 'queued',
			task: {
				id: 'memory-task-drain',
				taskKind: 'observer',
				observationScopeId: 'thread-drain',
				status: 'queued',
				queuedAt: new Date(),
			},
		} as never);

		await shutdownProductTelemetryProviders();

		expect(provider.shutdown).toHaveBeenCalledTimes(1);
	});

	it('creates a new orchestrator resume root when continuing a trace', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'initial turn' },
		});

		expect(tracing).toBeDefined();
		setTracePromptVersion(tracing, 'fixture@1');

		const continuedTracing = await continueInstanceAiTraceContext(tracing!, {
			threadId: 'thread-1',
			messageId: 'message-1',
			messageGroupId: 'group-1',
			runId: 'run-2',
			userId: 'user-1',
			input: { message: 'follow-up turn' },
			metadata: { resume_reason: 'background_task_completed' },
		});

		expect(continuedTracing).toBeDefined();
		if (!continuedTracing) {
			throw new Error('Expected continued tracing context');
		}
		expect(continuedTracing.traceKind).toBe('orchestrator_resume');
		expect(continuedTracing.rootRun.id).not.toBe(tracing?.rootRun.id);
		expect(continuedTracing.rootRun.parentRunId).toBeUndefined();
		expect(continuedTracing.rootRun.name).toBe('resume: background task completed');
		expect(continuedTracing.rootRun.metadata).toEqual(
			expect.objectContaining({
				'instance_ai.canonical_name': 'instance-ai.orchestrator_resume',
				prompt_version: 'fixture@1',
			}),
		);
		expect(continuedTracing.rootRun.metadata).toEqual(
			expect.objectContaining({
				trace_kind: 'orchestrator_resume',
				execution_mode: 'resume',
				resume_reason: 'background_task_completed',
				continued_from_run_id: tracing?.rootRun.id,
				continued_from_trace_id: tracing?.rootRun.otelTraceId,
				resumed_from_activation_id: tracing?.actorRun.id,
				resumed_from_trace_id: tracing?.rootRun.otelTraceId,
			}),
		);
		expect(continuedTracing.orchestratorRun.id).not.toBe(tracing?.orchestratorRun.id);
		expect(continuedTracing.orchestratorRun.parentRunId).toBe(continuedTracing.rootRun.id);
		expect(continuedTracing.orchestratorRun.name).toBe('agent: orchestrator');
		expect(continuedTracing.orchestratorRun.metadata).toEqual(
			expect.objectContaining({
				'instance_ai.canonical_name': 'instance-ai.agent.orchestrator',
				prompt_version: 'fixture@1',
			}),
		);
	});

	it('creates an orchestrator resume root without a previous trace when tracing is enabled', async () => {
		const tracing = await continueInstanceAiTraceContext(undefined, {
			threadId: 'thread-1',
			messageId: 'message-2',
			messageGroupId: 'group-1',
			runId: 'run-2',
			userId: 'user-1',
			input: { message: 'orphaned resume' },
			metadata: { resume_reason: 'planned_checkpoint', checkpoint_task_id: 'cp-1' },
		});

		expect(tracing).toBeDefined();
		expect(tracing?.traceKind).toBe('orchestrator_resume');
		expect(tracing?.rootRun.name).toBe('resume: planned checkpoint');
		expect(tracing?.rootRun.parentRunId).toBeUndefined();
		expect(tracing?.rootRun.metadata).toEqual(
			expect.objectContaining({
				trace_kind: 'orchestrator_resume',
				resume_reason: 'planned_checkpoint',
				checkpoint_task_id: 'cp-1',
			}),
		);
		expect(tracing?.orchestratorRun.parentRunId).toBe(tracing?.rootRun.id);
	});

	it('gates internal operation roots unless internal tracing is enabled', async () => {
		await expect(
			createInternalOperationTraceContext({
				threadId: 'thread-1',
				messageId: 'message-1',
				runId: 'title-1',
				userId: 'user-1',
				modelId: 'anthropic/claude-sonnet-4-6',
				operationName: 'thread_title',
				input: { source: 'title' },
			}),
		).resolves.toBeUndefined();

		process.env.N8N_INSTANCE_AI_TRACE_INTERNAL = 'true';
		const tracing = await createInternalOperationTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'title-1',
			userId: 'user-1',
			modelId: 'anthropic/claude-sonnet-4-6',
			operationName: 'thread_title',
			input: { source: 'title' },
		});

		expect(tracing).toBeDefined();
		expect(tracing?.traceKind).toBe('internal_operation');
		expect(tracing?.rootRun.name).toBe('internal: thread-title');
		expect(tracing?.rootRun.parentRunId).toBeUndefined();
		expect(tracing?.rootRun.metadata).toEqual(
			expect.objectContaining({
				trace_kind: 'internal_operation',
				execution_mode: 'internal',
				operation_name: 'thread_title',
				agent_role: 'thread_title',
				thread_id: 'thread-1',
				'instance_ai.canonical_name': 'instance-ai.internal.thread_title',
			}),
		);

		const telemetryOrBuilder = tracing!.getTelemetry!({
			agentRole: 'thread_title',
			functionId: 'instance-ai.thread_title',
			executionMode: 'internal',
		});
		const telemetry =
			'build' in telemetryOrBuilder ? await telemetryOrBuilder.build() : telemetryOrBuilder;
		expect(telemetry.functionId).toBe('instance-ai.thread_title');
		expect(telemetry.metadata).toEqual(
			expect.objectContaining({
				trace_kind: 'internal_operation',
				execution_mode: 'internal',
				operation_name: 'thread_title',
			}),
		);
	});

	it('redacts model secrets from agent trace inputs', () => {
		const inputs = buildAgentTraceInputs({
			systemPrompt: 'You are a helpful agent.',
			modelId: {
				id: 'openai-compat/gpt-4o',
				url: 'https://custom.endpoint/v1',
				apiKey: 'sk-super-secret-key',
			},
			tools: createToolRegistry(),
		});

		expect(inputs.model).toBe('openai-compat/gpt-4o');
		expect(JSON.stringify(inputs)).not.toContain('sk-super-secret-key');
		expect(JSON.stringify(inputs)).not.toContain('custom.endpoint');
	});

	it('attaches skill metadata to trace inputs without skill bodies', () => {
		const inputs = buildAgentTraceInputs({
			tools: createToolRegistry(),
			skills: createRuntimeSkillRegistry([
				{
					id: 'data-table-manager',
					name: 'data-table-manager',
					description: 'Manage n8n Data Tables directly.',
					category: 'data',
					recommendedToolGroups: ['data_tables'],
					instructions: 'Full skill instructions must stay out of trace inputs.',
				},
			]),
		});

		expect(inputs.runtime_skill_count).toBe(1);
		expect(inputs.runtime_skill_names).toEqual(['data-table-manager']);
		expect(inputs.runtime_skill_registry_hash).toEqual(expect.any(String));
		expect(inputs.runtime_skill_categories).toEqual(['data']);
		expect(JSON.stringify(inputs)).toContain('data-table-manager');
		expect(JSON.stringify(inputs)).not.toContain('Full skill instructions');
	});

	it('records the selected profile and system prompt hash in trace inputs', () => {
		const inputs = buildAgentTraceInputs({
			systemPrompt: 'Test instructions.',
			promptConfiguration: {
				version: 'default@1',
				systemPromptVersion: 'instance-agent@1',
				skillVariants: [],
				skillsHash: 'selected-skills',
				fallbackFrom: 'retired@1',
			},
		});
		expect(inputs).toHaveProperty('prompt_configuration.version', 'default@1');
		expect(inputs).toHaveProperty('prompt_configuration.fallbackFrom', 'retired@1');
		expect(inputs.system_prompt_hash).toMatch(/^[a-f0-9]{64}$/);
	});

	it('redacts model secrets from trace metadata', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			modelId: {
				id: 'anthropic/claude-sonnet-4-6',
				url: 'https://api.anthropic.com/v1/messages',
				apiKey: 'sk-ant-secret',
			},
			input: { message: 'What workflows do I have?' },
		});

		expect(tracing?.messageRun.metadata).toEqual(
			expect.objectContaining({
				model_id: 'anthropic/claude-sonnet-4-6',
			}),
		);
		expect(JSON.stringify(tracing?.messageRun.metadata)).not.toContain('sk-ant-secret');
		expect(JSON.stringify(tracing?.orchestratorRun.metadata)).not.toContain('apiKey');

		await tracing?.finishRun(tracing.orchestratorRun, {
			outputs: { result: 'done' },
			metadata: {
				model_id: {
					id: 'anthropic/claude-sonnet-4-6',
					url: 'https://api.anthropic.com/v1/messages',
					apiKey: 'sk-ant-secret',
				},
			},
		});

		expect(tracing?.orchestratorRun.metadata).toEqual(
			expect.objectContaining({
				model_id: 'anthropic/claude-sonnet-4-6',
			}),
		);
		expect(JSON.stringify(tracing?.orchestratorRun.metadata)).not.toContain('sk-ant-secret');
	});

	it('records a model id for a pre-built AI SDK model instead of dumping the instance', async () => {
		// What the proxy routes hand over: `modelId` + `config.provider`, no `id`.
		// `provider` is a prototype getter on the real SDK model, hence the class.
		class FakeChatLanguageModel {
			readonly specificationVersion = 'v4';

			readonly modelId = 'kimi-k3';

			readonly config = {
				provider: 'moonshotai.chat',
				url: () => 'https://proxy.example.com/kimi/v1',
				headers: function getHeaders() {
					return {};
				},
				includeUsage: true,
			};

			readonly chunkSchema = { '~standard': { vendor: 'zod', version: 1 } };

			get provider() {
				return this.config.provider;
			}
		}

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			modelId: new FakeChatLanguageModel(),
			input: { message: 'What workflows do I have?' },
		});

		expect(tracing?.messageRun.metadata).toEqual(
			expect.objectContaining({ model_id: 'moonshotai/kimi-k3' }),
		);

		await tracing?.finishRun(tracing.orchestratorRun, {
			outputs: { result: 'done' },
			metadata: { model_id: new FakeChatLanguageModel() },
		});

		expect(tracing?.orchestratorRun.metadata).toEqual(
			expect.objectContaining({ model_id: 'moonshotai/kimi-k3' }),
		);
		const serialized = JSON.stringify(tracing?.orchestratorRun.metadata);
		expect(serialized).not.toContain('chunkSchema');
		expect(serialized).not.toContain('[function');
	});

	it('traces suspendable tools and HITL suspension spans', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageGroupId: 'group-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'Ask me a question' },
		});

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);

		const wrappedTools = tracing!.wrapTools(
			createToolRegistry([['ask_user', createAskUserTool()]]),
			{ agentRole: 'orchestrator', tags: ['orchestrator'] },
		);
		const wrappedAskUser = wrappedTools.get('ask_user');
		expect(wrappedAskUser).toBeDefined();
		if (!isExecutableTool(wrappedAskUser)) {
			throw new Error('Wrapped ask_user tool is not executable');
		}

		await tracing!.withActiveSpan(tracing!.orchestratorRun, async () => {
			await wrappedAskUser.handler(
				{
					questions: [{ id: 'q1', question: 'What do you want?', type: 'text' }],
				},
				{
					toolCallId: 'toolu-ask',
					resumeData: undefined,
					suspend: async () => {
						await Promise.resolve();
						return undefined as never;
					},
				},
			);
		});

		const spans = agentsMock.getSpans();
		const spanNames = spans.map((span) => span.name);
		expect(spanNames).toContain('hitl: suspend');
		expect(spans.find((span) => span.name === 'hitl: suspend')?.attributes).toEqual(
			expect.objectContaining({
				agent_role: 'orchestrator',
				thread_id: 'thread-1',
				message_group_id: 'group-1',
				tool_call_id: 'toolu-ask',
			}),
		);
		expect(agentsMock.getProvider().forceFlush).toHaveBeenCalledTimes(1);
		expect(spanNames.some((name) => name.startsWith('instance-ai.tool.'))).toBe(false);
	});

	it('records actual suspend calls with the suspend payload', async () => {
		const writer = new TraceWriter('record-suspend');
		const tracing = createTraceReplayOnlyContext();
		tracing.replayMode = 'record';
		tracing.traceWriter = writer;

		const suspendPayload = {
			requestId: 'request-1',
			inputType: 'approval',
			message: 'Confirm workspace change',
		};
		const interruptibleTool: BuiltTool = {
			name: 'approval-tool',
			description: 'Requests approval.',
			suspendSchema: {},
			handler: async (_input, context) => {
				if (!('suspend' in context) || typeof context.suspend !== 'function') {
					throw new Error('Expected interruptible tool context');
				}
				return await context.suspend(suspendPayload);
			},
		};

		const wrappedTools = tracing.wrapTools(
			createToolRegistry([['approval-tool', interruptibleTool]]),
			{ agentRole: 'workflow-builder' },
		);
		const wrappedTool = wrappedTools.get('approval-tool');
		if (!isExecutableTool(wrappedTool)) {
			throw new Error('Wrapped approval-tool is not executable');
		}

		const result = await executeTool(
			wrappedTool,
			{ operation: 'write-file' },
			{
				resumeData: undefined,
				suspend: async (payload: unknown): Promise<never> =>
					await Promise.resolve({ denied: true, payload } as never),
			},
		);

		expect(result).toEqual({ denied: true, payload: suspendPayload });
		const events = writer.getEvents();
		expect(events).toHaveLength(2);
		const suspend = events[1] as TraceToolSuspend;
		expect(suspend).toEqual({
			kind: 'tool-suspend',
			stepId: 1,
			agentRole: 'workflow-builder',
			toolName: 'approval-tool',
			input: { operation: 'write-file' },
			output: {},
			suspendPayload,
		});
	});

	it.each([
		['the live trace', 'live'],
		['the replay recording', 'record'],
	] as const)('passes the suspend options to the native suspend in %s', async (_label, mode) => {
		const tracing =
			mode === 'live'
				? await createInstanceAiTraceContext({
						threadId: 'thread-1',
						messageGroupId: 'group-1',
						messageId: 'message-1',
						runId: 'run-1',
						userId: 'user-1',
						input: { message: 'Publish the agent' },
					})
				: createTraceReplayOnlyContext();
		if (!tracing) throw new Error('Expected a trace context');
		if (mode === 'live') await startForegroundActor(tracing);
		else {
			tracing.replayMode = 'record';
			tracing.traceWriter = new TraceWriter('record-suspend-options');
		}

		const options = {
			continuation: { revision: 3 },
			resumeSchema: { type: 'object' as const },
		};
		const tool: BuiltTool = {
			name: 'publish-tool',
			description: 'Asks before it publishes.',
			suspendSchema: {},
			handler: async (_input, context) => {
				if (!('suspend' in context) || typeof context.suspend !== 'function') {
					throw new Error('Expected interruptible tool context');
				}
				return await context.suspend({ message: 'Publish?' }, options);
			},
		};
		const wrapped = tracing.wrapTools(createToolRegistry([['publish-tool', tool]]), {
			agentRole: 'orchestrator',
		});
		const wrappedTool = wrapped.get('publish-tool');
		if (!isExecutableTool(wrappedTool)) throw new Error('Wrapped tool is not executable');

		const nativeSuspend = vi.fn(async () => await Promise.resolve(undefined as never));
		const run = async () =>
			await executeTool(wrappedTool, {}, { resumeData: undefined, suspend: nativeSuspend });
		if (mode === 'live') await tracing.withActiveSpan(tracing.orchestratorRun, run);
		else await run();

		expect(nativeSuspend).toHaveBeenCalledWith({ message: 'Publish?' }, options);
	});

	it('records suspend calls before the native suspend interrupts execution', async () => {
		const writer = new TraceWriter('record-interrupted-suspend');
		const tracing = createTraceReplayOnlyContext();
		tracing.replayMode = 'record';
		tracing.traceWriter = writer;

		const suspendPayload = {
			requestId: 'request-1',
			inputType: 'questions',
			message: 'Answer the questions',
		};
		const interruptibleTool: BuiltTool = {
			name: 'plan-tool',
			description: 'Requests approval.',
			suspendSchema: {},
			handler: async (_input, context) => {
				if (!('suspend' in context) || typeof context.suspend !== 'function') {
					throw new Error('Expected interruptible tool context');
				}
				return await context.suspend(suspendPayload);
			},
		};

		const wrappedTools = tracing.wrapTools(createToolRegistry([['plan-tool', interruptibleTool]]), {
			agentRole: 'planner',
		});
		const wrappedTool = wrappedTools.get('plan-tool');
		if (!isExecutableTool(wrappedTool)) {
			throw new Error('Wrapped plan-tool is not executable');
		}

		await expect(
			executeTool(
				wrappedTool,
				{ action: 'submit-plan' },
				{
					resumeData: undefined,
					suspend: async (): Promise<never> => {
						await Promise.resolve();
						throw new Error('native suspend interrupted');
					},
				},
			),
		).rejects.toThrow('native suspend interrupted');

		const events = writer.getEvents();
		expect(events).toHaveLength(2);
		const suspend = events[1] as TraceToolSuspend;
		expect(suspend).toEqual({
			kind: 'tool-suspend',
			stepId: 1,
			agentRole: 'planner',
			toolName: 'plan-tool',
			input: { action: 'submit-plan' },
			output: {},
			suspendPayload,
		});
	});

	it('records denied first-call outputs as normal tool calls when suspend is not called', async () => {
		const writer = new TraceWriter('record-denied-output');
		const tracing = createTraceReplayOnlyContext();
		tracing.replayMode = 'record';
		tracing.traceWriter = writer;

		const deniedTool: BuiltTool = {
			name: 'admin-only-tool',
			description: 'Returns a denied output.',
			suspendSchema: {},
			handler: async () => await Promise.resolve({ denied: true }),
		};

		const wrappedTools = tracing.wrapTools(createToolRegistry([['admin-only-tool', deniedTool]]), {
			agentRole: 'orchestrator',
		});
		const wrappedTool = wrappedTools.get('admin-only-tool');
		if (!isExecutableTool(wrappedTool)) {
			throw new Error('Wrapped admin-only-tool is not executable');
		}

		const result = await executeTool(
			wrappedTool,
			{ action: 'read-secret' },
			{
				resumeData: undefined,
				suspend: async (payload: unknown): Promise<never> =>
					await Promise.resolve({ denied: true, payload } as never),
			},
		);

		expect(result).toEqual({ denied: true });
		const call = writer.getEvents()[1] as TraceToolCall;
		expect(call).toEqual({
			kind: 'tool-call',
			stepId: 1,
			agentRole: 'orchestrator',
			toolName: 'admin-only-tool',
			input: { action: 'read-secret' },
			output: { denied: true },
		});
	});

	it('does not wrap local tools for duplicate product-level LangSmith spans', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'Find a template' },
		});

		expect(tracing).toBeDefined();

		const regularTool = {
			name: 'templates',
			description: 'Search templates',
			handler: vi.fn(),
		};
		const workspaceTool = {
			name: 'workspace_execute_command',
			description: 'Run a workspace command',
			handler: vi.fn(),
		};

		const inputRegistry = createToolRegistry([
			['templates', regularTool as never],
			['workspace_execute_command', workspaceTool as never],
		]);

		const wrappedTools = tracing!.wrapTools(inputRegistry);

		expect(wrappedTools.get('templates')).toBe(inputRegistry.get('templates'));
		expect(wrappedTools.get('workspace_execute_command')).toBe(
			inputRegistry.get('workspace_execute_command'),
		);
	});

	it('keeps ad-hoc child spans rooted under the active sub-agent run', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'Build a workflow' },
		});

		expect(tracing).toBeDefined();

		const subAgentRun = await tracing!.startChildRun(tracing!.orchestratorRun, {
			name: 'agent: workflow-builder',
			canonicalName: 'instance-ai.subagent.workflow-builder.stream',
			tags: ['sub-agent'],
			metadata: { agent_role: 'workflow-builder' },
			inputs: { task: 'Build a workflow' },
		});

		await tracing!.withActiveSpan(subAgentRun, async () => {
			await withCurrentTraceSpan(
				{
					name: 'llm:anthropic/claude-sonnet-4-6',
					runType: 'llm',
				},
				async () => {
					await Promise.resolve();
					return 'done';
				},
			);
		});

		const llmSpan = agentsMock
			.getSpans()
			.find((span) => span.name === 'llm:anthropic/claude-sonnet-4-6');
		expect(llmSpan?.parentSpanId).toBe(subAgentRun.otelSpanId);
	});

	it('traces resumed suspendable tools without extra HITL child span spam', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'Resume question flow' },
		});

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);

		const wrappedTools = tracing!.wrapTools(
			createToolRegistry([['ask_user', createAskUserTool()]]),
			{ agentRole: 'orchestrator', tags: ['orchestrator'] },
		);
		const wrappedAskUser = wrappedTools.get('ask_user');
		expect(wrappedAskUser).toBeDefined();
		if (!isExecutableTool(wrappedAskUser)) {
			throw new Error('Wrapped ask_user tool is not executable');
		}

		const result = await tracing!.withActiveSpan(tracing!.orchestratorRun, async () => {
			return await executeTool(
				wrappedAskUser,
				{
					questions: [{ id: 'q1', question: 'What do you want?', type: 'text' }],
				},
				{
					resumeData: {
						approved: true,
						answers: [
							{
								questionId: 'q1',
								selectedOptions: [],
								customText: 'Need Slack notifications',
							},
						],
					},
					suspend: async () => {
						await Promise.resolve();
						return undefined;
					},
				},
			);
		});

		expect(result).toEqual({
			answered: true,
			answers: [
				{
					questionId: 'q1',
					question: 'What do you want?',
					selectedOptions: [],
					customText: 'Need Slack notifications',
				},
			],
		});

		const spanNames = agentsMock.getSpans().map((span) => span.name);
		expect(spanNames).toContain('hitl: resume');
		expect(spanNames).not.toContain('hitl: suspend');
		expect(agentsMock.getProvider().forceFlush).toHaveBeenCalledTimes(1);
		expect(spanNames.some((name) => name.startsWith('instance-ai.tool.'))).toBe(false);
	});

	it('creates ad-hoc child spans under the current run tree', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-1',
			messageId: 'message-1',
			runId: 'run-1',
			userId: 'user-1',
			input: { message: 'hello' },
		});

		await tracing!.withActiveSpan(tracing!.orchestratorRun, async () => {
			const result = await withCurrentTraceSpan(
				{
					name: 'prepare_context',
					tags: ['memory'],
					inputs: { thread_id: 'thread-1' },
					processOutputs: (value: number) => ({ value }),
				},
				async () => await Promise.resolve(42),
			);

			expect(result).toBe(42);
		});

		const spanNames = agentsMock.getSpans().map((span) => span.name);
		expect(spanNames).toContain('prepare_context');
	});

	it('keeps explicit child runs under their requested parent when another trace is active', async () => {
		const activeTracing = await createInstanceAiTraceContext({
			threadId: 'thread-active',
			messageId: 'message-active',
			runId: 'run-active',
			userId: 'user-active',
			input: { message: 'active trace' },
		});
		const resumedTracing = await createInstanceAiTraceContext({
			threadId: 'thread-resumed',
			messageId: 'message-resumed',
			runId: 'run-resumed',
			userId: 'user-resumed',
			input: { message: 'resumed trace' },
		});

		expect(activeTracing).toBeDefined();
		expect(resumedTracing).toBeDefined();

		let childRun:
			| NonNullable<Awaited<ReturnType<typeof createInstanceAiTraceContext>>>['rootRun']
			| undefined;
		await activeTracing!.withActiveSpan(activeTracing!.rootRun, async () => {
			childRun = await resumedTracing!.startChildRun(resumedTracing!.rootRun, {
				name: 'prepare: prompt',
				canonicalName: 'instance-ai.prompt_build',
				metadata: { agent_role: 'prompt_build' },
			});
		});

		expect(childRun).toBeDefined();
		expect(childRun!.traceId).toBe(resumedTracing!.rootRun.traceId);
		expect(childRun!.otelTraceId).toBe(resumedTracing!.rootRun.otelTraceId);

		const childSpan = agentsMock.getSpans().find((span) => span.id === childRun!.otelSpanId);
		expect(childSpan?.parentSpanId).toBe(resumedTracing!.rootRun.otelSpanId);
	});

	it('treats product tracing setup failures as disabled tracing', async () => {
		agentsMock.setBuildError(new Error('telemetry setup failed'));

		await expect(
			createInstanceAiTraceContext({
				threadId: 'thread-setup-failure',
				messageId: 'message-setup-failure',
				runId: 'run-setup-failure',
				userId: 'user-setup-failure',
				input: { message: 'hello' },
			}),
		).resolves.toBeUndefined();
	});

	it('shares product telemetry with helpers only inside an active trace', async () => {
		expect(getCurrentHelperTelemetry('verification-helper')).toBeUndefined();
		const tracing = await createInstanceAiTraceContext({
			threadId: 'helper-thread',
			messageId: 'message',
			runId: 'run',
			userId: 'user',
			input: {},
		});
		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);
		await tracing!.withActiveSpan(tracing!.orchestratorRun, async () => {
			const helper = getCurrentHelperTelemetry('verification-helper');
			expect(helper).toMatchObject({
				enabled: true,
				rootAnchored: false,
				recordInputs: false,
				recordOutputs: false,
				metadata: {
					thread_id: 'helper-thread',
					evalRole: 'helper',
					agent_role: 'verification-helper',
				},
			});
			expect(helper?.provider).toBe(agentsMock.getProvider());
		});
		expect(getCurrentHelperTelemetry('verification-helper')).toBeUndefined();
	});

	it('runs ad-hoc span callbacks when product span creation fails', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-span-start-failure',
			messageId: 'message-span-start-failure',
			runId: 'run-span-start-failure',
			userId: 'user-span-start-failure',
			input: { message: 'hello' },
		});

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);
		agentsMock.setStartSpanError(new Error('span start failed'));

		await expect(
			tracing!.withActiveSpan(
				tracing!.orchestratorRun,
				async () =>
					await withCurrentTraceSpan(
						{ name: 'prepare_context' },
						async () => await Promise.resolve(42),
					),
			),
		).resolves.toBe(42);
	});

	it('does not fail finishRun when telemetry flush fails', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-flush-failure',
			messageId: 'message-flush-failure',
			runId: 'run-flush-failure',
			userId: 'user-flush-failure',
			input: { message: 'hello' },
		});

		expect(tracing).toBeDefined();
		agentsMock.getProvider().forceFlush.mockRejectedValueOnce(new Error('flush failed'));

		await expect(
			tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } }),
		).resolves.toBeUndefined();
	});

	it('does not mask callback errors from ad-hoc spans', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-finalize-failure',
			messageId: 'message-finalize-failure',
			runId: 'run-finalize-failure',
			userId: 'user-finalize-failure',
			input: { message: 'hello' },
		});
		const callbackError = new Error('agent callback failed');

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);

		await expect(
			tracing!.withActiveSpan(
				tracing!.orchestratorRun,
				async () =>
					await withCurrentTraceSpan({ name: 'prepare_context' }, async () => {
						await Promise.resolve();
						throw callbackError;
					}),
			),
		).rejects.toBe(callbackError);
	});

	it('creates trace context when proxyConfig is provided even without env vars', async () => {
		delete process.env.LANGSMITH_API_KEY;
		delete process.env.LANGCHAIN_API_KEY;
		delete process.env.LANGSMITH_ENDPOINT;
		delete process.env.LANGCHAIN_ENDPOINT;
		delete process.env.LANGSMITH_TRACING;
		delete process.env.LANGCHAIN_TRACING_V2;

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-proxy',
			messageId: 'message-proxy',
			runId: 'run-proxy',
			userId: 'user-proxy',
			input: { message: 'proxy test' },
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				// eslint-disable-next-line @typescript-eslint/require-await
				getAuthHeaders: async () => ({ Authorization: 'Bearer proxy-token' }),
			},
		});

		expect(tracing).toBeDefined();
		expect(tracing?.messageRun).toBeDefined();
		expect(tracing?.orchestratorRun).toBeDefined();
	});

	it.each([
		[undefined, 'instance-ai'],
		[['model-training-opt-out'], 'instance-ai, model-training-opt-out'],
	])('adds proxy trace tags %j to every exported span', async (traceTags, expectedTags) => {
		await createInstanceAiTraceContext({
			threadId: 'thread-tags',
			messageId: 'message-tags',
			runId: 'run-tags',
			userId: 'user-tags',
			input: { message: 'tag test' },
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				getAuthHeaders: async () => ({ Authorization: 'Bearer proxy-token' }),
				traceTags,
			},
		});
		const transform = agentsMock.getLastTransformExportedSpan();

		const productSpan = transform?.({
			name: 'turn',
			attributes: { 'langsmith.span.tags': 'instance-ai' },
		}) as { attributes: Record<string, unknown> };
		expect(productSpan.attributes['langsmith.span.tags']).toBe(expectedTags);

		const llmSpan = transform?.({ name: 'llm', attributes: {} }) as {
			attributes: Record<string, unknown>;
		};
		expect(llmSpan.attributes['langsmith.span.tags']).toBe(
			traceTags ? 'model-training-opt-out' : undefined,
		);
	});

	it('respects diagnostics opt-out before proxy auto-enable', async () => {
		process.env.N8N_DIAGNOSTICS_ENABLED = 'false';

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-diagnostics-disabled',
			messageId: 'message-diagnostics-disabled',
			runId: 'run-diagnostics-disabled',
			userId: 'user-diagnostics-disabled',
			input: { message: 'proxy test' },
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				// eslint-disable-next-line @typescript-eslint/require-await
				getAuthHeaders: async () => ({ Authorization: 'Bearer proxy-token' }),
			},
		});

		expect(tracing).toBeUndefined();
	});

	it('creates OTel product spans when proxyConfig is provided', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-client',
			messageId: 'message-client',
			runId: 'run-client',
			userId: 'user-client',
			input: { message: 'client test' },
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				// eslint-disable-next-line @typescript-eslint/require-await
				getAuthHeaders: async () => ({ Authorization: 'Bearer proxy-token' }),
			},
		});

		expect(tracing).toBeDefined();

		const rootSpan = agentsMock.getSpans().find((span) => span.name === 'turn');
		expect(rootSpan).toBeDefined();
	});

	it('keeps product, native provider, and local tool spans in one foreground OTel trace', async () => {
		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-local-exporter',
			messageId: 'message-local-exporter',
			runId: 'run-local-exporter',
			userId: 'user-local-exporter',
			input: { message: 'Build a workflow' },
		});

		expect(tracing).toBeDefined();
		await startForegroundActor(tracing!);

		const wrappedTools = tracing!.wrapTools(
			createToolRegistry([
				[
					'workspace_write_file',
					{
						name: 'workspace_write_file',
						description: 'Write a file in the workspace.',
						handler: vi.fn(async () => await Promise.resolve({ written: true })),
					} as never,
				],
			]),
			{ agentRole: 'workflow-builder' },
		);
		const workspaceWriteFile = wrappedTools.get('workspace_write_file');
		if (!isExecutableTool(workspaceWriteFile)) {
			throw new Error('Wrapped workspace_write_file tool is not executable');
		}

		await tracing!.withActiveSpan(tracing!.orchestratorRun, async () => {
			const telemetryOrBuilder = tracing!.getTelemetry!({
				agentRole: 'orchestrator',
				functionId: 'instance-ai.orchestrator',
			});
			if ('build' in telemetryOrBuilder) {
				throw new Error('Expected foreground tracing to reuse built OTel telemetry');
			}

			type NativeSpan = {
				end(): void;
				spanContext(): { traceId: string; spanId: string };
			};
			type NativeTracer = {
				startSpan(name: string, options?: { attributes?: Record<string, unknown> }): NativeSpan;
				startActiveSpan<T>(
					name: string,
					options: { attributes?: Record<string, unknown> },
					fn: (span: NativeSpan) => Promise<T>,
				): Promise<T>;
			};
			const tracer = telemetryOrBuilder.tracer as NativeTracer;

			const providerSpan = tracer.startSpan('ai.streamText.doStream', {
				attributes: {
					'ai.operationId': 'ai.streamText.doStream',
					'langsmith.span.kind': 'llm',
				},
			});
			providerSpan.end();

			await tracer.startActiveSpan(
				'ai.toolCall',
				{
					attributes: {
						'ai.operationId': 'ai.toolCall',
						'langsmith.span.kind': 'tool',
						'ai.toolCall.name': 'workspace_write_file',
						'ai.toolCall.id': 'toolu-write-file',
					},
				},
				async (span) => {
					await workspaceWriteFile.handler(
						{ path: 'workflow.json', content: '{}' },
						{ toolCallId: 'toolu-write-file' },
					);
					span.end();
				},
			);
		});

		await tracing!.finishRun(tracing!.orchestratorRun, { outputs: { status: 'done' } });
		await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'done' } });

		const spans = agentsMock.getSpans();
		const rootSpan = spans.find((span) => span.name === 'turn');
		const orchestratorSpan = spans.find((span) => span.name === 'agent: orchestrator');
		const providerSpan = spans.find((span) => span.name === 'ai.streamText.doStream');
		const localToolSpan = spans.find((span) => span.name === 'ai.toolCall');

		expect(rootSpan).toBeDefined();
		expect(orchestratorSpan).toBeDefined();
		expect(providerSpan).toBeDefined();
		expect(localToolSpan).toBeDefined();
		expect(
			new Set(
				[rootSpan, orchestratorSpan, providerSpan, localToolSpan].map((span) => span?.traceId),
			),
		).toEqual(new Set([rootSpan?.traceId]));
		expect(orchestratorSpan?.parentSpanId).toBe(rootSpan?.id);
		expect(providerSpan?.parentSpanId).toBe(orchestratorSpan?.id);
		expect(localToolSpan?.parentSpanId).toBe(orchestratorSpan?.id);
		expect(localToolSpan?.attributes['ai.toolCall.id']).toBe('toolu-write-file');
		expect(localToolSpan?.attributes['ai.toolCall.name']).toBe('workspace_write_file');
		expect(spans.some((span) => span.name.startsWith('instance-ai.tool.'))).toBe(false);
	});

	it('returns undefined when tracing is explicitly disabled even with proxy', async () => {
		process.env.LANGCHAIN_TRACING_V2 = 'false';

		const tracing = await createInstanceAiTraceContext({
			threadId: 'thread-disabled',
			messageId: 'message-disabled',
			runId: 'run-disabled',
			userId: 'user-disabled',
			input: { message: 'disabled test' },
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				// eslint-disable-next-line @typescript-eslint/require-await
				getAuthHeaders: async () => ({ Authorization: 'Bearer proxy-token' }),
			},
		});

		expect(tracing).toBeUndefined();
	});
	describe('sandbox tracing', () => {
		const createSandboxTrace = async (threadId = 'sandbox-thread') => {
			const tracing = await createInstanceAiTraceContext({
				threadId,
				runId: 'run',
				messageId: 'message',
				userId: 'user',
				input: 'test',
			});
			if (!tracing) throw new Error('Expected a trace');
			return tracing;
		};

		it('records command metadata under the current turn without command contents', async () => {
			const first = await createSandboxTrace();
			await first.finishRun(first.rootRun);
			const second = await createSandboxTrace();
			const command = 'node -e "writeFile(payload)"';
			const executeCommand = vi.fn(
				async () =>
					await Promise.resolve({
						exitCode: 0,
						stdout: 'private file contents',
						stderr: '',
					}),
			);
			await second.withActiveSpan(
				second.rootRun,
				async () => await runInSandbox({ sandbox: { executeCommand } }, command),
			);
			const span = agentsMock.getSpans().find((entry) => entry.name === 'sandbox: execute-command');
			expect(span).toMatchObject({ parentSpanId: second.rootRun.otelSpanId, ended: true });
			expect(span?.attributes['langsmith.metadata.thread_id']).toBe('sandbox-thread');
			expect(jsonParse<Record<string, unknown>>(String(span?.attributes['gen_ai.prompt']))).toEqual(
				{
					commandBytes: Buffer.byteLength(command),
				},
			);
			expect(JSON.stringify(span)).not.toContain('private file contents');
			expect(JSON.stringify(span)).not.toContain(command);
		});

		it('records a nonzero command exit as a completed result', async () => {
			const tracing = await createSandboxTrace();
			const commandResult = { exitCode: 1, stdout: '', stderr: 'No matching entry' };
			const executeCommand = vi.fn(async () => await Promise.resolve(commandResult));
			const result = await tracing.withActiveSpan(
				tracing.rootRun,
				async () => await runInSandbox({ sandbox: { executeCommand } }, 'grep pattern file'),
			);
			expect(result).toEqual(commandResult);
			const span = agentsMock.getSpans().find((entry) => entry.name === 'sandbox: execute-command');
			expect(span).toMatchObject({ ended: true, status: { code: 1 } });
			expect(span?.attributes['langsmith.metadata.final_status']).toBe('completed');
			expect(
				jsonParse<Record<string, unknown>>(String(span?.attributes['gen_ai.completion'])),
			).toMatchObject({ exitCode: 1, stderr: 'No matching entry' });
		});

		it('records a thrown command execution error and preserves it for the caller', async () => {
			const tracing = await createSandboxTrace();
			const error = new Error('Command execution unavailable');
			const executeCommand = vi.fn(async () => await Promise.reject(error));
			await expect(
				tracing.withActiveSpan(
					tracing.rootRun,
					async () => await runInSandbox({ sandbox: { executeCommand } }, 'command'),
				),
			).rejects.toBe(error);
			const span = agentsMock.getSpans().find((entry) => entry.name === 'sandbox: execute-command');
			expect(span).toMatchObject({ ended: true, status: { code: 2 } });
			expect(span?.attributes['langsmith.metadata.final_status']).toBe('error');
		});

		it.each([
			{ status: { exitCode: 1 }, expectedError: undefined },
			{ status: { exitCode: 0, timedOut: true }, expectedError: 'Command timed out' },
			{ status: { exitCode: 0, killed: true }, expectedError: 'Command was killed' },
		])('keeps bounded diagnostics for command result %j', async ({ status, expectedError }) => {
			const key = `-----BEGIN PRIVATE KEY-----\n${'A'.repeat(2300)}\n-----END PRIVATE KEY-----`;
			const result = await sandboxCommandTraceResult({
				...status,
				stdout: 'npm error EAI_AGAIN registry.npmjs.org',
				stderr: key,
			});
			expect(result.error).toBe(expectedError);
			expect(result.outputs).toEqual(
				expect.objectContaining({
					stdout: 'npm error EAI_AGAIN registry.npmjs.org',
				}),
			);
			expect(JSON.stringify(result.outputs)).not.toContain('A'.repeat(20));
			expect(JSON.stringify(result.outputs)).not.toContain('BEGIN PRIVATE KEY');
			const long = await sandboxCommandTraceResult({
				...status,
				stdout: 'x '.repeat(3000),
				stderr: 'y '.repeat(3000),
			});
			const diagnostics = long.outputs as { stdout: string; stderr: string };
			expect(diagnostics.stdout.length).toBeLessThanOrEqual(2000);
			expect(diagnostics.stderr.length).toBeLessThanOrEqual(2000);
		});

		it.each(['privateKey', 'private_key', 'private-key'])(
			'filters %s fields in exported spans',
			(key) => {
				const value = 'opaque-test-material';
				const span = {
					attributes: { [key]: value },
					events: [
						{
							name: 'operation',
							attributes: { [key]: value, details: { [key]: value, format: 'example' } },
						},
					],
				};
				const filtered = redactLangSmithTelemetrySpan(span);
				expect(filtered).toMatchObject({
					attributes: { [key]: '[REDACTED:secret]' },
					events: [
						{
							name: 'operation',
							attributes: {
								[key]: '[REDACTED:secret]',
								details: { [key]: '[REDACTED:secret]', format: 'example' },
							},
						},
					],
				});
				expect(JSON.stringify(filtered)).not.toContain(value);
			},
		);

		it('filters status and exception fields before export', () => {
			const message = 'Could not open person@example.com.workflow.ts';
			const span = {
				attributes: {},
				status: { code: 2, message },
				events: [
					{
						name: 'exception',
						time: [1, 2],
						attributes: {
							'exception.message': message,
							'exception.stacktrace': `Error: ${message}\n at run()`,
						},
					},
				],
			};
			const filtered = redactLangSmithTelemetrySpan(span);
			expect(JSON.stringify(filtered)).not.toContain('person@example.com');
			expect(filtered).toMatchObject({
				status: { code: 2 },
				events: [{ name: 'exception', time: [1, 2] }],
			});
		});

		it('ends pending operations when their turn closes and preserves the eventual result', async () => {
			const tracing = await createSandboxTrace();
			const started = createDeferredPromise();
			const release = createDeferredPromise<number>();
			const operation = tracing.withActiveSpan(
				tracing.rootRun,
				async () =>
					await traceSandboxOperation('initialize-workspace', {}, async () => {
						started.resolve();
						return await release.promise;
					}),
			);
			await started.promise;
			await tracing.finishRun(tracing.rootRun);
			const span = agentsMock
				.getSpans()
				.find((entry) => entry.name === 'sandbox: initialize-workspace');
			expect(span).toMatchObject({ ended: true, status: { code: 2 } });
			expect(span?.attributes['langsmith.metadata.final_status']).toBe('cancelled');
			release.resolve(42);
			await expect(operation).resolves.toBe(42);
			expect(span?.attributes['langsmith.metadata.final_status']).toBe('cancelled');
		});

		it('returns batch failure before remaining writes finish', async () => {
			const tracing = await createSandboxTrace();
			const slowWrite = createDeferredPromise();
			const writeFile = vi.fn(async (path: string) => {
				if (path === 'first') throw new Error('first write failed');
				await slowWrite.promise;
			});
			const batch = tracing.withActiveSpan(
				tracing.rootRun,
				async () =>
					await writeWorkspaceFileMap(
						{ filesystem: { writeFile } },
						new Map([
							['first', 'one'],
							['second', 'two'],
						]),
					),
			);
			let rejected = false;
			const outcome = batch.catch((error: unknown) => {
				rejected = true;
				return error;
			});
			try {
				await vi.waitFor(() => expect(rejected).toBe(true));
				expect(writeFile).toHaveBeenCalledTimes(2);
				expect(await outcome).toBeInstanceOf(Error);
				const span = agentsMock.getSpans().find((entry) => entry.name === 'sandbox: write-files');
				expect(span).toMatchObject({ ended: true, status: { code: 2 } });
			} finally {
				slowWrite.resolve();
				await outcome;
			}
		});

		it('creates detached lifecycle roots despite a live ambient turn', async () => {
			const tracing = await createSandboxTrace();
			await tracing.withActiveSpan(
				tracing.rootRun,
				async () =>
					await withSandboxLifecycleTrace('sandbox-thread', 'evict-cache', {}, async () => {}, {
						detached: true,
					}),
			);
			const span = agentsMock
				.getSpans()
				.find((entry) => entry.name === 'internal: sandbox-evict-cache');
			expect(span?.parentSpanId).toBeUndefined();
			expect(span?.traceId).not.toBe(tracing.rootRun.otelTraceId);
			expect(span?.attributes['langsmith.metadata.thread_id']).toBe('sandbox-thread');
			expect(span?.attributes['langsmith.metadata.final_status']).toBe('completed');
		});

		it.each(['error', 'cancelled'])(
			'records lifecycle status %s and preserves the error',
			async (status) => {
				const error = new Error('cleanup failed');
				if (status === 'cancelled') error.name = 'AbortError';
				await expect(
					withSandboxLifecycleTrace(
						'sandbox-thread',
						'destroy',
						{},
						async () => await Promise.reject(error),
					),
				).rejects.toBe(error);
				const span = agentsMock
					.getSpans()
					.find((entry) => entry.name === 'internal: sandbox-destroy');
				expect(span?.attributes['langsmith.metadata.final_status']).toBe(status);
				expect(span).toMatchObject({ ended: true, status: { code: 2 } });
			},
		);

		it('uses supplied owner configuration for proxy lifecycle traces', async () => {
			delete process.env.LANGSMITH_API_KEY;
			const getAuthHeaders = vi.fn(
				async () => await Promise.resolve({ Authorization: 'Bearer proxy-test' }),
			);
			await withSandboxLifecycleTrace(
				'deleted-thread',
				'destroy',
				{},
				async () => {
					expect(getAuthHeaders).toHaveBeenCalledTimes(1);
					await Promise.resolve();
				},
				{
					resolveConfig: async () =>
						await Promise.resolve({
							userId: 'owner',
							proxyConfig: { apiUrl: 'https://proxy.example.com/langsmith', getAuthHeaders },
						}),
				},
			);
			const span = agentsMock
				.getSpans()
				.find((entry) => entry.name === 'internal: sandbox-destroy');
			expect(span?.attributes['langsmith.metadata.thread_id']).toBe('deleted-thread');
			expect(span?.attributes['langsmith.metadata.user_id']).toBe('owner');
			expect(getAuthHeaders).toHaveBeenCalled();
		});

		it('continues cleanup after the trace setup deadline and releases a late context', async () => {
			vi.useFakeTimers();
			try {
				const headers = createDeferredPromise<Record<string, string>>();
				const started = createDeferredPromise();
				const cleanup = vi.fn(async () => await Promise.resolve('done'));
				const operation = withSandboxLifecycleTrace('sandbox-thread', 'destroy', {}, cleanup, {
					resolveConfig: async () =>
						await Promise.resolve({
							userId: 'owner',
							proxyConfig: {
								apiUrl: 'https://proxy.example.com/langsmith',
								getAuthHeaders: async () => {
									started.resolve();
									return await headers.promise;
								},
							},
						}),
				});
				await started.promise;
				await vi.advanceTimersByTimeAsync(1000);
				await expect(operation).resolves.toBe('done');
				expect(cleanup).toHaveBeenCalledTimes(1);
				headers.resolve({});
				await vi.waitFor(() => expect(agentsMock.getProvider().shutdown).toHaveBeenCalledTimes(1));
				expect(cleanup).toHaveBeenCalledTimes(1);
			} finally {
				vi.useRealTimers();
			}
		});

		it('preserves results when trace creation or result processing fails', async () => {
			const tracing = await createSandboxTrace();
			await expect(
				tracing.withActiveSpan(
					tracing.rootRun,
					async () =>
						await traceSandboxOperation(
							'operation',
							{
								processResult: () => {
									throw new Error('format failed');
								},
							},
							async () => await Promise.resolve(42),
						),
				),
			).resolves.toBe(42);
			agentsMock.setBuildError(new Error('trace setup failed'));
			const cleanup = vi.fn(async () => await Promise.resolve(43));
			await expect(
				withSandboxLifecycleTrace('another-thread', 'destroy', {}, cleanup),
			).resolves.toBe(43);
			expect(cleanup).toHaveBeenCalledTimes(1);
		});

		it('runs operations when tracing is disabled', async () => {
			process.env.LANGSMITH_TRACING = 'false';
			const operation = vi.fn(async () => await Promise.resolve(42));
			await expect(traceSandboxOperation('write-file', {}, operation)).resolves.toBe(42);
			await expect(withSandboxLifecycleTrace('thread', 'destroy', {}, operation)).resolves.toBe(42);
			expect(operation).toHaveBeenCalledTimes(2);
			expect(agentsMock.getSpans()).toEqual([]);
		});
	});

	describe('agent build metrics', () => {
		const METRICS = ['agent_shown', 'agent_test', 'agent_build', 'agent_verification'];

		async function runAgentBuild(options: { withProxy?: boolean } = {}) {
			const tracing = await createInstanceAiTraceContext({
				threadId: 'thread-agent-build',
				messageId: 'message-agent-build',
				runId: 'run-agent-build',
				userId: 'user-agent-build',
				input: { message: 'Build a support agent' },
				...(options.withProxy
					? {
							proxyConfig: {
								apiUrl: 'https://proxy.example.com/langsmith',
								getAuthHeaders: async () =>
									await Promise.resolve({ Authorization: 'Bearer proxy-token' }),
							},
						}
					: {}),
			});
			expect(tracing).toBeDefined();
			const actorRun = await startForegroundActor(tracing!);
			const validation = createDeferredPromise<AgentValidationSummary>();
			const context = {
				tracing,
				logger: { debug: vi.fn() },
				domainContext: {
					builderDelegate: { validateAgent: vi.fn(async () => await validation.promise) },
				},
			} as unknown as OrchestrationContext;
			const provider = agentsMock.getProvider();
			let endedAtShutdown: string[] = [];
			provider.shutdown.mockImplementation(async () => {
				endedAtShutdown = agentsMock
					.getSpans()
					.filter((span) => span.ended)
					.map((span) => span.name);
				await Promise.resolve();
			});

			// Tool calls run inside the orchestrator span.
			await tracing!.withActiveSpan(actorRun, async () => {
				recordAgentSelected(context, 'agent-1', { created: true });
				recordAgentBuilderToolResult(context, 'agent-1', {
					toolName: 'agent_builder_patch_config',
					isError: false,
					configMutated: true,
				});
				recordAgentBuilderToolResult(context, 'agent-1', {
					toolName: AGENT_BUILDER_TEST_TOOL_NAME,
					isError: false,
					output: { status: 'completed' },
					configMutated: false,
				});
				await Promise.resolve();
			});

			// The service order at the end of a run: finalize the orchestrator span,
			// then finish the message trace.
			await tracing!.finishRun(tracing!.actorRun, { outputs: { status: 'completed' } });
			await tracing!.finishRun(tracing!.rootRun, { outputs: { status: 'completed' } });
			// The Publish validation settles after both spans finished.
			validation.resolve({ valid: true, issueCodes: [], issueCount: 0, capabilityCount: 1 });
			await vi.waitFor(() => expect(provider.shutdown).toHaveBeenCalledTimes(1));

			return { actorRun, endedAtShutdown: () => endedAtShutdown };
		}

		it.each([{ withProxy: false }, { withProxy: true }])(
			'exports every metric under the orchestrator run before the trace shuts down (proxy: $withProxy)',
			async ({ withProxy }) => {
				const { actorRun, endedAtShutdown } = await runAgentBuild({ withProxy });

				const spans = agentsMock.getSpans();
				for (const name of METRICS) {
					const span = spans.find((candidate) => candidate.name === name);
					expect(span, name).toBeDefined();
					expect({ name, traceId: span?.traceId, parent: span?.parentSpanId }).toEqual({
						name,
						traceId: actorRun.otelTraceId,
						parent: actorRun.otelSpanId,
					});
					expect(span?.attributes).toHaveProperty('langsmith.metadata.success', true);
					expect(span?.attributes).toHaveProperty(
						'langsmith.metadata.thread_id',
						'thread-agent-build',
					);
				}
				expect(endedAtShutdown()).toEqual(expect.arrayContaining(METRICS));
			},
		);
	});
});

describe('submitLangsmithUserFeedback', () => {
	const originalLangSmithApiKey = process.env.LANGSMITH_API_KEY;
	const originalLangSmithTracing = process.env.LANGSMITH_TRACING;
	const originalLangChainTracingV2 = process.env.LANGCHAIN_TRACING_V2;
	const originalDiagnosticsEnabled = process.env.N8N_DIAGNOSTICS_ENABLED;

	beforeEach(() => {
		langsmithMock.reset();
		agentsMock.reset();
		process.env.LANGSMITH_API_KEY = 'test-key';
		delete process.env.LANGSMITH_TRACING;
		delete process.env.LANGCHAIN_TRACING_V2;
		delete process.env.N8N_DIAGNOSTICS_ENABLED;
	});

	afterAll(() => {
		process.env.LANGSMITH_API_KEY = originalLangSmithApiKey;
		if (originalLangSmithTracing === undefined) {
			delete process.env.LANGSMITH_TRACING;
		} else {
			process.env.LANGSMITH_TRACING = originalLangSmithTracing;
		}
		if (originalLangChainTracingV2 === undefined) {
			delete process.env.LANGCHAIN_TRACING_V2;
		} else {
			process.env.LANGCHAIN_TRACING_V2 = originalLangChainTracingV2;
		}
		if (originalDiagnosticsEnabled === undefined) {
			delete process.env.N8N_DIAGNOSTICS_ENABLED;
		} else {
			process.env.N8N_DIAGNOSTICS_ENABLED = originalDiagnosticsEnabled;
		}
	});

	it('calls Client.createFeedback with the full payload', async () => {
		const submitted = await submitLangsmithUserFeedback({
			langsmithRunId: 'ls-run-1',
			langsmithTraceId: 'ls-trace-1',
			key: 'user_score',
			score: 1,
			value: 'up',
			comment: 'nice',
			feedbackId: 'fb-1',
			sourceInfo: { thread_id: 'thread-1' },
		});

		expect(submitted).toBe(true);
		const calls = langsmithMock.getCreateFeedbackCalls();
		expect(calls).toHaveLength(1);
		expect(calls[0]).toMatchObject({
			runId: 'ls-run-1',
			key: 'user_score',
			options: {
				score: 1,
				value: 'up',
				comment: 'nice',
				feedbackId: 'fb-1',
				sourceInfo: { thread_id: 'thread-1' },
				feedbackSourceType: 'api',
			},
		});
	});

	it('redacts PII from the feedback comment', async () => {
		await submitLangsmithUserFeedback({
			langsmithRunId: 'ls-run-1',
			langsmithTraceId: 'ls-trace-1',
			key: 'user_score',
			score: 0,
			comment: 'It saved my birthday 12.04.1990 wrong, mail me at jane@example.com',
		});

		expect(langsmithMock.getCreateFeedbackCalls()[0]?.options).toMatchObject({
			comment: 'It saved my birthday [REDACTED:date] wrong, mail me at [REDACTED:email]',
		});
	});

	it('returns false and does not hit the network when tracing is disabled', async () => {
		delete process.env.LANGSMITH_API_KEY;
		process.env.LANGCHAIN_TRACING_V2 = 'false';

		const submitted = await submitLangsmithUserFeedback({
			langsmithRunId: 'ls-run-2',
			langsmithTraceId: 'ls-trace-2',
			key: 'user_score',
			score: 0,
		});

		expect(submitted).toBe(false);
		expect(langsmithMock.getCreateFeedbackCalls()).toHaveLength(0);
	});

	it('routes through the proxy client when proxyConfig is provided', async () => {
		const getAuthHeaders = vi.fn().mockResolvedValue({ Authorization: 'Bearer token' });
		await submitLangsmithUserFeedback({
			langsmithRunId: 'ls-run-3',
			langsmithTraceId: 'ls-trace-3',
			key: 'user_score',
			score: 1,
			proxyConfig: {
				apiUrl: 'https://proxy.example.com/langsmith',
				getAuthHeaders,
			},
		});

		const calls = langsmithMock.getCreateFeedbackCalls();
		expect(calls).toHaveLength(1);
		expect(calls[0].clientApiUrl).toBe('https://proxy.example.com/langsmith');
		expect(getAuthHeaders).toHaveBeenCalled();
	});
});
