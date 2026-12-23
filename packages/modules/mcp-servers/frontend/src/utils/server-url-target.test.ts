import { isProductionUrlAvailable, urlTargetFor } from './server-url-target';

describe('server URL target', () => {
	it.each([
		{
			status: 'unpublished',
			hasPendingChanges: true,
			picked: null,
			available: false,
			target: 'preview',
		},
		{
			status: 'unpublished',
			hasPendingChanges: true,
			picked: 'published',
			available: false,
			target: 'preview',
		},
		{
			status: 'published',
			hasPendingChanges: true,
			picked: null,
			available: true,
			target: 'preview',
		},
		{
			status: 'published',
			hasPendingChanges: true,
			picked: 'published',
			available: true,
			target: 'published',
		},
		{
			status: 'published',
			hasPendingChanges: false,
			picked: null,
			available: true,
			target: 'published',
		},
		{
			status: 'published',
			hasPendingChanges: false,
			picked: 'preview',
			available: true,
			target: 'preview',
		},
	] as const)(
		'for a $status server with pending changes $hasPendingChanges and pick $picked, Production URL is on: $available, URL: $target',
		({ status, hasPendingChanges, picked, available, target }) => {
			const server = {
				publishState: {
					status,
					hasPendingChanges,
					publishedVersionNumber: status === 'published' ? 1 : null,
					draftVersionId: '0198a7a4-0000-7000-8000-00000000d1af',
				},
			};

			expect(isProductionUrlAvailable(server)).toBe(available);
			expect(urlTargetFor(server, picked)).toBe(target);
		},
	);
});
