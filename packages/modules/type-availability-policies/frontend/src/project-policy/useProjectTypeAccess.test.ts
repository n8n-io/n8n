import type { ProjectTypeAccess } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { waitFor } from '@testing-library/vue';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useProjectPolicyStore } from './project-policy.store';
import { blockedByInstance } from '../__tests__/mocks';
import { useProjectTypeAccess } from './useProjectTypeAccess';
import { OPT_IN_ACCESS_OPTIONS, PROJECT_ACCESS_OPTIONS } from '../policy-access/accessOptions';
import { useBulkSelection } from '../policy-access/useBulkSelection';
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
const SLACK_API = 'slackApi';
const GITHUB_API = 'githubApi';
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
	{
		instanceAccess = access === 'deny' && scope === 'instance' ? 'deny' : 'allow',
		optInAvailable = false,
		matchedRuleId = null,
		blockedAllow = false,
	}: Partial<
		Pick<ProjectTypeAccess, 'instanceAccess' | 'optInAvailable' | 'matchedRuleId' | 'blockedAllow'>
	> = {},
): ProjectTypeAccess => ({
	name,
	access,
	scope,
	matchedRuleId,
	optInAvailable,
	instanceAccess,
	blockedAllow,
});

/** A type that the instance leaves to projects, and that the project does not allow. */
const restrictedByDefault = (name: string) =>
	type(name, 'deny', 'instance', { instanceAccess: 'delegate', optInAvailable: true });

const access = (projectVersion: number, types: ProjectTypeAccess[]) => ({
	instanceVersion: 1,
	projectVersion,
	types,
});

const setup = async (kind: 'node' | 'credential' = 'node') => {
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	const store = useProjectPolicyStore();
	store.open('project-1');
	await store.load([kind]);
	const access = useProjectTypeAccess(kind, () => 'Security Engineering');
	// The tab adds the bulk selection, as here.
	return { ...access, ...useBulkSelection(access.changeAccessMany) };
};

const SUCCESS_TOAST = expect.objectContaining({ type: 'success' });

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

		it('lets the project allow a type that the instance leaves to projects', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(access(1, [restrictedByDefault(SLACK)]));

			const { types } = await setup();

			expect(types.value[0]).toEqual(
				expect.objectContaining({
					access: 'deny',
					setBy: 'instance',
					editable: true,
					options: OPT_IN_ACCESS_OPTIONS,
				}),
			);
		});

		it('keeps a type that the project restricts editable, also when the instance leaves it to projects', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'deny', 'project', { instanceAccess: 'delegate', optInAvailable: true }),
				]),
			);

			const { types } = await setup();

			expect(types.value[0]).toEqual(
				expect.objectContaining({
					setBy: 'project',
					editable: true,
					options: PROJECT_ACCESS_OPTIONS,
				}),
			);
		});
	});

	describe('blockedAllow', () => {
		it('marks a row that the server flags, whatever rule the project has', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'allow', 'instance'),
					type(TELEGRAM, 'deny', 'instance', { blockedAllow: true }),
				]),
			);

			const { types } = await setup();

			expect(types.value).toEqual([
				expect.objectContaining({ name: SLACK, blockedAllow: false }),
				expect.objectContaining({ name: TELEGRAM, editable: false, blockedAllow: true }),
			]);
		});

		it('does not mark a row from the warnings of the policy alone', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					1,
					[{ id: 'allow-telegram', action: 'allow', selector: { kind: 'name', value: TELEGRAM } }],
					[blockedByInstance('allow-telegram')],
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

		it('lifts a type restricted by default with an allow rule, shown as set by this project', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(access(1, [restrictedByDefault(NOTION)]));
			const save = createDeferredPromise<InstancePolicy<'node'>>();
			mocks.setProjectTypeAccess.mockReturnValue(save.promise);
			const { changeAccess, types } = await setup();

			const change = changeAccess(NOTION, 'allow', 'Notion');

			await waitFor(() =>
				expect(types.value[0]).toEqual(
					expect.objectContaining({ access: 'allow', setBy: 'project' }),
				),
			);
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{ changes: [{ type: NOTION, access: 'allow' }], version: 1 },
			);
			save.resolve({ ...policy(2), warnings: [] } as InstancePolicy<'node'>);
			await change;
		});

		it.each([
			['the allow rule that names the type', 'allow-notion', 'name', NOTION, 'inherit'],
			[
				'nothing, but restricts by name, when a package rule allows the type',
				'allow-base',
				'package',
				'n8n-nodes-base',
				'deny',
			],
		] as const)(
			'restricts a delegated type by default again by removing %s',
			async (_, ruleId, kind, value, change) => {
				mocks.fetchProjectPolicy.mockResolvedValue({
					...policy(1),
					rules: [{ id: ruleId, action: 'allow', selector: { kind, value } }],
				});
				mocks.fetchProjectAccess.mockResolvedValue(
					access(1, [
						type(NOTION, 'allow', 'project', { instanceAccess: 'delegate', matchedRuleId: ruleId }),
					]),
				);
				mocks.fetchProjectTypeUsage.mockResolvedValue({ [NOTION]: { ...IN_USE, uses: 0 } });
				mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
				const { changeAccess } = await setup();

				await changeAccess(NOTION, 'deny', 'Notion');

				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'project-1',
					{ changes: [{ type: NOTION, access: change }], version: 1 },
				);
			},
		);

		it('saves a bulk Allowed of mixed types in one write, with the change of each type', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [type(SLACK, 'deny', 'project'), restrictedByDefault(NOTION)]),
			);
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			const { changeAccessMany } = await setup();

			await changeAccessMany(
				[
					{ name: SLACK, label: 'Slack' },
					{ name: NOTION, label: 'Notion' },
				],
				'allow',
			);

			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{
					changes: [
						{ type: SLACK, access: 'inherit' },
						{ type: NOTION, access: 'allow' },
					],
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
			expect(mocks.showMessage).not.toHaveBeenCalledWith(SUCCESS_TOAST);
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

		it('shows the server values again when the policy changed before the project allows a type', async () => {
			mocks.fetchProjectAccess
				.mockResolvedValueOnce(access(1, [restrictedByDefault(NOTION)]))
				.mockResolvedValue(access(2, [type(NOTION, 'allow', 'instance')]));
			mocks.setProjectTypeAccess.mockRejectedValue(
				new ResponseError('Conflict', { httpStatusCode: 409 }),
			);
			const { types, changeAccess } = await setup();
			mocks.fetchProjectPolicy.mockResolvedValue(policy(2));

			await changeAccess(NOTION, 'allow', 'Notion');

			expect(mocks.showMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning' }));
			expect(mocks.fetchProjectPolicy).toHaveBeenCalledTimes(2);
			await waitFor(() =>
				expect(types.value[0]).toEqual(
					expect.objectContaining({ access: 'allow', setBy: 'instance', editable: true }),
				),
			);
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
					access: 'deny',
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
			expect(mocks.showMessage).not.toHaveBeenCalledWith(SUCCESS_TOAST);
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
					access: 'deny',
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

	describe('bulk success toast', () => {
		beforeEach(() => {
			mocks.setProjectTypeAccess.mockResolvedValue({ ...policy(2), warnings: [] });
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'allow', 'instance'),
					type(NOTION, 'allow', 'instance'),
					type(TELEGRAM, 'allow', 'instance'),
				]),
			);
		});

		const allThree = [
			{ name: SLACK, label: 'Slack' },
			{ name: NOTION, label: 'Notion' },
			{ name: TELEGRAM, label: 'Telegram' },
		];

		it.each([
			{
				kind: 'node',
				action: 'deny',
				names: [SLACK, NOTION, TELEGRAM],
				title: '3 nodes restricted in Security Engineering',
			},
			{
				kind: 'node',
				action: 'deny',
				names: [SLACK],
				title: '1 node restricted in Security Engineering',
			},
			{
				kind: 'credential',
				action: 'allow',
				names: [GITHUB_API, SLACK_API],
				title: '2 credential types allowed in Security Engineering',
			},
			{
				kind: 'credential',
				action: 'allow',
				names: [SLACK_API],
				title: '1 credential type allowed in Security Engineering',
			},
		] as const)(
			'says "$title" after the bulk change saves',
			async ({ kind, action, names, title }) => {
				// Each type starts with the other access, so the save changes all of them.
				mocks.fetchProjectAccess.mockResolvedValue(
					access(
						1,
						names.map((name) =>
							action === 'deny' ? type(name, 'allow', 'instance') : type(name, 'deny', 'project'),
						),
					),
				);
				const { bulkChange } = await setup(kind);

				await bulkChange(
					names.map((name) => ({ name, label: name })),
					action,
				);

				expect(mocks.showMessage).toHaveBeenCalledWith({ type: 'success', title });
			},
		);

		it('counts only the types that the save changed', async () => {
			mocks.fetchProjectAccess.mockResolvedValue(
				access(1, [
					type(SLACK, 'deny', 'project'),
					type(NOTION, 'allow', 'instance'),
					type(TELEGRAM, 'allow', 'instance'),
				]),
			);
			const { bulkChange } = await setup();

			await bulkChange(allThree, 'deny');

			expect(mocks.showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: '2 nodes restricted in Security Engineering',
			});
		});

		it('shows no success toast for a change of one row', async () => {
			const { changeAccess } = await setup();

			await changeAccess(SLACK, 'deny', 'Slack');

			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
			expect(mocks.showMessage).not.toHaveBeenCalledWith(SUCCESS_TOAST);
		});
	});
});
