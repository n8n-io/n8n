import { describe, expect, it, vi } from 'vitest';

import {
	boundPayload,
	isBlobRefPayload,
	isInlinePayload,
	PayloadTooLargeError,
	resolveBoundedPayload,
} from '../bounded-payload';
import type { PayloadBlobStore, PayloadRedactor } from '../bounded-payload.types';

function createMemoryBlobStore(): PayloadBlobStore & { blobs: Map<string, Buffer> } {
	const blobs = new Map<string, Buffer>();
	return {
		blobs,
		async put(input) {
			const uri = `blob://test/${input.sha256}`;
			blobs.set(uri, input.body);
			return {
				uri,
				sha256: input.sha256,
				bytes: input.body.byteLength,
				contentType: input.contentType,
				expiresAt: new Date(Date.now() + input.ttlSeconds * 1000).toISOString(),
			};
		},
		async get(uri) {
			const buf = blobs.get(uri);
			if (!buf) throw new Error(`Missing blob: ${uri}`);
			return buf;
		},
	};
}

const secretRedactor: PayloadRedactor = {
	redact<T>(value: T): T {
		return JSON.parse(JSON.stringify(value).replace(/sk-secret-[a-z0-9]+/gi, '[REDACTED]')) as T;
	},
};

describe('boundPayload', () => {
	it('keeps small payloads inline after redacting secrets', async () => {
		const store = createMemoryBlobStore();
		const putSpy = vi.spyOn(store, 'put');

		const result = await boundPayload(
			{ token: 'sk-secret-abc123', count: 2 },
			secretRedactor,
			store,
			{ inlineMaxBytes: 1024, hardMaxBytes: 4096 },
		);

		expect(isInlinePayload(result)).toBe(true);
		expect(putSpy).not.toHaveBeenCalled();
		if (isInlinePayload(result)) {
			expect(result.redacted).toBe(true);
			expect(result.value).toEqual({ token: '[REDACTED]', count: 2 });
			expect(result.bytes).toBeGreaterThan(0);
		}
	});

	it('offloads payloads above inlineMaxBytes and redacts BEFORE writing to blobStore', async () => {
		const store = createMemoryBlobStore();
		const largeSecret = `sk-secret-xyz999-${'a'.repeat(512)}`;

		const result = await boundPayload({ secret: largeSecret }, secretRedactor, store, {
			inlineMaxBytes: 64,
			hardMaxBytes: 4096,
		});

		expect(isBlobRefPayload(result)).toBe(true);
		if (isBlobRefPayload(result)) {
			expect(result.ref.redacted).toBe(true);
			expect(result.ref.bytes).toBeGreaterThan(64);
			const storedRaw = store.blobs.get(result.ref.uri)?.toString('utf8') ?? '';
			expect(storedRaw).not.toContain('sk-secret-xyz999');
			expect(storedRaw).toContain('[REDACTED]');

			const resolved = await resolveBoundedPayload(result, store);
			expect(resolved).toEqual({ secret: `[REDACTED]-${'a'.repeat(512)}` });
		}
	});

	it('rejects payloads exceeding hardMaxBytes without calling blobStore.put', async () => {
		const store = createMemoryBlobStore();
		const putSpy = vi.spyOn(store, 'put');

		await expect(
			boundPayload({ data: 'x'.repeat(2048) }, secretRedactor, store, {
				inlineMaxBytes: 64,
				hardMaxBytes: 256,
			}),
		).rejects.toBeInstanceOf(PayloadTooLargeError);

		expect(putSpy).not.toHaveBeenCalled();
	});
});
