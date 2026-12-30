import type { ProjectTypeAccess } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { useProjectPolicyStore } from './project-policy.store';
import { blockedByInstance } from '../__tests__/mocks';
import type { InstancePolicy, ProjectPolicy } from '../type-availability-policies.api';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	fetchProjectPolicy: vi.fn(),
	fetchProjectAccess: vi.fn(),
	fetchProjectTypeUsage: vi.fn(),
	setProjectTypeAccess: vi.fn(),
}));

vi.mock('../type-availability-policies.api', () => mocks);

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({ restApiContext: { baseUrl: 'http://localhost', pushRef: 'test' } }),
}));

const SLACK = 'n8n-nodes-base.slack';

const DENY_SLACK: InstancePolicy<'node'>['rules'][number] = {
	id: 'deny-slack',
	selector: { kind: 'name', value: SLACK },
	action: 'deny',
};

const policy = (
	version: number,
	rules: Array<InstancePolicy<'node'>['rules'][number]> = [],
	warnings: ProjectPolicy<'node'>['warnings'] = [],
): ProjectPolicy<'node'> => ({
	scopeId: 'scope-1',
	rules,
	defaultAction: 'allow',
	version,
	warnings,
});

const slack = (
	access: ProjectTypeAccess['access'],
	scope: ProjectTypeAccess['scope'],
): ProjectTypeAccess => ({
	name: SLACK,
	access,
	scope,
	matchedRuleId: null,
	optInAvailable: false,
	blockedAllow: false,
	instanceAccess: access === 'deny' && scope === 'instance' ? 'deny' : 'allow',
});

const accessResponse = (
	projectVersion: number,
	types: ProjectTypeAccess[] = [slack('allow', 'instance')],
) => ({
	instanceVersion: 1,
	projectVersion,
	types,
});

/** What a save returns: the saved policy, and the access of its types under the saved version. */
const written = (version: number, rules: Array<InstancePolicy<'node'>['rules'][number]> = []) => ({
	...policy(version, rules),
	access: accessResponse(version, [slack(rules.length > 0 ? 'deny' : 'allow', 'project')]),
});

const conflict = () => new ResponseError('Policy scope has changed', { httpStatusCode: 409 });

const DENY_SLACK_CHANGE = [{ type: SLACK, access: 'deny' as const }];

describe('useProjectPolicyStore', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.fetchProjectPolicy.mockResolvedValue(policy(1));
		mocks.fetchProjectAccess.mockResolvedValue(accessResponse(1));
		vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	});

	const openStore = (projectId = 'project-1') => {
		const store = useProjectPolicyStore();
		store.open(projectId);
		return store;
	};

	describe('load', () => {
		it('reads the policy and the access of the open project, for each kind', async () => {
			const store = openStore();

			await store.load(['node', 'credential']);

			expect(mocks.fetchProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'project-1', 'node');
			expect(mocks.fetchProjectPolicy).toHaveBeenCalledWith(
				expect.anything(),
				'project-1',
				'credential',
			);
			expect(mocks.fetchProjectAccess).toHaveBeenCalledWith(expect.anything(), 'node', 'project-1');
			// The access carries the version of the project policy.
			expect(store.typeAccess.node?.version).toBe(1);
			expect(store.typeAccess.node?.types.get(SLACK)?.scope).toBe('instance');
		});

		it('fails to read a policy when no project is open', async () => {
			const store = useProjectPolicyStore();

			const { errors } = await store.load(['node']);

			expect(errors).toHaveLength(1);
			expect(mocks.fetchProjectPolicy).not.toHaveBeenCalled();
		});
	});

	describe('usage', () => {
		const SLACK_USAGE = { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 };

		it('reads the usage of the open project for the kinds that it is given', async () => {
			mocks.fetchProjectTypeUsage.mockResolvedValue({ [SLACK]: SLACK_USAGE });
			const store = openStore();

			expect(store.usageOf('node', SLACK)).toBeNull();
			await store.loadUsage('node');

			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledTimes(1);
			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
			);
			expect(store.usageOf('node', SLACK)).toEqual(SLACK_USAGE);
			expect(store.usageOf('credential', SLACK)).toBeNull();
		});

		it('drops the usage of the last project and ignores its late answer', async () => {
			const lateRead = createDeferredPromise<Record<string, typeof SLACK_USAGE>>();
			mocks.fetchProjectTypeUsage.mockReturnValueOnce(lateRead.promise);
			const store = openStore();
			const load = store.loadUsage('node');

			store.open('project-2');
			lateRead.resolve({ [SLACK]: SLACK_USAGE });
			await load;

			expect(store.usageOf('node', SLACK)).toBeNull();
		});

		it('reads nothing before a project is open', async () => {
			const store = useProjectPolicyStore();

			await store.loadUsage('node');

			expect(mocks.fetchProjectTypeUsage).not.toHaveBeenCalled();
		});

		it('reads again only the kinds whose usage did not load', async () => {
			mocks.fetchProjectTypeUsage
				.mockRejectedValueOnce(new Error('offline'))
				.mockResolvedValue({ [SLACK]: SLACK_USAGE });
			const store = openStore();
			await store.loadUsage('node');
			await store.loadUsage('credential');
			mocks.fetchProjectTypeUsage.mockClear();

			await store.loadMissingUsage(['node', 'credential']);

			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledTimes(1);
			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
			);
			expect(store.usageOf('node', SLACK)).toEqual(SLACK_USAGE);
		});

		it('reads no missing usage before a project is open', async () => {
			const store = useProjectPolicyStore();

			await store.loadMissingUsage(['node', 'credential']);

			expect(mocks.fetchProjectTypeUsage).not.toHaveBeenCalled();
		});
	});

	describe('followsInstance', () => {
		it('is false until both kinds are read', async () => {
			const store = openStore();
			expect(store.followsInstance).toBe(false);

			await store.load(['node']);
			expect(store.followsInstance).toBe(false);

			await store.load(['credential']);
			expect(store.followsInstance).toBe(true);
		});

		it('is false when one kind has a rule', async () => {
			mocks.fetchProjectPolicy.mockImplementation(
				async (_context: unknown, _projectId: string, kind: string) =>
					kind === 'node' ? policy(2, [DENY_SLACK]) : policy(1),
			);
			const store = openStore();

			await store.load(['node', 'credential']);

			expect(store.followsInstance).toBe(false);
		});

		it('goes with the first rule that a save returns', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const store = openStore();
			await store.load(['node', 'credential']);
			expect(store.followsInstance).toBe(true);

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(store.followsInstance).toBe(false);
		});
	});

	describe('blockedAllowRuleIds', () => {
		const ALLOW_SLACK: InstancePolicy<'node'>['rules'][number] = {
			id: 'allow-slack',
			selector: { kind: 'name', value: SLACK },
			action: 'allow',
		};

		it('lists the blocked allow rules of each kind, and no other warning', async () => {
			mocks.fetchProjectPolicy.mockImplementation(
				async (_context: unknown, _projectId: string, kind: string) =>
					kind === 'node'
						? policy(
								2,
								[ALLOW_SLACK],
								[blockedByInstance('allow-slack'), { kind: 'notLoaded', ruleId: 'x' }],
							)
						: policy(1, [], [{ kind: 'shadowed', ruleId: 'y', shadowedByRuleId: 'z' }]),
			);
			const store = openStore();

			await store.load(['node', 'credential']);

			expect(store.blockedAllowRuleIds).toEqual({ node: ['allow-slack'], credential: [] });
		});

		it('keeps one entry for each rule when two rules share an id', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(
					2,
					[ALLOW_SLACK, ALLOW_SLACK],
					[blockedByInstance('allow-slack'), blockedByInstance('allow-slack')],
				),
			);
			const store = openStore();

			await store.load(['node']);

			expect(store.blockedAllowRuleIds.node).toEqual(['allow-slack', 'allow-slack']);
		});

		it('follows the warnings that a save returns', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(
				policy(1, [ALLOW_SLACK], [blockedByInstance('allow-slack')]),
			);
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const store = openStore();
			await store.load(['node']);
			expect(store.blockedAllowRuleIds.node).toEqual(['allow-slack']);

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(store.blockedAllowRuleIds.node).toEqual([]);
		});

		it('follows the warnings of the policy that a conflict loads again', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(conflict());
			mocks.fetchProjectPolicy
				.mockResolvedValueOnce(policy(1))
				.mockResolvedValue(policy(5, [ALLOW_SLACK], [blockedByInstance('allow-slack')]));
			const store = openStore();
			await store.load(['node']);

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(store.blockedAllowRuleIds.node).toEqual(['allow-slack']);
		});
	});

	describe('setAccess', () => {
		it('sends the changes with the version of the project policy', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const store = openStore();
			await store.load(['node']);

			const result = await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(result.status).toBe('saved');
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{ changes: DENY_SLACK_CHANGE, version: 1 },
			);
		});

		it('keeps the access that a save returns, under the project version, and does not read it again', async () => {
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const store = openStore();
			await store.load(['node']);

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(mocks.fetchProjectAccess).toHaveBeenCalledTimes(1);
			expect(store.typeAccess.node?.version).toBe(2);
			expect(store.typeAccess.node?.types.get(SLACK)).toMatchObject({
				access: 'deny',
				scope: 'project',
			});
			expect(store.isCurrent('node')).toBe(true);
		});

		it('reads the access of the new policy when the project policy changed', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(conflict());
			mocks.fetchProjectPolicy.mockResolvedValueOnce(policy(1)).mockResolvedValue(policy(5));
			const store = openStore();
			await store.load(['node']);
			mocks.fetchProjectAccess.mockResolvedValue(accessResponse(5));

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(mocks.fetchProjectAccess).toHaveBeenCalledTimes(2);
			expect(store.typeAccess.node?.version).toBe(5);
		});

		it.each([
			['reloads the availability of the project that it saved', 'project-1', 1],
			['leaves the availability of another project alone', 'project-2', 0],
		])('%s', async (_name, availabilityProject, reloads) => {
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const availability = useTypeAvailabilityPoliciesStore();
			availability.requestedSource = { projectId: availabilityProject };
			const store = openStore();
			await store.load(['node']);

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(availability.reload).toHaveBeenCalledTimes(reloads);
		});

		it('refuses a change that delegates a type', async () => {
			const store = openStore();
			await store.load(['node']);

			const result = await store.setAccess('node', [{ type: SLACK, access: 'delegate' }]);

			expect(result.status).toBe('failed');
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('reports a change and loads the policy again when the project policy changed', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(conflict());
			mocks.fetchProjectPolicy.mockResolvedValueOnce(policy(1)).mockResolvedValue(policy(5));
			const store = openStore();
			await store.load(['node']);

			const result = await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(result.status).toBe('changed');
			expect(store.policies.node?.version).toBe(5);
		});

		it('says that the page cannot edit the policy when a conflict keeps the same version', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(conflict());
			const store = openStore();
			await store.load(['node']);

			const result = await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(result).toEqual({ status: 'notEditable', sent: true });
			expect(store.notEditable.node).toBe(true);
		});

		it('takes the policy of a scope added again, at a lower version, when a save finds a conflict', async () => {
			const addedAgain = { ...policy(1), scopeId: 'scope-2' };
			mocks.fetchProjectPolicy.mockResolvedValueOnce(policy(3)).mockResolvedValue(addedAgain);
			mocks.setProjectTypeAccess
				.mockRejectedValueOnce(conflict())
				.mockResolvedValue({ ...written(2, [DENY_SLACK]), scopeId: 'scope-2' });
			const store = openStore();
			await store.load(['node']);

			const result = await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(result.status).toBe('changed');
			expect(store.policies.node).toMatchObject({ scopeId: 'scope-2', version: 1 });

			await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(mocks.setProjectTypeAccess).toHaveBeenLastCalledWith(
				expect.anything(),
				'node',
				'project-1',
				{ changes: DENY_SLACK_CHANGE, version: 1 },
			);
		});

		it('keeps the access that a save returns for a scope added again, when the access read failed', async () => {
			mocks.fetchProjectPolicy
				.mockResolvedValueOnce(policy(3))
				.mockResolvedValue({ ...policy(1), scopeId: 'scope-2' });
			mocks.fetchProjectAccess.mockResolvedValueOnce(accessResponse(3));
			mocks.setProjectTypeAccess
				.mockRejectedValueOnce(conflict())
				.mockResolvedValue({ ...written(2, [DENY_SLACK]), scopeId: 'scope-2' });
			const store = openStore();
			await store.load(['node']);
			mocks.fetchProjectAccess.mockRejectedValueOnce(new Error('Could not read the access'));

			const first = await store.setAccess('node', DENY_SLACK_CHANGE);
			const second = await store.setAccess('node', DENY_SLACK_CHANGE);

			expect(first).toMatchObject({ status: 'changed', accessError: expect.any(Error) });
			expect(second.status).toBe('saved');
			expect(store.typeAccess.node?.version).toBe(2);
			expect(store.typeAccess.node?.types.get(SLACK)).toMatchObject({
				access: 'deny',
				scope: 'project',
			});
			expect(store.isCurrent('node')).toBe(true);
		});

		it('makes the policy editable and reloads the availability when the policy of a new scope arrives at a lower version', async () => {
			mocks.fetchProjectPolicy
				.mockResolvedValueOnce(policy(3))
				.mockResolvedValueOnce(policy(3))
				.mockResolvedValue({ ...policy(1), scopeId: 'scope-2' });
			mocks.setProjectTypeAccess.mockRejectedValue(conflict());
			const availability = useTypeAvailabilityPoliciesStore();
			availability.requestedSource = { projectId: 'project-1' };
			const store = openStore();
			await store.load(['node']);
			await store.setAccess('node', DENY_SLACK_CHANGE);
			expect(store.notEditable.node).toBe(true);
			expect(availability.reload).not.toHaveBeenCalled();

			await store.load(['node']);

			expect(store.notEditable.node).toBe(false);
			expect(availability.reload).toHaveBeenCalledTimes(1);
		});

		it('keeps the saved policy when a read of a project with no policy ends late', async () => {
			const late = createDeferredPromise<ProjectPolicy<'node'>>();
			mocks.fetchProjectPolicy.mockReturnValueOnce(late.promise);
			mocks.setProjectTypeAccess.mockResolvedValue(written(2, [DENY_SLACK]));
			const store = openStore();
			store.policies.node = policy(1);

			const load = store.load(['node']);
			await store.setAccess('node', DENY_SLACK_CHANGE);
			late.resolve({ ...policy(0), scopeId: null });
			await load;

			expect(store.policies.node?.version).toBe(2);
		});
	});

	describe('open', () => {
		it('keeps what it holds when the same project opens again', async () => {
			const store = openStore();
			await store.load(['node']);

			store.open('project-1');

			expect(store.policies.node?.version).toBe(1);
			expect(store.typeAccess.node).not.toBeNull();
		});

		it('drops what it held of the last project when another one opens', async () => {
			const store = openStore();
			await store.load(['node', 'credential']);

			store.open('project-2');

			expect(store.policies.node).toBeNull();
			expect(store.typeAccess.node).toBeNull();
			expect(store.loadStates.node).toBe('idle');
			expect(store.followsInstance).toBe(false);
		});

		it('does not take the answer of a read of the last project', async () => {
			const lateRead = createDeferredPromise<InstancePolicy<'node'>>();
			mocks.fetchProjectPolicy.mockReturnValueOnce(lateRead.promise);
			const store = openStore();
			const load = store.load(['node']);

			store.open('project-2');
			lateRead.resolve(policy(9));
			await load;

			expect(store.policies.node).toBeNull();
			expect(store.typeAccess.node).toBeNull();
			expect(mocks.fetchProjectAccess).not.toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'project-1',
			);
		});

		it('does not apply a save of the last project to the new one', async () => {
			const lateSave = createDeferredPromise<ReturnType<typeof written>>();
			mocks.setProjectTypeAccess.mockReturnValueOnce(lateSave.promise);
			const store = openStore();
			await store.load(['node']);
			const save = store.setAccess('node', DENY_SLACK_CHANGE);
			await vi.waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalled());

			store.open('project-2');
			lateSave.resolve(written(2, [DENY_SLACK]));
			const result = await save;

			expect(result.status).toBe('dropped');
			expect(store.policies.node).toBeNull();
			expect(store.typeAccess.node).toBeNull();
		});

		it('does not report a failed save of the last project to the new one', async () => {
			const lateSave = createDeferredPromise<ReturnType<typeof written>>();
			mocks.setProjectTypeAccess.mockReturnValueOnce(lateSave.promise);
			const store = openStore();
			await store.load(['node']);
			const save = store.setAccess('node', DENY_SLACK_CHANGE);
			await vi.waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalled());

			store.open('project-2');
			lateSave.reject(new Error('offline'));

			expect((await save).status).toBe('dropped');
		});
	});
});
