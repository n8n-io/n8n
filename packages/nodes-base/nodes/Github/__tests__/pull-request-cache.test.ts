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
	it('evicts the least recently used entry when entry count exceeds maxEntries', () => {
		const cache = new PullRequestCache({
			maxEntries: 2,
			maxEntryBytes: 1024,
			maxTotalBytes: 4096,
		});
		cache.set('a', makeEntry('one'));
		cache.set('b', makeEntry('two'));
		cache.get('a');
		cache.set('c', makeEntry('three'));

		expect(cache.size).toBe(2);
		expect(cache.get('b')).toBeUndefined();
		expect(cache.get('a')?.body).toEqual({ content: 'one' });
		expect(cache.get('c')?.body).toEqual({ content: 'three' });
	});

	it('skips entries above maxEntryBytes without evicting existing entries', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 200,
			maxTotalBytes: 1000,
		});
		expect(cache.set('small', makeEntry('ok'))).toBe(true);
		const bytesBefore = cache.totalBytes;

		expect(cache.set('huge', makeEntry('x'.repeat(250)))).toBe(false);
		expect(cache.size).toBe(1);
		expect(cache.totalBytes).toBe(bytesBefore);
		expect(cache.get('small')?.body).toEqual({ content: 'ok' });
		expect(cache.get('huge')).toBeUndefined();
	});

	it('deletes a previously cached key when its updated response exceeds maxEntryBytes', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 200,
			maxTotalBytes: 1000,
		});
		expect(cache.set('pr-1', makeEntry('small', 'W/"v1"'))).toBe(true);
		expect(cache.set('pr-2', makeEntry('keep', 'W/"v1"'))).toBe(true);

		expect(cache.set('pr-1', makeEntry('x'.repeat(250), 'W/"v2"'))).toBe(false);
		expect(cache.get('pr-1')).toBeUndefined();
		expect(cache.get('pr-2')?.body).toEqual({ content: 'keep' });
		expect(cache.size).toBe(1);
	});

	it('evicts oldest entries until totalBytes fits within maxTotalBytes', () => {
		const cache = new PullRequestCache({
			maxEntries: 100,
			maxEntryBytes: 500,
			maxTotalBytes: 500,
		});
		expect(cache.set('a', makeEntry('a'.repeat(120)))).toBe(true);
		expect(cache.set('b', makeEntry('b'.repeat(120)))).toBe(true);
		expect(cache.size).toBe(2);

		expect(cache.set('c', makeEntry('c'.repeat(280)))).toBe(true);
		expect(cache.totalBytes).toBeLessThanOrEqual(500);
		expect(cache.get('a')).toBeUndefined();
		expect(cache.get('b')).toBeUndefined();
		expect(cache.get('c')?.body).toEqual({ content: 'c'.repeat(280) });
	});

	it('updates stored byte totals on replace, delete, and clear', () => {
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

	it('counts repeated references in arrays and handles circular references safely', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 500,
			maxTotalBytes: 1000,
		});
		const repeated = { text: 'a'.repeat(80) };
		const manyRefs = Array.from({ length: 10 }, () => repeated);
		expect(cache.set('dag', { etag: 'W/"v1"', headers: {}, body: manyRefs })).toBe(false);

		const cyclic: IDataObject = { title: 'cycle' };
		cyclic.self = cyclic;
		expect(cache.set('cycle', { etag: 'W/"v1"', headers: {}, body: cyclic })).toBe(true);
		expect(cache.size).toBe(1);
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

	it('updates ETag and headers without copying the stored body and adjusts totalBytes', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 1024,
			maxTotalBytes: 4096,
		});
		cache.set('a', makeEntry('payload', 'W/"v1"'));
		const before = cache.get('a')!;
		const bytesBefore = cache.totalBytes;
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
		expect(cache.totalBytes).toBeGreaterThan(bytesBefore);
	});

	it('skips updateMetadata when the key is missing or replaced by a newer entry', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 1024,
			maxTotalBytes: 4096,
		});
		cache.set('a', makeEntry('v1', 'W/"v1"'));
		const staleEntry = cache.get('a')!;
		cache.set('a', makeEntry('v2', 'W/"v2"'));

		expect(cache.updateMetadata('missing', staleEntry, 'W/"v3"', { etag: 'W/"v3"' })).toBe(false);
		expect(cache.updateMetadata('a', staleEntry, 'W/"v3"', { etag: 'W/"v3"' })).toBe(false);
		expect(cache.get('a')?.etag).toBe('W/"v2"');
		expect(cache.get('a')?.body).toEqual({ content: 'v2' });
	});

	it('deletes the entry when updated metadata pushes it above maxEntryBytes', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 200,
			maxTotalBytes: 1000,
		});
		expect(cache.set('a', makeEntry('payload', 'W/"v1"'))).toBe(true);
		const stored = cache.get('a')!;

		expect(
			cache.updateMetadata('a', stored, 'W/"v2"', {
				etag: 'W/"v2"',
				link: 'x'.repeat(200),
			}),
		).toBe(false);
		expect(cache.get('a')).toBeUndefined();
		expect(cache.size).toBe(0);
		expect(cache.totalBytes).toBe(0);
	});

	it('evicts older entries when updated metadata pushes totalBytes above maxTotalBytes', () => {
		const cache = new PullRequestCache({
			maxEntries: 10,
			maxEntryBytes: 400,
			maxTotalBytes: 450,
		});
		expect(cache.set('older', makeEntry('o'.repeat(120)))).toBe(true);
		expect(cache.set('newer', makeEntry('n'.repeat(120)))).toBe(true);
		expect(cache.size).toBe(2);
		const stored = cache.get('newer')!;

		expect(
			cache.updateMetadata('newer', stored, 'W/"v2"', {
				etag: 'W/"v2"',
				link: 'l'.repeat(150),
			}),
		).toBe(true);
		expect(cache.totalBytes).toBeLessThanOrEqual(450);
		expect(cache.get('older')).toBeUndefined();
		expect(cache.get('newer')?.body).toBe(stored.body);
	});
});
