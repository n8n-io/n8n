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

	it('short-circuits oversized, deeply nested, and circular payloads before redaction', async () => {
		const store = createMemoryBlobStore();
		const redactSpy = vi.fn();
		const trackingRedactor: PayloadRedactor = {
			redact: <T>(v: T): T => {
				redactSpy(v);
				return v;
			},
		};

		await expect(
			boundPayload({ bomb: 'A'.repeat(1024 * 1024) }, trackingRedactor, store, {
				inlineMaxBytes: 64,
				hardMaxBytes: 128,
			}),
		).rejects.toBeInstanceOf(PayloadTooLargeError);
		expect(redactSpy).not.toHaveBeenCalled();

		let nested: Record<string, unknown> = { leaf: 1 };
		for (let i = 0; i < 15_000; i += 1) {
			nested = { a: nested };
		}
		await expect(
			boundPayload(nested, trackingRedactor, store, { inlineMaxBytes: 64, hardMaxBytes: 1024 }),
		).rejects.toBeInstanceOf(PayloadTooLargeError);

		const circular: Record<string, unknown> = { name: 'loop' };
		circular.self = circular;
		await expect(
			boundPayload(circular, trackingRedactor, store, { inlineMaxBytes: 64, hardMaxBytes: 1024 }),
		).rejects.toBeInstanceOf(PayloadTooLargeError);
	});

	it('rejects NaN and Infinity bounds with RangeError', async () => {
		const store = createMemoryBlobStore();
		await expect(
			boundPayload({ ok: true }, secretRedactor, store, {
				inlineMaxBytes: 64,
				hardMaxBytes: Number.NaN,
			}),
		).rejects.toThrow(RangeError);

		await expect(
			boundPayload({ ok: true }, secretRedactor, store, {
				inlineMaxBytes: Number.POSITIVE_INFINITY,
				hardMaxBytes: Number.POSITIVE_INFINITY,
			}),
		).rejects.toThrow(RangeError);
	});

	it('verifies sha256, byte length, and expiresAt when resolving BlobRefs', async () => {
		const store = createMemoryBlobStore();
		const bounded = await boundPayload({ padded: 'a'.repeat(256) }, secretRedactor, store, {
			inlineMaxBytes: 64,
			hardMaxBytes: 4096,
		});
		expect(isBlobRefPayload(bounded)).toBe(true);
		if (!isBlobRefPayload(bounded)) return;

		store.blobs.set(bounded.ref.uri, Buffer.from(JSON.stringify({ tampered: true }), 'utf8'));
		await expect(resolveBoundedPayload(bounded, store)).rejects.toThrow(/size|sha256|mismatch/i);

		const fresh = await boundPayload({ padded: 'b'.repeat(256) }, secretRedactor, store, {
			inlineMaxBytes: 64,
			hardMaxBytes: 4096,
		});
		if (!isBlobRefPayload(fresh)) return;
		const expired = {
			kind: 'blob_ref' as const,
			ref: { ...fresh.ref, expiresAt: '2020-01-01T00:00:00.000Z' },
		};
		await expect(resolveBoundedPayload(expired, store)).rejects.toThrow(/expired/i);
	});

	it('fast-paths ArrayBuffer.isView (Uint8Array) without calling Object.keys', async () => {
		const store = createMemoryBlobStore();
		const keysSpy = vi.spyOn(Object, 'keys');
		const typedArray = new Uint8Array(50_000);
		try {
			await expect(
				boundPayload(typedArray, secretRedactor, store, {
					inlineMaxBytes: 128,
					hardMaxBytes: 512,
				}),
			).rejects.toThrow(PayloadTooLargeError);
			const calledOnTypedArray = keysSpy.mock.calls.some(([arg]) => arg === typedArray);
			expect(calledOnTypedArray).toBe(false);
		} finally {
			keysSpy.mockRestore();
		}
	});
});
