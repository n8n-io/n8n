/**
 * Unit coverage for the transport handle of `QdrantVectorStore`: a
 * caller-supplied dispatcher must reach the SDK client, so an
 * egress-filtered dispatcher guards every dispatched request.
 */
import type { QdrantClientParams } from '@qdrant/js-client-rest';
import { describe, expect, it, vi } from 'vitest';

import { QdrantVectorStore } from '../vector-stores/qdrant';

type CtorArgs = Record<string, unknown>;

function mockQdrantSdk(ctorCalls: CtorArgs[]) {
	vi.doMock('@qdrant/js-client-rest', () => ({
		QdrantClient: class {
			constructor(args: CtorArgs) {
				ctorCalls.push(args);
			}
			async query() {
				return { points: [] };
			}
		},
	}));
}

describe('QdrantVectorStore client options', () => {
	it('passes the caller-supplied dispatcher to the SDK client', async () => {
		const ctorCalls: CtorArgs[] = [];
		mockQdrantSdk(ctorCalls);

		try {
			const dispatcher = {} as QdrantClientParams['dispatcher'];
			const store = new QdrantVectorStore(
				'test-store',
				{ url: 'http://localhost:6333', collectionName: 'docs' },
				dispatcher,
			);

			const results = await store.query([0.1], { topK: 1 });

			expect(results).toEqual([]);
			expect(ctorCalls).toHaveLength(1);
			expect(ctorCalls[0]).toMatchObject({ dispatcher });
		} finally {
			vi.doUnmock('@qdrant/js-client-rest');
		}
	});

	it('omits the dispatcher when none is supplied', async () => {
		const ctorCalls: CtorArgs[] = [];
		mockQdrantSdk(ctorCalls);

		try {
			const store = new QdrantVectorStore('test-store', {
				url: 'http://localhost:6333',
				collectionName: 'docs',
			});

			await store.query([0.1], { topK: 1 });

			expect(ctorCalls).toHaveLength(1);
			expect(ctorCalls[0]).not.toHaveProperty('dispatcher');
		} finally {
			vi.doUnmock('@qdrant/js-client-rest');
		}
	});
});
