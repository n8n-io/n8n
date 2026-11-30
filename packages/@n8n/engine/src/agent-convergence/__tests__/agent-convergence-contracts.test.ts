import { describe, expect, it } from 'vitest';

import {
	AgentRoundLedger,
	InMemoryExecutionSignalInbox,
	actionTargetSchema,
	blobRefSchema,
	executionSecurityContextSchema,
	spawnedActionDeclarationSchema,
	toBoundedPayload,
	type BlobOffloader,
	type BlobRef,
	type ExecutionSecurityContext,
} from '../index';
import { isAgentStepConfig } from '../../graph';

const baseSecurityContext: ExecutionSecurityContext = {
	actor: { kind: 'user', id: 'user-1', tenantId: 'tenant-1' },
	authMethod: 'session',
	projectId: 'proj-1',
	redactionFloor: { policyId: 'default-redaction', version: '1.0.0' },
	trustSource: 'cp-sts',
};

const sampleBlobRef: BlobRef = {
	uri: 'abs://exec-1/round-0.json',
	sha256: 'abc123',
	bytes: 512,
	contentType: 'application/json',
	expiresAt: '2026-12-06T00:00:00.000Z',
	redacted: true,
};

describe('agent-convergence engine contracts', () => {
	it('validates ExecutionSecurityContext and BlobRef with locked fields', () => {
		expect(executionSecurityContextSchema.parse(baseSecurityContext)).toEqual(baseSecurityContext);
		expect(blobRefSchema.parse(sampleBlobRef)).toEqual(sampleBlobRef);
		expect(blobRefSchema.safeParse({ ...sampleBlobRef, redacted: false }).success).toBe(false);
	});

	it('bounds payloads inline below limit and offloads to BlobRef above limit', async () => {
		const offloader: BlobOffloader = {
			offload: async (payload, contentType) => ({
				uri: 'abs://exec-1/offloaded.json',
				sha256: 'sha-offloaded',
				bytes: Buffer.byteLength(payload, 'utf8'),
				contentType,
				expiresAt: '2026-12-06T00:00:00.000Z',
				redacted: true,
			}),
		};

		const small = await toBoundedPayload({ text: 'ok' }, 64, offloader);
		expect(small.kind).toBe('inline');
		if (small.kind === 'inline') {
			expect(small.redacted).toBe(true);
			expect(small.value).toEqual({ text: 'ok' });
		}

		const large = await toBoundedPayload({ text: 'x'.repeat(200) }, 64, offloader);
		expect(large.kind).toBe('blob_ref');
		if (large.kind === 'blob_ref') {
			expect(large.ref.redacted).toBe(true);
			expect(large.ref.bytes).toBeGreaterThan(64);
		}
	});

	it('validates tagged-union ActionTarget for attached, tool, and sub-agent targets', () => {
		const targets = [
			{ kind: 'attached', nodeId: 'node-tool-1', connectionType: 'ai_tool' },
			{ kind: 'tool', toolName: 'search_docs', backend: 'mcp', toolCallId: 'tc-1' },
			{ kind: 'sub-agent', agentId: 'agent-child', projectId: 'proj-2', toolCallId: 'tc-2' },
		] as const;

		for (const target of targets) {
			expect(actionTargetSchema.parse(target)).toEqual(target);
			expect(
				spawnedActionDeclarationSchema.parse({
					actionId: `act-${target.kind}`,
					round: 0,
					target,
					input: { kind: 'inline', value: { q: 'n8n' }, bytes: 11, redacted: true },
				}),
			).toBeDefined();
		}
	});

	it('enforces monotonic O(R) round appends on AgentRoundLedger', () => {
		const ledger = new AgentRoundLedger();
		ledger.append({
			executionId: 'exec-1',
			stepId: 'step-1',
			round: 0,
			status: 'waiting_actions',
			snapshotRef: sampleBlobRef,
			turnDelta: { kind: 'inline', value: { delta: 0 }, bytes: 11, redacted: true },
			spawnedActionIds: ['act-1'],
			recordedAt: '2026-11-29T14:00:00.000Z',
		});
		ledger.append({
			executionId: 'exec-1',
			stepId: 'step-1',
			round: 1,
			status: 'completed',
			snapshotRef: { ...sampleBlobRef, uri: 'abs://exec-1/round-1.json' },
			turnDelta: { kind: 'inline', value: { delta: 1 }, bytes: 11, redacted: true },
			spawnedActionIds: [],
			recordedAt: '2026-11-29T14:00:01.000Z',
		});

		expect(ledger.list('exec-1', 'step-1')).toHaveLength(2);
		expect(ledger.latest('exec-1', 'step-1')?.round).toBe(1);
		expect(() =>
			ledger.append({
				executionId: 'exec-1',
				stepId: 'step-1',
				round: 1,
				status: 'completed',
				snapshotRef: sampleBlobRef,
				turnDelta: { kind: 'inline', value: { delta: 1 }, bytes: 11, redacted: true },
				spawnedActionIds: [],
				recordedAt: '2026-11-29T14:00:02.000Z',
			}),
		).toThrow(/Non-monotonic agent round/);
	});

	it('orders concurrent signals monotonically and deduplicates by idempotencyKey', () => {
		const inbox = new InMemoryExecutionSignalInbox();
		const s1 = inbox.enqueue({
			signalId: 'sig-1',
			executionId: 'exec-1',
			stepId: 'step-1',
			kind: 'approval',
			idempotencyKey: 'approve-tc-1',
			securityContext: baseSecurityContext,
			payload: { kind: 'inline', value: { approved: true }, bytes: 17, redacted: true },
			createdAt: '2026-11-29T14:00:00.000Z',
		});
		const s1Dup = inbox.enqueue({
			signalId: 'sig-1-retry',
			executionId: 'exec-1',
			stepId: 'step-1',
			kind: 'approval',
			idempotencyKey: 'approve-tc-1',
			securityContext: baseSecurityContext,
			payload: { kind: 'inline', value: { approved: true }, bytes: 17, redacted: true },
			createdAt: '2026-11-29T14:00:01.000Z',
		});
		const s2 = inbox.enqueue({
			signalId: 'sig-2',
			executionId: 'exec-1',
			stepId: 'step-1',
			kind: 'prompt',
			idempotencyKey: 'prompt-1',
			securityContext: baseSecurityContext,
			payload: { kind: 'inline', value: { text: 'Also check logs' }, bytes: 26, redacted: true },
			createdAt: '2026-11-29T14:00:02.000Z',
		});

		expect(s1Dup.signalId).toBe(s1.signalId);
		expect(s1.signalSeq).toBe(0);
		expect(s2.signalSeq).toBe(1);

		const drained = inbox.drainPending('exec-1', 'step-1', '2026-11-29T14:00:03.000Z');
		expect(drained.map((s) => s.signalId)).toEqual(['sig-1', 'sig-2']);
		expect(inbox.peekPending('exec-1', 'step-1')).toHaveLength(0);
	});

	it('validates AgentStepConfig guard', () => {
		expect(isAgentStepConfig({ agentId: 'agent-1', maxRounds: 10 })).toBe(true);
		expect(isAgentStepConfig({ agentId: '', maxRounds: 10 })).toBe(false);
		expect(isAgentStepConfig({ agentId: 'agent-1', maxRounds: 0 })).toBe(false);
	});
});
