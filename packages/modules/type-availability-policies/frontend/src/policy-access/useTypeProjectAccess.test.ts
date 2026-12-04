import type { TypeProjectAccessResponse } from '@n8n/api-types';
import { waitAllPromises as flushPromises } from '@n8n/frontend-test-utils';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTypeProjectAccess, type PickedType } from './useTypeProjectAccess';

const { fetchTypeProjectAccess } = vi.hoisted(() => ({ fetchTypeProjectAccess: vi.fn() }));

vi.mock('../type-availability-policies.api', () => ({ fetchTypeProjectAccess }));

const NOTION: PickedType = { kind: 'node', name: 'n8n-nodes-base.notion', displayName: 'Notion' };
const SLACK: PickedType = { kind: 'node', name: 'n8n-nodes-base.slack', displayName: 'Slack' };

const response = (access: 'allow' | 'deny'): TypeProjectAccessResponse => ({
	instance: { name: 'type', access, matchedRuleId: null },
	projects: [{ projectId: 'finance', access, source: 'instance' }],
});

describe('useTypeProjectAccess', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		setActivePinia(createTestingPinia());
	});

	it('has no column until a type is picked, and none after the pick is cleared', async () => {
		fetchTypeProjectAccess.mockResolvedValue(response('deny'));
		const { picked, column } = useTypeProjectAccess();
		expect(column.value).toBeNull();

		picked.value = NOTION;
		expect(column.value?.state).toBe('loading');
		await flushPromises();
		expect(column.value).toMatchObject({
			state: 'loaded',
			instance: 'deny',
		});
		expect(column.value?.projects.get('finance')).toMatchObject({ access: 'deny' });
		expect(fetchTypeProjectAccess).toHaveBeenCalledWith(expect.anything(), 'node', NOTION.name);

		picked.value = null;
		await flushPromises();
		expect(column.value).toBeNull();
	});

	it('keeps the result of the latest pick when an older read ends last', async () => {
		const slow = createDeferredPromise<TypeProjectAccessResponse>();
		fetchTypeProjectAccess.mockReturnValueOnce(slow.promise).mockResolvedValue(response('allow'));
		const { picked, column } = useTypeProjectAccess();

		picked.value = NOTION;
		await flushPromises();
		picked.value = SLACK;
		await flushPromises();
		slow.resolve(response('deny'));
		await flushPromises();

		expect(column.value).toMatchObject({ state: 'loaded', instance: 'allow' });
	});

	it('shows no rows of the previous type while the new pick loads', async () => {
		const slow = createDeferredPromise<TypeProjectAccessResponse>();
		fetchTypeProjectAccess
			.mockResolvedValueOnce(response('deny'))
			.mockReturnValueOnce(slow.promise);
		const { picked, column } = useTypeProjectAccess();
		picked.value = NOTION;
		await flushPromises();

		picked.value = SLACK;
		await flushPromises();

		expect(column.value?.state).toBe('loading');
		expect(column.value?.projects.size).toBe(0);
	});

	it('drops the old rows when a refresh fails', async () => {
		fetchTypeProjectAccess.mockResolvedValueOnce(response('deny'));
		const { picked, column, refresh } = useTypeProjectAccess();
		picked.value = NOTION;
		await flushPromises();

		fetchTypeProjectAccess.mockRejectedValueOnce(new Error('offline'));
		await refresh();

		expect(column.value?.state).toBe('failed');
		expect(column.value?.projects.size).toBe(0);
	});

	it('reports a failed read, and a refresh that succeeds clears the failure', async () => {
		fetchTypeProjectAccess.mockRejectedValueOnce(new Error('Unknown type'));
		const { picked, column, refresh } = useTypeProjectAccess();

		picked.value = NOTION;
		await flushPromises();
		expect(column.value?.state).toBe('failed');

		fetchTypeProjectAccess.mockResolvedValue(response('allow'));
		await refresh();
		expect(column.value?.state).toBe('loaded');
	});

	it('shows a refresh after a failed read as loading until it ends', async () => {
		fetchTypeProjectAccess.mockRejectedValueOnce(new Error('offline'));
		const { picked, column, refresh } = useTypeProjectAccess();
		picked.value = NOTION;
		await flushPromises();
		expect(column.value?.state).toBe('failed');

		const slow = createDeferredPromise<TypeProjectAccessResponse>();
		fetchTypeProjectAccess.mockReturnValueOnce(slow.promise);
		const refreshing = refresh();
		expect(column.value?.state).toBe('loading');

		slow.resolve(response('allow'));
		await refreshing;
		expect(column.value?.state).toBe('loaded');
	});

	it('does not read when nothing is picked', async () => {
		const { refresh } = useTypeProjectAccess();

		await refresh();

		expect(fetchTypeProjectAccess).not.toHaveBeenCalled();
	});
});
