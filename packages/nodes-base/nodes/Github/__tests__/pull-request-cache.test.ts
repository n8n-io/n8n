import type { IDataObject } from 'n8n-workflow';

import { PullRequestCache } from '../pull-request-cache';

function makeEntry(payload: string, etag = 'W/"v1"') {
	return {
		etag,
		headers: { etag },
		body: { content: payload },
	};
}

describe('PullRequestCache', () => {
	it('evicts the least recently used entry when exceeding maxEntries or maxTotalBytes', () => {
		const countBounded = new PullRequestCache({
			maxEntries: 2,
			maxEntryBytes: 1024,
			maxTotalBytes: 4096,
		});
		countBounded.set('a', makeEntry('one'));
		countBounded.set('b', makeEntry('two'));
		countBounded.get('a');
		countBounded.set('c', makeEntry('three'));

		expect(countBounded.size).toBe(2);
		expect(countBounded.get('b')).toBeUndefined();
		expect(countBounded.get('a')?.body).toEqual({ content: 'one' });
		expect(countBounded.get('c')?.body).toEqual({ content: 'three' });

		const byteBounded = new PullRequestCache({
			maxEntries: 100,
			maxEntryBytes: 500,
			maxTotalBytes: 500,
		});
		expect(byteBounded.set('a', makeEntry('a'.repeat(200)))).toBe(true);
		expect(byteBounded.set('b', makeEntry('b'.repeat(200)))).toBe(true);
		expect(byteBounded.set('c', makeEntry('c'.repeat(350)))).toBe(true);

		expect(byteBounded.totalBytes).toBeLessThanOrEqual(500);
		expect(byteBounded.get('a')).toBeUndefined();
		expect(byteBounded.get('b')).toBeUndefined();
		expect(byteBounded.get('c')?.body).toEqual({ content: 'c'.repeat(350) });
	});

	it('skips oversized or unserializable entries and deletes any stale entry for that key', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 200,
			maxTotalBytes: 1000,
		});
		expect(cache.set('keep', makeEntry('ok'))).toBe(true);
		expect(cache.set('grow', makeEntry('small', 'W/"v1"'))).toBe(true);
		const keepBytes = cache.totalBytes;

		expect(cache.set('huge', makeEntry('x'.repeat(250)))).toBe(false);
		expect(cache.totalBytes).toBe(keepBytes);
		expect(cache.get('huge')).toBeUndefined();

		expect(cache.set('grow', makeEntry('x'.repeat(250), 'W/"v2"'))).toBe(false);
		expect(cache.get('grow')).toBeUndefined();
		expect(cache.get('keep')?.body).toEqual({ content: 'ok' });
		expect(cache.size).toBe(1);

		const cyclic: IDataObject = { title: 'cycle' };
		cyclic.self = cyclic;
		expect(cache.set('cycle', { etag: 'W/"v1"', headers: {}, body: cyclic })).toBe(false);
		expect(cache.get('cycle')).toBeUndefined();
	});

	it('updates totalBytes on replace, delete, and clear', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 1000,
			maxTotalBytes: 2000,
		});
		cache.set('a', makeEntry('short'));
		const smallBytes = cache.totalBytes;

		cache.set('a', makeEntry('a'.repeat(300)));
		expect(cache.size).toBe(1);
		expect(cache.totalBytes).toBeGreaterThan(smallBytes);

		expect(cache.delete('a')).toBe(true);
		expect(cache.delete('a')).toBe(false);
		expect(cache.size).toBe(0);
		expect(cache.totalBytes).toBe(0);

		cache.set('b', makeEntry('hello'));
		cache.clear();
		expect(cache.size).toBe(0);
		expect(cache.totalBytes).toBe(0);
	});

	it('deep-copies stored entries so caller mutations do not change cached data', () => {
		const cache = new PullRequestCache();
		const headers: IDataObject = { etag: 'W/"v1"' };
		const body: IDataObject = { title: 'Original' };

		cache.set('a', { etag: 'W/"v1"', headers, body });
		headers.etag = 'mutated';
		body.title = 'Mutated';

		expect(cache.get('a')).toEqual({
			etag: 'W/"v1"',
			headers: { etag: 'W/"v1"' },
			body: { title: 'Original' },
		});
	});

	it('updates ETag and headers in place without copying the body and ignores stale entries', () => {
		const cache = new PullRequestCache();
		cache.set('a', makeEntry('payload', 'W/"v1"'));
		const before = cache.get('a')!;
		const nextHeaders: IDataObject = {
			etag: 'W/"v2"',
			link: '<https://api.github.com/repos/o/r/pulls?page=2>; rel="next"',
		};

		expect(cache.updateMetadata('a', before, 'W/"v2"', nextHeaders)).toBe(true);
		nextHeaders.link = 'mutated';

		const after = cache.get('a')!;
		expect(after.body).toBe(before.body);
		expect(after.etag).toBe('W/"v2"');
		expect(after.headers).toEqual({
			etag: 'W/"v2"',
			link: '<https://api.github.com/repos/o/r/pulls?page=2>; rel="next"',
		});

		expect(cache.updateMetadata('missing', after, 'W/"v3"', { etag: 'W/"v3"' })).toBe(false);
		expect(cache.updateMetadata('a', before, 'W/"v3"', { etag: 'W/"v3"' })).toBe(false);
		expect(cache.get('a')?.etag).toBe('W/"v2"');
	});

	it('rejects non-positive limits', () => {
		expect(() => new PullRequestCache({ maxEntries: 0 })).toThrow('maxEntries must be at least 1');
		expect(() => new PullRequestCache({ maxEntryBytes: 0 })).toThrow(
			'maxEntryBytes must be at least 1',
		);
		expect(() => new PullRequestCache({ maxTotalBytes: 0 })).toThrow(
			'maxTotalBytes must be at least 1',
		);
	});
});
