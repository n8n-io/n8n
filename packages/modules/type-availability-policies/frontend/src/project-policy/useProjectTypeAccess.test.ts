import type { ProjectTypeAccess } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { waitFor } from '@testing-library/vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useProjectPolicyStore } from './project-policy.store';
import { blockedByInstance } from '../__tests__/mocks';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import type { InstancePolicy, ProjectPolicy } from '../type-availability-policies.api';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	fetchProjectPolicy: vi.fn(),
	fetchProjectAccess: vi.fn(),
	setProjectTypeAccess: vi.fn(),
	fetchProjectTypeUsage: vi.fn(),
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
const NOTION = 'n8n-nodes-base.notion';
const IN_USE = { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 };

const policy = (
	version: number,
	rules: InstancePolicy<'node'>['rules'] = [],
	warnings: ProjectPolicy<'node'>['warnings'] = [],
): ProjectPolicy<'node'> => ({
	scopeId: 'scope-1',
	rules,
	defaultAction: 'allow',
	version,
	warnings,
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
		mocks.fetchProjectTypeUsage.mockResolvedValue({});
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

	describe('blockedAllow', () => {
		const allow = (
			id: string,
			selector: InstancePolicy<'node'>['rules'][number]['selector'],
		): InstancePolicy<'node'>['rules'][number] => ({ id, selector, action: 'allow' });

		it('marks a locked row whose name rule cannot apply', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					1,
					[allow('allow-telegram', { kind: 'name', value: TELEGRAM })],
					[blockedByInstance('allow-telegram')],
				),
			);

			const { types } = await setup();

			expect(types.value).toEqual([
				expect.objectContaining({ name: SLACK, blockedAllow: false }),
				expect.objectContaining({ name: TELEGRAM, editable: false, blockedAllow: true }),
			]);
		});

		it('does not mark a row that the instance does not lock', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					1,
					[allow('allow-slack', { kind: 'name', value: SLACK })],
					[blockedByInstance('allow-slack')],
				),
			);

			const { types } = await setup();

			expect(types.value[0]).toEqual(expect.objectContaining({ name: SLACK, blockedAllow: false }));
		});

		it('does not mark a locked row for a rule with no warning', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(1, [allow('allow-telegram', { kind: 'name', value: TELEGRAM })]),
			);

			const { types } = await setup();

			expect(types.value[1]).toEqual(expect.objectContaining({ blockedAllow: false }));
		});

		it('does not mark a row for a blocked package rule, because only the server resolves it', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					1,
					[allow('allow-base', { kind: 'package', value: 'n8n-nodes-base' })],
					[blockedByInstance('allow-base')],
				),
			);

			const { types } = await setup();

			expect(types.value.map((row) => row.blockedAllow)).toEqual([false, false]);
		});

		it('does not mark a row when two rules share the id of the warning', async () => {
			// The warning can mean the package rule, so the name rule cannot claim it.
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					1,
					[
						allow('shared', { kind: 'name', value: TELEGRAM }),
						allow('shared', { kind: 'package', value: 'n8n-nodes-base' }),
					],
					[blockedByInstance('shared')],
				),
			);

			const { types } = await setup();

			expect(types.value.map((row) => row.blockedAllow)).toEqual([false, false]);
		});
	});

	describe('changeAccess', () => {
		it('restricts a type with a deny change', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'deny', 'Slack');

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

			await changeAccess(SLACK, 'allow', 'Slack');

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
			expect(await changeAccessMany([{ name: TELEGRAM, label: 'Telegram' }], 'allow')).toBe(false);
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

			await changeAccess(SLACK, 'delegate', 'Slack');

			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('shows a restriction as set by this project until the access of the saved version arrives', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { types, changeAccess } = await setup();

			const change = changeAccess(SLACK, 'deny', 'Slack');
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

			await changeAccess(SLACK, 'deny', 'Slack');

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

			const change = changeAccess(SLACK, 'deny', 'Slack');
			await waitFor(() => expect(loading.value).toBe(true));

			read.resolve(access(2, [type(SLACK, 'deny', 'project')]));
			await change;
			expect(loading.value).toBe(false);
		});
	});

	describe('impact review', () => {
		beforeEach(() => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			mocks.fetchProjectTypeUsage.mockResolvedValue({ [SLACK]: IN_USE });
		});

		it('reads the usage of this project and restricts a type with no usage without a review', async () => {
			mocks.fetchProjectTypeUsage.mockResolvedValue({});
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'deny', 'Slack');

			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
			);
			expect(useRestrictReviewStore().request).toBeNull();
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
		});

		it('saves a restriction of a type in use only after the admin confirms the review', async () => {
			const { changeAccess } = await setup();
			const review = useRestrictReviewStore();

			const change = changeAccess(SLACK, 'deny', 'Slack');
			await waitFor(() =>
				expect(review.request).toEqual({
					kind: 'node',
					name: SLACK,
					label: 'Slack',
					usage: IN_USE,
				}),
			);
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();

			review.resolve(true);
			await change;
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

		it('keeps the access of the type when the admin cancels the review', async () => {
			const { types, changeAccess } = await setup();
			const review = useRestrictReviewStore();

			const change = changeAccess(SLACK, 'deny', 'Slack');
			await waitFor(() => expect(review.request).not.toBeNull());
			review.resolve(false);
			await change;

			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
			expect(types.value[0]).toEqual(
				expect.objectContaining({ access: 'allow', setBy: 'instance' }),
			);
		});

		it('opens the review with unknown usage when the counts do not load', async () => {
			mocks.fetchProjectTypeUsage.mockRejectedValue(new Error('offline'));
			const { changeAccess } = await setup();
			const review = useRestrictReviewStore();

			const change = changeAccess(SLACK, 'deny', 'Slack');
			await waitFor(() => expect(review.request).toEqual(expect.objectContaining({ usage: null })));
			review.resolve(false);
			await change;
		});

		it('shows the row as checking while the counts load, and drops the restriction when the admin allows the type again', async () => {
			const counts = createDeferredPromise<Record<string, typeof IN_USE>>();
			mocks.fetchProjectTypeUsage.mockReturnValue(counts.promise);
			const { types, changeAccess } = await setup();

			const restrict = changeAccess(SLACK, 'deny', 'Slack');
			await waitFor(() => expect(types.value[0].checking).toBe(true));
			await changeAccess(SLACK, 'allow', 'Slack');
			counts.resolve({ [SLACK]: IN_USE });
			await restrict;

			expect(useRestrictReviewStore().request).toBeNull();
			expect(types.value[0].checking).toBe(false);
			// The type was already allowed, so neither choice reaches the server.
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('keeps the selection and saves nothing when the admin cancels a bulk review', async () => {
			const { selection, bulkChange } = await setup();
			const review = useRestrictReviewStore();
			selection.value = [SLACK];

			const change = bulkChange([{ name: SLACK, label: 'Slack' }], 'deny');
			await waitFor(() => expect(review.bulkRequest).not.toBeNull());
			review.resolve(false);
			await change;

			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
			expect(selection.value).toEqual([SLACK]);
		});

		it('asks once for a bulk restriction, and lists only the types that this project uses', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'allow', 'instance'),
					type(NOTION, 'allow', 'instance'),
					type(TELEGRAM, 'deny', 'instance'),
				]),
			);
			const { changeAccessMany } = await setup();
			const review = useRestrictReviewStore();

			const change = changeAccessMany(
				[
					{ name: SLACK, label: 'Slack' },
					{ name: NOTION, label: 'Notion' },
					{ name: TELEGRAM, label: 'Telegram' },
				],
				'deny',
			);
			await waitFor(() =>
				expect(review.bulkRequest).toEqual({
					kind: 'node',
					items: [{ name: SLACK, label: 'Slack', usage: IN_USE }],
					total: 2,
				}),
			);
			review.resolve(true);

			await expect(change).resolves.toBe(true);
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{
					changes: [
						{ type: SLACK, access: 'deny' },
						{ type: NOTION, access: 'deny' },
					],
					version: 1,
				},
			);
		});
	});
});
