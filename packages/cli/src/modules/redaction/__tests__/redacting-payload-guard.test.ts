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

	it('redacts dotted OTel keys, nested secrets, compound names, Buffers, and Error stacks, and fails closed on partial floors', () => {
		const err = new Error('DB failed: postgres://admin:s3cr3t@db.internal/prod');
		const out = guard.guardTelemetryAttributes(redactedCtx, 'webhook', {
			'http.request.header.authorization': 'Bearer sk-live-otel',
			'gen_ai.prompt': 'Patient SSN: 123-45-6789',
			'n8n.credential.api_key': 'cred-key-999',
			accessToken: 'jwt-access-token',
			clientSecret: 'oauth-client-secret',
			nested: { authorization: 'Bearer sk-nested', password: 'hunter2' },
			rawBuffer: Buffer.from('binary-secret-token'),
			errorStack: err.stack,
		});

		const serialized = JSON.stringify(out);
		for (const secret of [
			'sk-live-otel',
			'123-45-6789',
			'cred-key-999',
			'jwt-access-token',
			'oauth-client-secret',
			'sk-nested',
			'hunter2',
			's3cr3t',
			'binary-secret-token',
		]) {
			expect(serialized).not.toContain(secret);
		}

		const malformedOut = guard.guardTelemetryAttributes({} as ExecutionSecurityContext, 'webhook', {
			password: 'secret',
		});
		expect(malformedOut.password).toBe('[REDACTED]');
	});

	it('wraps redactor throws in RedactionGuardViolationError', () => {
		const circular: Record<string, unknown> = { secret: 'top-secret' };
		circular.self = circular;
		expect(() =>
			guard.guardBoundedPayload(
				redactedCtx,
				'webhook',
				{ kind: 'inline', bytes: 64, value: circular },
				(val) => JSON.parse(JSON.stringify(val)) as Record<string, unknown>,
			),
		).toThrow(RedactionGuardViolationError);
	});

	it('rejects unredacted Track 4 kind="blob_ref" payloads and allows redacted ones', () => {
		expect(() =>
			guard.guardBoundedPayload(redactedCtx, 'webhook', {
				kind: 'blob_ref',
				ref: {
					uri: 'abs://bucket/unredacted.json',
					sha256: 'a'.repeat(64),
					bytes: 128,
					contentType: 'application/json',
					redacted: false,
				},
			}),
		).toThrow(RedactionGuardViolationError);

		const redactedBlobRef = {
			kind: 'blob_ref' as const,
			ref: {
				uri: 'abs://bucket/redacted.json',
				sha256: 'b'.repeat(64),
				bytes: 128,
				contentType: 'application/json',
				redacted: true,
			},
		};
		expect(guard.guardBoundedPayload(redactedCtx, 'webhook', redactedBlobRef)).toEqual(
			redactedBlobRef,
		);
	});

	it('fails closed when guardTelemetryAttributes receives a Proxy with throwing traps', () => {
		const hostileOwnKeys = new Proxy(
			{},
			{
				ownKeys() {
					throw new Error('hostile ownKeys trap');
				},
			},
		) as Readonly<Record<string, unknown>>;

		expect(() =>
			guard.guardTelemetryAttributes(redactedCtx, 'webhook', hostileOwnKeys),
		).not.toThrow();
		expect(guard.guardTelemetryAttributes(redactedCtx, 'webhook', hostileOwnKeys)).toEqual({
			redacted: true,
		});

		const hostileGetter = new Proxy(
			{ safe: 'ok', trap: 'secret' },
			{
				get(target, prop, receiver) {
					if (prop === 'trap') throw new Error('hostile get trap');
					return Reflect.get(target, prop, receiver);
				},
			},
		) as Readonly<Record<string, unknown>>;

		const result = guard.guardTelemetryAttributes(redactedCtx, 'webhook', hostileGetter);
		expect(result.safe).toBe('ok');
		expect(result.trap).toBe('[REDACTED]');
	});
});
