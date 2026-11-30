import type { ExecutionSecurityContext } from 'n8n-workflow';

import {
	LivePushRedactionHook,
	REDACTED_STREAM_PLACEHOLDER,
	type ExecutionPushHookContextV2,
} from '../live-push-redaction-hook';

function makeContext(overrides?: Partial<ExecutionPushHookContextV2>): ExecutionPushHookContextV2 {
	const securityContext: ExecutionSecurityContext = Object.freeze({
		actor: Object.freeze({ kind: 'user', id: 'exec-owner' }),
		authMethod: 'session',
		projectId: 'proj-1',
		redactionFloor: Object.freeze({
			version: 2,
			production: true,
			manual: true,
			source: 'instance',
		}),
		trustSource: 'cp-sts',
	});

	return {
		executionId: 'exec-1',
		workflowId: 'wf-1',
		mode: 'manual',
		securityContext,
		viewerUserId: 'viewer-1',
		...overrides,
	};
}

describe('LivePushRedactionHook (ExecutionPushHooksV2)', () => {
	it('redacts nodeExecuteAfter payloads when viewer lacks reveal permission', async () => {
		const hook = new LivePushRedactionHook();
		hook.setRevealChecker(async () => false);

		const result = await hook.onBeforeNodeAfterPush(makeContext(), {
			nodeName: 'HTTP Request',
			executionId: 'exec-1',
			data: {
				startTime: 1000,
				executionTime: 42,
				executionStatus: 'success',
				data: { main: [[{ json: { ssn: '123-45-6789' } }]] },
			},
		});

		expect(result.data).toEqual({
			redacted: true,
			startTime: 1000,
			executionTime: 42,
			executionStatus: 'success',
		});
	});

	it('fails closed when viewer reveal permission check throws', async () => {
		const hook = new LivePushRedactionHook();
		hook.setRevealChecker(async () => {
			throw new Error('RBAC lookup unavailable');
		});

		const result = await hook.onBeforeStreamChunkPush(makeContext(), {
			nodeName: 'AI Agent',
			executionId: 'exec-1',
			content: 'Customer secret token is xyz',
		});

		expect(result.content).toBe(REDACTED_STREAM_PLACEHOLDER);
		expect(result.metadata).toEqual({ redacted: true });
	});

	it('allows unredacted push only when viewerUserId has explicit reveal permission', async () => {
		const hook = new LivePushRedactionHook();
		const checker = vi.fn(async ({ viewerUserId }) => viewerUserId === 'auditor-9');
		hook.setRevealChecker(checker);

		const payload = {
			nodeName: 'AI Agent',
			executionId: 'exec-1',
			content: 'Sensitive stream chunk',
		};

		const result = await hook.onBeforeStreamChunkPush(
			makeContext({ viewerUserId: 'auditor-9' }),
			payload,
		);

		expect(checker).toHaveBeenCalledWith({
			viewerUserId: 'auditor-9',
			workflowId: 'wf-1',
			projectId: 'proj-1',
		});
		expect(result).toBe(payload);
	});

	it('passes through when redactionFloor is disabled for the execution mode', async () => {
		const hook = new LivePushRedactionHook();
		const ctx = makeContext({
			mode: 'manual',
			securityContext: {
				actor: { kind: 'user', id: 'exec-owner' },
				authMethod: 'session',
				projectId: 'proj-1',
				redactionFloor: {
					version: 2,
					production: true,
					manual: false,
					source: 'workflow',
				},
				trustSource: 'local',
			},
		});

		const payload = {
			nodeName: 'Set',
			executionId: 'exec-1',
			data: { data: { main: [[{ json: { hello: 'world' } }]] } },
		};

		expect(await hook.onBeforeNodeAfterPush(ctx, payload)).toBe(payload);
	});

	it('fails closed on partial redactionFloor, sanitizes metadata, strips extra fields, and handles null data', async () => {
		const hook = new LivePushRedactionHook();
		const partialCtx = makeContext({
			mode: 'webhook',
			securityContext: {
				...makeContext().securityContext,
				redactionFloor: { version: 2, source: 'instance' },
			} as unknown as ExecutionSecurityContext,
		});

		const chunk = await hook.onBeforeStreamChunkPush(partialCtx, {
			nodeName: 'Agent',
			executionId: 'exec-1',
			content: 'secret',
			delta: 'extra-secret',
		} as unknown as { nodeName: string; executionId: string; content: string });
		expect(chunk.content).toBe(REDACTED_STREAM_PLACEHOLDER);
		expect(JSON.stringify(chunk)).not.toContain('extra-secret');

		const nodeRes = await hook.onBeforeNodeAfterPush(makeContext(), {
			nodeName: 'Node',
			executionId: 'exec-1',
			data: {
				executionStatus: 'Bearer leaked-status',
				authorization: 'Bearer secret',
			},
			rawSecret: 'leaked-top-level',
		} as unknown as { nodeName: string; executionId: string; data: Record<string, unknown> });
		expect(JSON.stringify(nodeRes)).not.toContain('leaked-status');
		expect(JSON.stringify(nodeRes)).not.toContain('leaked-top-level');

		const nullDataRes = await hook.onBeforeNodeAfterPush(makeContext(), {
			nodeName: 'Node',
			executionId: 'exec-1',
			data: null as unknown as Record<string, unknown>,
		});
		expect(nullDataRes.data).toEqual({ redacted: true });
	});
});
