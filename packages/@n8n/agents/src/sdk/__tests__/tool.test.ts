import type { Mock } from 'vitest';
import { z } from 'zod/v3';
import { z as z4 } from 'zod';

import type { BuiltTelemetry, BuiltTool, InterruptibleToolContext, ToolContext } from '../../types';
import { Tool, wrapToolForApproval } from '../tool';

describe('Tool builder — .untrustedOutput()', () => {
	it('preserves the output trust declaration through approval wrapping', () => {
		const tool = new Tool('read_external')
			.description('Read external data')
			.input(z.object({}))
			.handler(async () => await Promise.resolve({ ok: true }))
			.untrustedOutput()
			.requireApproval()
			.build();

		expect(tool.outputTrust).toBe('untrusted');
	});
});

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

function makeBuiltTool(overrides: Partial<BuiltTool> = {}): BuiltTool {
	return {
		name: 'testTool',
		description: 'A test tool',
		inputSchema: z.object({ id: z.string() }),
		handler: async (input) => {
			return await Promise.resolve({ result: (input as { id: string }).id });
		},
		...overrides,
	};
}

function makeCtx(resumeData?: unknown): { ctx: InterruptibleToolContext; suspendMock: Mock } {
	const suspendMock = vi.fn().mockImplementation(async (payload: unknown) => {
		return await Promise.resolve({ __suspended: true, payload });
	});
	const ctx: InterruptibleToolContext = {
		suspend: suspendMock as unknown as InterruptibleToolContext['suspend'],
		resumeData,
	};
	return { ctx, suspendMock };
}

// ---------------------------------------------------------------------------
// Tool builder — .requireApproval()
// ---------------------------------------------------------------------------

describe('Tool builder — .requireApproval()', () => {
	it('build() returns a tool with suspendSchema and resumeSchema when .requireApproval() is set', () => {
		const tool = new Tool('delete')
			.description('Delete a record')
			.input(z.object({ id: z.string() }))
			.requireApproval()
			.handler(async ({ id }) => {
				return await Promise.resolve({ deleted: id });
			})
			.build();

		expect(tool.suspendSchema).toBeDefined();
		expect(tool.resumeSchema).toBeDefined();
		expect(tool.approval?.required).toBe(true);
	});

	it('build() throws when .requireApproval() is combined with .suspend()/.resume()', () => {
		expect(() => {
			new Tool('delete')
				.description('Delete a record')
				.input(z.object({ id: z.string() }))
				.requireApproval()
				.suspend(z.object({ msg: z.string() }))
				.resume(z.object({ ok: z.boolean() }))
				.handler(async (_input, _ctx) => {
					return await Promise.resolve({});
				})
				.build();
		}).toThrow('cannot use both approval');
	});
});

// ---------------------------------------------------------------------------
// Tool builder — .needsApprovalFn()
// ---------------------------------------------------------------------------

describe('Tool builder — .needsApprovalFn()', () => {
	it('build() returns a tool with suspendSchema and resumeSchema when .needsApprovalFn() is set', () => {
		const tool = new Tool('query')
			.description('Run a query')
			.input(z.object({ id: z.string() }))
			.needsApprovalFn(async (args) => {
				return await Promise.resolve((args as { id: string }).id === 'secret');
			})
			.handler(async ({ id }) => {
				return await Promise.resolve({ result: id });
			})
			.build();

		expect(tool.suspendSchema).toBeDefined();
		expect(tool.resumeSchema).toBeDefined();
		expect(tool.approval?.required).toBe(false);
	});

	it('build() throws when .needsApprovalFn() is combined with .suspend()/.resume()', () => {
		expect(() => {
			new Tool('query')
				.description('Run a query')
				.input(z.object({ id: z.string() }))
				.needsApprovalFn(async () => {
					return await Promise.resolve(true);
				})
				.suspend(z.object({ msg: z.string() }))
				.resume(z.object({ ok: z.boolean() }))
				.handler(async (_input, _ctx) => {
					return await Promise.resolve({});
				})
				.build();
		}).toThrow('cannot use both approval');
	});
});

// ---------------------------------------------------------------------------
// Tool builder — without approval
// ---------------------------------------------------------------------------

describe('Tool builder — without approval', () => {
	it('build() returns a normal tool (no suspendSchema) when neither .requireApproval() nor .needsApprovalFn() is set', () => {
		const tool = new Tool('fetch')
			.description('Fetch data')
			.input(z.object({ id: z.string() }))
			.handler(async ({ id }) => {
				return await Promise.resolve({ data: id });
			})
			.build();

		expect(tool.suspendSchema).toBeUndefined();
		expect(tool.resumeSchema).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// Tool builder — .systemInstruction()
// ---------------------------------------------------------------------------

describe('Tool builder — .systemInstruction()', () => {
	it('build() carries the systemInstruction onto the BuiltTool', () => {
		const tool = new Tool('fetch')
			.description('Fetch data')
			.systemInstruction('Always fetch with the cache disabled.')
			.input(z.object({ id: z.string() }))
			.handler(async ({ id }) => {
				return await Promise.resolve({ data: id });
			})
			.build();

		expect(tool.systemInstruction).toBe('Always fetch with the cache disabled.');
	});

	it('build() leaves systemInstruction undefined when not set', () => {
		const tool = new Tool('fetch')
			.description('Fetch data')
			.input(z.object({ id: z.string() }))
			.handler(async ({ id }) => {
				return await Promise.resolve({ data: id });
			})
			.build();

		expect(tool.systemInstruction).toBeUndefined();
	});
});

// ---------------------------------------------------------------------------
// wrapToolForApproval — requireApproval: true
// ---------------------------------------------------------------------------

describe('wrapToolForApproval — requireApproval: true', () => {
	it.each([
		{ approved: true },
		{ approved: true, scope: 'once' },
		{ approved: false, scope: 'session' },
	])('passes the decision to the host without skipping the gate: %j', async (decision) => {
		const handler = vi.fn().mockResolvedValue('done');
		const wrapped = wrapToolForApproval(makeBuiltTool({ handler }), { requireApproval: true });
		const { ctx, suspendMock } = makeCtx(decision);
		const onDecision = vi.fn().mockResolvedValue(undefined);
		ctx.approvalContext = { approvedKeys: new Set(), onDecision };

		await wrapped.handler!({ id: '1' }, ctx);
		expect(onDecision).toHaveBeenCalledWith('["tool","testTool"]', decision);
		expect(handler).toHaveBeenCalledTimes(decision.approved ? 1 : 0);
		ctx.resumeData = undefined;
		await wrapped.handler!({ id: '2' }, ctx);
		expect(suspendMock).toHaveBeenCalledWith(
			expect.objectContaining({ supportsSessionApproval: true }),
			expect.anything(),
		);
	});

	it('requires a fresh decision when session approvals are disabled', async () => {
		const handler = vi.fn();
		const wrapped = wrapToolForApproval(makeBuiltTool({ handler }), {
			requireApproval: true,
			allowSessionApproval: false,
			approvalNotice: 'Another reviewer must approve after you.',
		});
		const { ctx, suspendMock } = makeCtx();
		ctx.approvalDescription = 'Update the record.';
		ctx.approvalContext = { approvedKeys: new Set(['["tool","testTool"]']), onDecision: vi.fn() };
		await wrapped.handler!({ id: '1' }, ctx);
		expect(suspendMock).toHaveBeenCalledWith(
			expect.objectContaining({
				description: 'Update the record.\n\nAnother reviewer must approve after you.',
			}),
			expect.anything(),
		);
		expect(suspendMock.mock.calls[0][0].supportsSessionApproval).not.toBe(true);
		expect(handler).not.toHaveBeenCalled();
		ctx.resumeData = { approved: true, scope: 'session' };
		await expect(wrapped.handler!({ id: '1' }, ctx)).rejects.toThrow(
			'Session approvals are not available',
		);
		expect(ctx.approvalContext.onDecision).not.toHaveBeenCalled();
		ctx.resumeData = { approved: true, scope: 'once' };
		await wrapped.handler!({ id: '1' }, ctx);
		expect(handler).toHaveBeenCalledWith(
			{ id: '1' },
			expect.objectContaining({ approvalDescription: 'Update the record.' }),
		);
	});

	it.each(['save fails', 'run is canceled'])(
		'does not execute the tool when the %s',
		async (reason) => {
			const handler = vi.fn();
			const wrapped = wrapToolForApproval(makeBuiltTool({ handler }), { requireApproval: true });
			const { ctx } = makeCtx({ approved: true, scope: 'session' });
			const controller = new AbortController();
			ctx.abortSignal = controller.signal;
			ctx.approvalContext = {
				approvedKeys: new Set(),
				onDecision: async () => {
					if (reason === 'save fails') throw new Error(reason);
					controller.abort(new Error(reason));
				},
			};
			await expect(wrapped.handler!({ id: '1' }, ctx)).rejects.toThrow(reason);
			expect(handler).not.toHaveBeenCalled();
		},
	);

	it.each(['session', 'invalid'])(
		'rejects invalid scope or session scope without host approval context: %s',
		async (scope) => {
			const handler = vi.fn();
			const wrapped = wrapToolForApproval(makeBuiltTool({ handler }), { requireApproval: true });
			const { ctx } = makeCtx({ approved: true, scope });
			await expect(wrapped.handler!({ id: '1' }, ctx)).rejects.toThrow();
			expect(handler).not.toHaveBeenCalled();
		},
	);

	it('suspends on first call when requireApproval is true', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx, suspendMock } = makeCtx(); // resumeData = undefined → first call

		await wrapped.handler!({ id: '1' }, ctx);

		expect(suspendMock).toHaveBeenCalledWith(
			{ type: 'approval', toolName: 'testTool', args: { id: '1' } },
			expect.objectContaining({ resumeSchema: expect.anything() }),
		);
	});

	it('prepares approval display arguments without changing execution input', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = {
			...wrapToolForApproval(baseTool, { requireApproval: true }),
			metadata: { displayName: 'Display test tool' },
		};
		const { ctx, suspendMock } = makeCtx();
		const getDisplayArgs = vi.fn().mockReturnValue({ id: '[REDACTED]' });
		ctx.approvalContext = { approvedKeys: new Set(), onDecision: vi.fn(), getDisplayArgs };

		await wrapped.handler!({ id: '1' }, ctx);

		expect(getDisplayArgs).toHaveBeenCalledWith('testTool', { id: '1' });
		expect(suspendMock).toHaveBeenCalledWith(
			{
				type: 'approval',
				toolName: 'testTool',
				displayName: 'Display test tool',
				supportsSessionApproval: true,
				args: { id: '[REDACTED]' },
			},
			expect.objectContaining({ resumeSchema: expect.anything() }),
		);
		ctx.suspendPayload = suspendMock.mock.calls[0][0];
		ctx.resumeData = { approved: true };
		expect(await wrapped.handler!({ id: '1' }, ctx)).toEqual({ result: '1' });
	});

	it('executes original handler when approved on resume', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx } = makeCtx({ approved: true });

		const result = await wrapped.handler!({ id: 'abc' }, ctx);

		expect(result).toEqual({ result: 'abc' });
	});

	it('returns declined message when not approved on resume', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx } = makeCtx({ approved: false });

		const result = await wrapped.handler!({ id: 'abc' }, ctx);

		expect(result).toEqual({ declined: true, message: 'Tool "testTool" was not approved' });
	});

	it('adds the reason of a decline to the message', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx } = makeCtx({ approved: false, reason: 'nobody can approve it here' });

		const result = await wrapped.handler!({ id: 'abc' }, ctx);

		expect(result).toEqual({
			declined: true,
			message: 'Tool "testTool" was not approved: nobody can approve it here',
		});
	});

	it("resumes an inner suspension when its approval payload matches the wrapper's payload", async () => {
		const approvalPayload = {
			type: 'approval',
			toolName: 'testTool',
			args: { id: 'parent-call' },
		};
		const continuation = { childRunId: 'child-run-1' };
		const originalHandler = vi.fn(async (_input, ctx) => {
			const interruptCtx = ctx as InterruptibleToolContext;
			if (interruptCtx.continuation === undefined) {
				return await interruptCtx.suspend(approvalPayload, { continuation });
			}
			return { resumedWith: interruptCtx.resumeData };
		});
		const wrapped = wrapToolForApproval(
			makeBuiltTool({
				suspendSchema: z.unknown(),
				resumeSchema: z.unknown(),
				handler: originalHandler,
			}),
			{ requireApproval: true },
		);
		const initialCall = makeCtx();
		await wrapped.handler!({ id: 'parent-call' }, initialCall.ctx);
		const [, outerSuspendOptions] = initialCall.suspendMock.mock.calls[0] ?? [];
		const outerApproval = makeCtx({ approved: true });
		outerApproval.ctx.suspendPayload = approvalPayload;
		outerApproval.ctx.continuation = outerSuspendOptions?.continuation;
		await wrapped.handler!({ id: 'parent-call' }, outerApproval.ctx);

		const innerApproval = makeCtx({ approved: true, scope: 'session' });
		innerApproval.ctx.suspendPayload = approvalPayload;
		innerApproval.ctx.continuation = continuation;
		const onDecision = vi.fn();
		innerApproval.ctx.approvalContext = { approvedKeys: new Set(), onDecision };
		const result = await wrapped.handler!({ id: 'parent-call' }, innerApproval.ctx);

		expect(innerApproval.suspendMock).not.toHaveBeenCalled();
		expect(result).toEqual({ resumedWith: { approved: true, scope: 'session' } });
		expect(onDecision).not.toHaveBeenCalled();
	});

	it('does not run inner cancellation cleanup when the outer approval is cancelled', async () => {
		const onCancellation = vi.fn<NonNullable<BuiltTool['onCancellation']>>();
		const wrapped = wrapToolForApproval(makeBuiltTool({ onCancellation }), {
			requireApproval: true,
		});
		const { ctx, suspendMock } = makeCtx();

		await wrapped.handler!({ id: 'parent-call' }, ctx);
		const [suspendPayload, suspendOptions] = suspendMock.mock.calls[0] ?? [];
		await wrapped.onCancellation?.(
			{ id: 'parent-call' },
			{
				cancellation: { message: 'cancelled' },
				suspendPayload,
				continuation: suspendOptions?.continuation,
			},
		);

		expect(onCancellation).not.toHaveBeenCalled();
	});
});

// ---------------------------------------------------------------------------
// wrapToolForApproval — needsApprovalFn
// ---------------------------------------------------------------------------

describe('wrapToolForApproval — needsApprovalFn', () => {
	it('does not suspend when needsApprovalFn returns false', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, {
			needsApprovalFn: async () => {
				return await Promise.resolve(false);
			},
		});
		const { ctx, suspendMock } = makeCtx(); // resumeData = undefined

		const result = await wrapped.handler!({ id: 'safe' }, ctx);

		expect(suspendMock).not.toHaveBeenCalled();
		expect(result).toEqual({ result: 'safe' });
	});

	it('suspends when needsApprovalFn returns true', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, {
			needsApprovalFn: async (args) => {
				return await Promise.resolve((args as { id: string }).id === 'secret');
			},
		});
		const { ctx, suspendMock } = makeCtx(); // resumeData = undefined

		await wrapped.handler!({ id: 'secret' }, ctx);

		expect(suspendMock).toHaveBeenCalledWith(
			{ type: 'approval', toolName: 'testTool', args: { id: 'secret' } },
			expect.objectContaining({ resumeSchema: expect.anything() }),
		);
	});

	it('does not suspend when needsApprovalFn returns false for non-matching args', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, {
			needsApprovalFn: async (args) => {
				return await Promise.resolve((args as { id: string }).id === 'secret');
			},
		});
		const { ctx, suspendMock } = makeCtx();

		const result = await wrapped.handler!({ id: 'public' }, ctx);

		expect(suspendMock).not.toHaveBeenCalled();
		expect(result).toEqual({ result: 'public' });
	});

	it('emits tool execution start with the original structured args when approval is not needed', async () => {
		const baseTool = makeBuiltTool({
			inputSchema: z.object({
				id: z.string(),
				password: z.string(),
				nested: z.object({ apiKey: z.string() }),
			}),
		});
		const wrapped = wrapToolForApproval(baseTool, {
			needsApprovalFn: async () => await Promise.resolve(false),
		});
		const { ctx } = makeCtx();
		const emitEvent = vi.fn();
		ctx.toolCallId = 'tool-call-1';
		ctx.emitEvent = emitEvent;
		const input = {
			id: 'public',
			password: 'plain-secret-password',
			nested: { apiKey: 'secret-api-key' },
		};

		await wrapped.handler!(input, ctx);

		expect(emitEvent).toHaveBeenCalledWith({
			type: 'tool_execution_start',
			toolCallId: 'tool-call-1',
			toolName: 'testTool',
			args: input,
		});
	});
});

// ---------------------------------------------------------------------------
// wrapToolForApproval — config: { requireApproval: true }
// ---------------------------------------------------------------------------

describe('wrapToolForApproval — config: { requireApproval: true }', () => {
	it('always suspends regardless of original tool settings', async () => {
		const baseTool = makeBuiltTool();
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx, suspendMock } = makeCtx(); // resumeData = undefined

		await wrapped.handler!({ id: 'any-id' }, ctx);

		expect(suspendMock).toHaveBeenCalledWith(
			{ type: 'approval', toolName: 'testTool', args: { id: 'any-id' } },
			expect.objectContaining({ resumeSchema: expect.anything() }),
		);
	});
});

// ---------------------------------------------------------------------------
// wrapToolForApproval — telemetry propagation
// ---------------------------------------------------------------------------

describe('wrapToolForApproval — telemetry propagation', () => {
	const fakeTelemetry: BuiltTelemetry = {
		enabled: true,
		functionId: 'parent-agent',
		recordInputs: true,
		recordOutputs: true,
		integrations: [],
		tracer: { startSpan: vi.fn() },
	};

	it('forwards parentTelemetry to the original handler when approval is not needed', async () => {
		let capturedCtx: ToolContext | undefined;
		const baseTool = makeBuiltTool({
			handler: async (_input, ctx) => {
				capturedCtx = ctx as ToolContext;
				return await Promise.resolve({ result: 'ok' });
			},
		});
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: false });
		const { ctx } = makeCtx(); // no resumeData
		ctx.parentTelemetry = fakeTelemetry;

		await wrapped.handler!({ id: 'test' }, ctx);

		expect(capturedCtx).toBeDefined();
		expect(capturedCtx!.parentTelemetry).toBe(fakeTelemetry);
	});

	it('forwards parentTelemetry to the original handler after approval', async () => {
		let capturedCtx: ToolContext | undefined;
		const baseTool = makeBuiltTool({
			handler: async (_input, ctx) => {
				capturedCtx = ctx as ToolContext;
				return await Promise.resolve({ result: 'ok' });
			},
		});
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx } = makeCtx({ approved: true }); // resumeData = approved
		ctx.parentTelemetry = fakeTelemetry;

		await wrapped.handler!({ id: 'test' }, ctx);

		expect(capturedCtx).toBeDefined();
		expect(capturedCtx!.parentTelemetry).toBe(fakeTelemetry);
	});

	it('forwards the full ToolContext to the original handler after approval', async () => {
		let capturedCtx: ToolContext | undefined;
		const baseTool = makeBuiltTool({
			handler: async (_input, ctx) => {
				capturedCtx = ctx as ToolContext;
				return await Promise.resolve({ result: 'ok' });
			},
		});
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: true });
		const { ctx } = makeCtx({ approved: true });
		const abortController = new AbortController();
		const emitEvent = vi.fn();
		ctx.parentTelemetry = fakeTelemetry;
		ctx.runId = 'parent-run-1';
		ctx.toolCallId = 'tool-call-1';
		ctx.persistence = { resourceId: 'resource-1', threadId: 'thread-1' };
		ctx.emitEvent = emitEvent;
		ctx.abortSignal = abortController.signal;

		await wrapped.handler!({ id: 'test' }, ctx);

		expect(capturedCtx).toEqual({
			runId: 'parent-run-1',
			toolCallId: 'tool-call-1',
			persistence: { resourceId: 'resource-1', threadId: 'thread-1' },
			parentTelemetry: fakeTelemetry,
			emitEvent,
			abortSignal: abortController.signal,
			suspend: ctx.suspend,
			resumeData: { approved: true },
		});
	});

	it('forwards the full ToolContext when approval is not needed', async () => {
		let capturedCtx: ToolContext | undefined;
		const baseTool = makeBuiltTool({
			handler: async (_input, ctx) => {
				capturedCtx = ctx as ToolContext;
				return await Promise.resolve({ result: 'ok' });
			},
		});
		const wrapped = wrapToolForApproval(baseTool, { requireApproval: false });
		const { ctx } = makeCtx();
		ctx.runId = 'parent-run-2';
		ctx.toolCallId = 'tool-call-2';

		await wrapped.handler!({ id: 'test' }, ctx);

		expect(capturedCtx?.runId).toBe('parent-run-2');
		expect(capturedCtx?.toolCallId).toBe('tool-call-2');
	});
});

describe('wrapToolForApproval with zod 4 interrupt schemas', () => {
	it('accepts the tool payload and the approval payload', () => {
		const tool = new Tool('ask')
			.description('Ask the user')
			.input(z4.object({ question: z4.string() }))
			.suspend(z4.object({ question: z4.string() }))
			.resume(z4.object({ answer: z4.string() }))
			.handler(async ({ question }) => await Promise.resolve(question))
			.build();

		const wrapped = wrapToolForApproval(tool, { requireApproval: true });
		const suspendSchema = wrapped.suspendSchema as z4.ZodType;
		const resumeSchema = wrapped.resumeSchema as z4.ZodType;

		expect(suspendSchema.safeParse({ question: 'Why?' }).success).toBe(true);
		expect(suspendSchema.safeParse({ type: 'approval', toolName: 'ask', args: {} }).success).toBe(
			true,
		);
		expect(suspendSchema.safeParse({ type: 'other' }).success).toBe(false);
		expect(resumeSchema.safeParse({ answer: 'Because' }).success).toBe(true);
		expect(resumeSchema.safeParse({ approved: true }).success).toBe(true);
	});
});
