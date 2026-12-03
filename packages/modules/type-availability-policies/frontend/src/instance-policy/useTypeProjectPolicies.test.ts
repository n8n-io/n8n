import type { TypeProjectPoliciesResponse } from '@n8n/api-types';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { describe, expect, it, vi } from 'vitest';

import { useTypeProjectPolicies } from './useTypeProjectPolicies';
import { FINANCE } from '../__tests__/projects';

const ANTHROPIC = '@n8n/n8n-nodes-langchain.lmChatAnthropic';
const MARKETING = { projectId: 'marketing', name: 'Marketing', icon: null };
const SALES = { projectId: 'sales', name: 'Sales', icon: null };

const LISTS: TypeProjectPoliciesResponse = {
	projects: { finance: FINANCE, marketing: MARKETING, sales: SALES },
	types: { [ANTHROPIC]: { restrictedBy: ['finance', 'sales'], optedInBy: [] } },
};

describe('useTypeProjectPolicies', () => {
	it('returns no value until the lists load', () => {
		const { restrictedByOf, projectCount } = useTypeProjectPolicies(
			vi.fn().mockResolvedValue(LISTS),
		);

		expect(restrictedByOf(ANTHROPIC, 'allow')).toBeNull();
		expect(projectCount.value).toBe(0);
	});

	it('returns the projects that restrict a type in the server order, and none for a type with no entry', async () => {
		const { load, restrictedByOf, projectCount } = useTypeProjectPolicies(
			vi.fn().mockResolvedValue(LISTS),
		);

		await load();

		expect(restrictedByOf(ANTHROPIC, 'allow')).toEqual([FINANCE, SALES]);
		expect(restrictedByOf('n8n-nodes-base.notion', 'allow')).toEqual([]);
		expect(projectCount.value).toBe(3);
	});

	it('returns no project for a type named like an Object.prototype key', async () => {
		const { load, restrictedByOf, projectOf } = useTypeProjectPolicies(
			vi.fn().mockResolvedValue(LISTS),
		);

		await load();

		expect(restrictedByOf('constructor', 'allow')).toEqual([]);
		expect(projectOf('toString')).toBeUndefined();
	});

	it('counts each project that does not opt in to a type that projects decide', async () => {
		const AIRTABLE = 'n8n-nodes-base.airtable';
		const { load, restrictedByOf } = useTypeProjectPolicies(
			vi.fn().mockResolvedValue({
				...LISTS,
				types: { ...LISTS.types, [AIRTABLE]: { restrictedBy: [], optedInBy: ['marketing'] } },
			}),
		);

		await load();

		expect(restrictedByOf(AIRTABLE, 'delegate')).toEqual([FINANCE, SALES]);
		// No entry: no project opts in, so every project restricts it.
		expect(restrictedByOf('n8n-nodes-base.notion', 'delegate')).toEqual([
			FINANCE,
			MARKETING,
			SALES,
		]);
	});

	it('finds a project by its id', async () => {
		const { load, projectOf } = useTypeProjectPolicies(vi.fn().mockResolvedValue(LISTS));

		await load();

		expect(projectOf('marketing')).toEqual(MARKETING);
		expect(projectOf('unknown')).toBeUndefined();
	});

	it('returns no value when the lists do not load', async () => {
		const { load, restrictedByOf } = useTypeProjectPolicies(
			vi.fn().mockRejectedValue(new Error('offline')),
		);

		await load();

		expect(restrictedByOf(ANTHROPIC, 'allow')).toBeNull();
	});

	it('shows the new lists after a later load', async () => {
		const fetchLists = vi
			.fn()
			.mockResolvedValueOnce(LISTS)
			.mockResolvedValueOnce({ projects: LISTS.projects, types: {} });
		const { load, restrictedByOf } = useTypeProjectPolicies(fetchLists);

		await load();
		await load();

		expect(restrictedByOf(ANTHROPIC, 'allow')).toEqual([]);
	});

	it('drops the lists of an earlier load when a later load fails', async () => {
		const fetchLists = vi
			.fn()
			.mockResolvedValueOnce(LISTS)
			.mockRejectedValueOnce(new Error('offline'));
		const { load, restrictedByOf, projectOf, projectCount } = useTypeProjectPolicies(fetchLists);

		await load();
		await load();

		expect(restrictedByOf(ANTHROPIC, 'allow')).toBeNull();
		expect(projectOf('finance')).toBeUndefined();
		expect(projectCount.value).toBe(0);
	});

	it('reads nothing on reload before a first load', async () => {
		const fetchLists = vi.fn().mockResolvedValue(LISTS);
		const { reload, restrictedByOf } = useTypeProjectPolicies(fetchLists);

		await reload();

		expect(fetchLists).not.toHaveBeenCalled();
		expect(restrictedByOf(ANTHROPIC, 'allow')).toBeNull();
	});

	it('keeps the answer of a reload when the answer of an earlier load arrives later', async () => {
		const first = createDeferredPromise<TypeProjectPoliciesResponse>();
		const fetchLists = vi
			.fn()
			.mockReturnValueOnce(first.promise)
			.mockResolvedValueOnce({ projects: LISTS.projects, types: {} });
		const { load, reload, restrictedByOf } = useTypeProjectPolicies(fetchLists);

		const loading = load();
		await reload();
		first.resolve(LISTS);
		await loading;

		expect(restrictedByOf(ANTHROPIC, 'allow')).toEqual([]);
	});

	it('sends one request for loads that overlap', async () => {
		const response = createDeferredPromise<TypeProjectPoliciesResponse>();
		const fetchLists = vi.fn().mockReturnValue(response.promise);
		const { load, restrictedByOf } = useTypeProjectPolicies(fetchLists);

		const loads = Promise.all([load(), load()]);
		response.resolve(LISTS);
		await loads;

		expect(fetchLists).toHaveBeenCalledTimes(1);
		expect(restrictedByOf(ANTHROPIC, 'allow')).toEqual([FINANCE, SALES]);
	});
});
