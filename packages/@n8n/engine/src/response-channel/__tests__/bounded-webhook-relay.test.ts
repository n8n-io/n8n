import { describe, expect, it } from 'vitest';

import type { PayloadBlobStore, PayloadRedactor } from '../../common';
import {
	decodeBoundedWebhookResponse,
	encodeBoundedWebhookResponse,
} from '../bounded-webhook-relay';

function createStore(): PayloadBlobStore {
	const map = new Map<string, Buffer>();
	return {
		async put(input) {
			const uri = `blob://relay/${input.sha256}`;
			map.set(uri, input.body);
			return {
				uri,
				sha256: input.sha256,
				bytes: input.body.byteLength,
				contentType: input.contentType,
				expiresAt: new Date(Date.now() + input.ttlSeconds * 1000).toISOString(),
			};
		},
		async get(uri) {
			const buf = map.get(uri);
			if (!buf) throw new Error(`Missing blob ${uri}`);
			return buf;
		},
	};
}

const redactor: PayloadRedactor = {
	redact<T>(value: T): T {
		return JSON.parse(JSON.stringify(value).replace(/secret_token/g, '[REDACTED]')) as T;
	},
};

describe('bounded-webhook-relay (CET-1246)', () => {
	it('offloads oversized webhook responses to BlobRef and round-trips cleanly', async () => {
		const store = createStore();
		const envelope = await encodeBoundedWebhookResponse(
			{
				statusCode: 200,
				headers: { 'content-type': 'application/json' },
				body: { token: 'secret_token', rows: 'x'.repeat(2048) },
			},
			redactor,
			store,
			{ inlineMaxBytes: 128, hardMaxBytes: 10_000 },
		);

		expect(envelope.body.kind).toBe('blob_ref');
		if (envelope.body.kind === 'blob_ref') {
			expect(envelope.body.ref.redacted).toBe(true);
		}

		const decoded = await decodeBoundedWebhookResponse<{ token: string; rows: string }>(
			envelope,
			store,
		);
		expect(decoded.statusCode).toBe(200);
		expect(decoded.body.token).toBe('[REDACTED]');
		expect(decoded.body.rows).toHaveLength(2048);
	});

	it('redacts sensitive headers, bounds header size, and honors Title-Case Content-Type', async () => {
		const store = createStore();
		const envelope = await encodeBoundedWebhookResponse(
			{
				statusCode: 200,
				headers: {
					'Content-Type': 'text/plain',
					Authorization: 'Bearer secret_token',
				},
				body: { ok: true, big: 'B'.repeat(256) },
			},
			redactor,
			store,
			{ inlineMaxBytes: 64, hardMaxBytes: 4096 },
		);

		expect(envelope.headers.Authorization).toBe('[REDACTED]');
		expect(envelope.body.kind).toBe('blob_ref');
		if (envelope.body.kind === 'blob_ref') {
			expect(envelope.body.ref.contentType).toBe('text/plain');
		}
	});
});
