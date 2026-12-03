import type { ProjectTypeAccess } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { waitFor } from '@testing-library/vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useProjectPolicyStore } from './project-policy.store';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import type { InstancePolicy } from '../type-availability-policies.api';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	fetchProjectPolicy: vi.fn(),
	fetchProjectAccess: vi.fn(),
	setProjectTypeAccess: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

vi.mock('../type-availability-policies.api', () => mocks);

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError, showMessage: mocks.showMessage }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost', pushRef: 'test' } }),
}));

const SLACK = 'n8n-nodes-base.slack';
const TELEGRAM = 'n8n-nodes-base.telegram';

const policy = (version: number): InstancePolicy<'node'> => ({
	scopeId: 'scope-1',
	rules: [],
	defaultAction: 'allow',
	version,
});

const type = (
	name: string,
	access: ProjectTypeAccess['access'],
	scope: ProjectTypeAccess['scope'],
	optInAvailable = false,
): ProjectTypeAccess => ({ name, access, scope, matchedRuleId: null, optInAvailable });

const access = (projectVersion: number, types: ProjectTypeAccess[]) => ({
	instanceVersion: 1,
	projectVersion,
	types,
});

const setup = async () => {
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	const store = useProjectPolicyStore();
	store.open('project-1');
	await store.load(['node']);
	return useProjectTypeAccess('node');
};

describe('useProjectTypeAccess', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchProjectPolicy.mockResolvedValue(policy(1));
		mocks.fetchProjectAccess.mockResolvedValue(
			access(1, [type(SLACK, 'allow', 'instance'), type(TELEGRAM, 'deny', 'instance')]),
		);
	});

	describe('rows', () => {
		it('says who sets each type, and locks what the instance restricts', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'allow', 'instance'),
					type('n8n-nodes-base.notion', 'deny', 'project'),
					type(TELEGRAM, 'deny', 'instance'),
				]),
			);

			const { types } = await setup();

			expect(types.value).toEqual([
				expect.objectContaining({ name: SLACK, setBy: 'instance', editable: true }),
				expect.objectContaining({
					name: 'n8n-nodes-base.notion',
					access: 'deny',
					setBy: 'project',
					editable: true,
				}),
				expect.objectContaining({
					name: TELEGRAM,
					access: 'deny',
					setBy: 'lockedByInstance',
					editable: false,
				}),
			]);
		});

		it('locks a type that the instance leaves open to project opt-in, because opt-in is not part of V1', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [type(SLACK, 'deny', 'instance', true)]),
			);

			const { types } = await setup();

			expect(types.value[0]).toEqual(
				expect.objectContaining({ setBy: 'lockedByInstance', editable: false }),
			);
		});

		it('keeps a type that the project restricts editable, also when opt-in is open for it', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(access(1, [type(SLACK, 'deny', 'project', true)]));

			const { types } = await setup();

			expect(types.value[0]).toEqual(expect.objectContaining({ setBy: 'project', editable: true }));
		});
	});

	describe('changeAccess', () => {
		it('restricts a type with a deny change', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'deny');

			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{
					changes: [{ type: SLACK, access: 'deny' }],
					version: 1,
				},
			);
		});

		it('allows a type again with an inherit change, and not with an allow rule', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(access(1, [type(SLACK, 'deny', 'project')]));
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'allow');

			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{
					changes: [{ type: SLACK, access: 'inherit' }],
					version: 1,
				},
			);
		});

		it('changes the selected types in one save, and leaves out a locked type', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { changeAccessMany, selection, bulkChange } = await setup();
			selection.value = [SLACK];

			await bulkChange(
				[
					{ name: SLACK, label: 'Slack' },
					{ name: TELEGRAM, label: 'Telegram' },
				],
				'deny',
			);

			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{
					changes: [{ type: SLACK, access: 'deny' }],
					version: 1,
				},
			);
			// The saved row leaves the selection.
			expect(selection.value).toEqual([]);
			expect(await changeAccessMany([{ name: TELEGRAM }], 'allow')).toBe(false);
		});

		it('keeps the selection when the bulk save fails', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(
				new ResponseError('nope', { httpStatusCode: 500 }),
			);
			const { selection, bulkBusy, bulkChange } = await setup();
			selection.value = [SLACK];

			await bulkChange([{ name: SLACK, label: 'Slack' }], 'deny');

			expect(selection.value).toEqual([SLACK]);
			expect(bulkBusy.value).toBe(false);
		});

		it('sends nothing for an access that a project cannot set', async () => {
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'delegate');

			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('shows a restriction as set by this project until the access of the saved version arrives', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { types, changeAccess } = await setup();

			const change = changeAccess(SLACK, 'deny');
			await waitFor(() =>
				expect(types.value[0]).toEqual(
					expect.objectContaining({ access: 'deny', setBy: 'project' }),
				),
			);
			await change;

			// The read after the save still answers with version 1, so the pick must stay.
			expect(types.value[0]).toEqual(expect.objectContaining({ access: 'deny', setBy: 'project' }));
		});

		it('shows the server values again when the save fails', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(
				new ResponseError('nope', { httpStatusCode: 500 }),
			);
			const { types, changeAccess } = await setup();

			await changeAccess(SLACK, 'deny');

			expect(types.value[0]).toEqual(
				expect.objectContaining({ access: 'allow', setBy: 'instance' }),
			);
			expect(mocks.showError).toHaveBeenCalled();
		});

		it('is loading while the access is read after a save', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { loading, changeAccess } = await setup();
			expect(loading.value).toBe(false);
			const read = createDeferredPromise<ReturnType<typeof access>>();
			mocks.fetchProjectAccess.mockReturnValue(read.promise);

			const change = changeAccess(SLACK, 'deny');
			await waitFor(() => expect(loading.value).toBe(true));

			read.resolve(access(2, [type(SLACK, 'deny', 'project')]));
			await change;
			expect(loading.value).toBe(false);
		});
	});
});
