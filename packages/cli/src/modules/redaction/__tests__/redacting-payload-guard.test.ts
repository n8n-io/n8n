import type { ExecutionSecurityContext } from 'n8n-workflow';

import {
	RedactingPayloadGuard,
	RedactionGuardViolationError,
	type BoundedPayload,
} from '../redacting-payload-guard';

const redactedCtx: ExecutionSecurityContext = Object.freeze({
	actor: Object.freeze({ kind: 'workflow', id: 'wf-1' }),
	authMethod: 'system',
	projectId: 'proj-1',
	redactionFloor: Object.freeze({
		version: 2,
		production: true,
		manual: false,
		source: 'instance',
	}),
	trustSource: 'cp-sts',
});

describe('RedactingPayloadGuard', () => {
	const guard = new RedactingPayloadGuard();

	it('rejects unredacted BlobRef when execution redactionFloor is active', () => {
		const unredactedBlob: BoundedPayload<unknown> = {
			kind: 'blob',
			ref: {
				uri: 'blob://exec-1/step-2',
				sha256: 'abc123',
				bytes: 1_048_576,
				contentType: 'application/json',
				redacted: false,
			},
		};

		expect(() => guard.guardBoundedPayload(redactedCtx, 'trigger', unredactedBlob)).toThrow(
			RedactionGuardViolationError,
		);
	});

	it('allows already-redacted BlobRef and redacts inline BoundedPayload', () => {
		const redactedBlob: BoundedPayload<unknown> = {
			kind: 'blob',
			ref: {
				uri: 'blob://exec-1/step-2.redacted',
				sha256: 'def456',
				bytes: 512,
				contentType: 'application/json',
				redacted: true,
			},
		};

		expect(guard.guardBoundedPayload(redactedCtx, 'trigger', redactedBlob)).toBe(redactedBlob);

		const inline: BoundedPayload<{ secret: string }> = {
			kind: 'inline',
			bytes: 32,
			value: { secret: 'raw-pii' },
		};
		const guarded = guard.guardBoundedPayload(redactedCtx, 'trigger', inline, () => ({
			secret: '[REDACTED]',
		}));
		expect(guarded).toEqual({
			kind: 'inline',
			bytes: 32,
			value: { secret: '[REDACTED]' },
		});
	});

	it('strips sensitive keys from telemetry attributes while preserving structural metadata', () => {
		const safe = guard.guardTelemetryAttributes(redactedCtx, 'trigger', {
			executionId: 'exec-1',
			nodeType: 'n8n-nodes-base.httpRequest',
			durationMs: 120,
			prompt: 'customer bank details',
			authorization: 'Bearer secret',
			payload: { email: 'alice@example.com' },
		});

		expect(safe).toEqual({
			executionId: 'exec-1',
			nodeType: 'n8n-nodes-base.httpRequest',
			durationMs: 120,
			prompt: '[REDACTED]',
			authorization: '[REDACTED]',
			payload: '[REDACTED]',
		});
	});
});
