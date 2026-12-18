import type { AvailableCredentialTypesResponse, AvailableTypesResponse } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
	useTypeAvailabilityPoliciesStore,
	type AvailabilitySource,
} from './type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	fetchAvailableTypes: vi.fn(),
	fetchAvailableCredentialTypes: vi.fn(),
	getProject: vi.fn(),
	fetchSubWorkflowPolicyCheck: vi.fn(),
	fetchWorkflowAvailableTypes: vi.fn(),
	fetchWorkflowAvailableCredentialTypes: vi.fn(),
	isModuleActive: vi.fn(),
}));

vi.mock('@n8n/rest-api-client', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getProject: mocks.getProject,
}));

vi.mock('./type-availability-policies.api', () => ({
	fetchAvailableTypes: mocks.fetchAvailableTypes,
	fetchAvailableCredentialTypes: mocks.fetchAvailableCredentialTypes,
	fetchSubWorkflowPolicyCheck: mocks.fetchSubWorkflowPolicyCheck,
	fetchWorkflowAvailableTypes: mocks.fetchWorkflowAvailableTypes,
	fetchWorkflowAvailableCredentialTypes: mocks.fetchWorkflowAvailableCredentialTypes,
}));

vi.mock('@n8n/stores/settings.store', () => ({
	useSettingsStore: () => ({ isModuleActive: mocks.isModuleActive }),
}));

vi.mock('@n8n/stores/useRootStore', () => ({
	useRootStore: () => ({
		restApiContext: { baseUrl: 'http://localhost', pushRef: 'test' },
	}),
}));

const ALLOWED = 'n8n-nodes-base.slack';
const RESTRICTED = 'n8n-nodes-base.executeCommand';
const UNKNOWN = 'n8n-nodes-base.doesNotExist';

const PROJECT_A_RESPONSE: AvailableTypesResponse = [
	{ name: ALLOWED, available: true },
	{ name: RESTRICTED, available: false, scope: 'project', matchedRuleId: 'rule-1' },
];

const PROJECT_B_RESPONSE: AvailableTypesResponse = [
	{ name: ALLOWED, available: false, scope: 'instance' },
	{ name: RESTRICTED, available: true },
];

const TEAM_PROJECT = { id: 'project-a', type: 'team', relations: [] };

const ALLOWED_CREDENTIAL = 'sysdigApi';
const RESTRICTED_CREDENTIAL = 'virusTotalApi';

const PROJECT_A_CREDENTIALS: AvailableCredentialTypesResponse = [
	{ name: ALLOWED_CREDENTIAL, available: true },
	{ name: RESTRICTED_CREDENTIAL, available: false, scope: 'instance', matchedRuleId: 'rule-9' },
];

describe('useTypeAvailabilityPoliciesStore', () => {
	let errorSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		mocks.fetchAvailableTypes.mockReset();
		mocks.fetchAvailableCredentialTypes.mockReset().mockResolvedValue([]);
		mocks.getProject.mockReset().mockResolvedValue(TEAM_PROJECT);
		mocks.fetchSubWorkflowPolicyCheck.mockReset();
		mocks.fetchWorkflowAvailableTypes.mockReset();
		mocks.fetchWorkflowAvailableCredentialTypes.mockReset().mockResolvedValue([]);
		mocks.isModuleActive.mockReset().mockReturnValue(true);
		errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
	});

	afterEach(() => {
		errorSpy.mockRestore();
	});

	describe('when the module is not active', () => {
		beforeEach(() => {
			mocks.isModuleActive.mockReturnValue(false);
		});

		it('reports every type as available and makes no request', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(store.isEnabled).toBe(false);
			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
			expect(store.getNodeTypeAvailability(RESTRICTED)).toEqual({
				name: RESTRICTED,
				available: true,
			});
		});
	});

	describe('when the instance reports no active modules', () => {
		beforeEach(() => {
			mocks.isModuleActive.mockReturnValue(undefined);
		});

		it('reports every type as available and makes no request', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(store.isEnabled).toBe(false);
			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});
	});

	describe('when the module is active', () => {
		it('returns the restricted entry with its scope and rule', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledWith(
				expect.objectContaining({ baseUrl: 'http://localhost' }),
				'project-a',
			);
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.getNodeTypeAvailability(RESTRICTED)).toEqual({
				name: RESTRICTED,
				available: false,
				scope: 'project',
				matchedRuleId: 'rule-1',
			});
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('reports allowed and unknown types as available', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(store.getNodeTypeAvailability(ALLOWED)).toEqual({ name: ALLOWED, available: true });
			expect(store.getNodeTypeAvailability(UNKNOWN)).toEqual({ name: UNKNOWN, available: true });
		});

		it('does not refetch the project that is already loaded', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.fetchForProject('project-a');

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(1);
		});

		it('joins a load of the same project that is still in flight', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await Promise.all([store.fetchForProject('project-a'), store.fetchForProject('project-a')]);

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(1);
			expect(store.loadedProjectId).toBe('project-a');
		});

		it('joins the reload, not the load that the reload replaced', async () => {
			let resolveFirst: (value: typeof PROJECT_A_RESPONSE) => void = () => {};
			mocks.fetchAvailableTypes
				.mockReturnValueOnce(new Promise((resolve) => (resolveFirst = resolve)))
				.mockResolvedValueOnce(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			const firstLoad = store.fetchForProject('project-a');
			await Promise.all([store.reload(), store.fetchForProject('project-a')]);

			expect(store.loadedProjectId).toBe('project-a');
			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(2);

			resolveFirst(PROJECT_A_RESPONSE);
			await firstLoad;
		});

		it('reloads the requested project', async () => {
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockResolvedValueOnce(PROJECT_B_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.reload();

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(2);
			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(false);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('keeps the loaded answer while a reload is in flight', async () => {
			const reload = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockReturnValueOnce(reload.promise);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			const pending = store.reload();

			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);

			reload.resolve(PROJECT_B_RESPONSE);
			await pending;

			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('ignores an older response for the same project after a reload', async () => {
			const first = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchAvailableTypes
				.mockReturnValueOnce(first.promise)
				.mockResolvedValueOnce(PROJECT_B_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			const pending = store.fetchForProject('project-a');
			await store.reload();
			first.resolve(PROJECT_A_RESPONSE);
			await pending;

			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(false);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('does not reload before a project was requested', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.reload();

			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
		});

		it('reflects the new project after a switch', async () => {
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockResolvedValueOnce(PROJECT_B_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.fetchForProject('project-b');

			expect(store.loadedProjectId).toBe('project-b');
			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(false);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('reports every type as available while a project switch is in flight', async () => {
			const deferredB = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockReturnValueOnce(deferredB.promise);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			const pendingB = store.fetchForProject('project-b');

			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
			expect(store.getNodeTypeAvailability(RESTRICTED)).toEqual({
				name: RESTRICTED,
				available: true,
			});

			deferredB.resolve(PROJECT_B_RESPONSE);
			await pendingB;

			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(false);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('discards a response for a project that is no longer requested', async () => {
			const deferredA = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchAvailableTypes
				.mockReturnValueOnce(deferredA.promise)
				.mockResolvedValueOnce(PROJECT_B_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			const pendingA = store.fetchForProject('project-a');
			await store.fetchForProject('project-b');
			deferredA.resolve(PROJECT_A_RESPONSE);
			await pendingA;

			expect(store.loadedProjectId).toBe('project-b');
			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(false);
			expect(store.isLoading).toBe(false);
		});

		it('discards an in-flight response when the user returns to the loaded project', async () => {
			const deferredB = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockReturnValueOnce(deferredB.promise);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			const pendingB = store.fetchForProject('project-b');
			await store.fetchForProject('project-a');
			deferredB.resolve(PROJECT_B_RESPONSE);
			await pendingB;

			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(ALLOWED)).toBe(true);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
			expect(store.isLoading).toBe(false);
		});

		it('degrades to available and logs when the request fails', async () => {
			mocks.fetchAvailableTypes.mockRejectedValue(new Error('endpoint failure'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(store.loadedProjectId).toBeNull();
			expect(store.isLoading).toBe(false);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('keeps the loaded answer when a reload of the same project fails', async () => {
			mocks.fetchAvailableTypes
				.mockResolvedValueOnce(PROJECT_A_RESPONSE)
				.mockRejectedValueOnce(new Error('endpoint failure'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.reload();

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(2);
			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(store.policyProject).toEqual(TEAM_PROJECT);
			expect(store.getNodeTypeAvailability(RESTRICTED)).toMatchObject({
				available: false,
				scope: 'project',
			});
		});

		it('keeps the loaded project when a reload cannot read it', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			mocks.getProject
				.mockResolvedValueOnce(TEAM_PROJECT)
				.mockRejectedValueOnce(new Error('endpoint failure'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.reload();

			expect(mocks.getProject).toHaveBeenCalledTimes(2);
			expect(store.policyProject).toEqual(TEAM_PROJECT);
		});

		it('retries after a failed request', async () => {
			mocks.fetchAvailableTypes
				.mockRejectedValueOnce(new Error('endpoint failure'))
				.mockResolvedValueOnce(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.fetchForProject('project-a');

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(2);
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('clears all state on reset', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			store.reset();

			expect(store.loadedProjectId).toBeNull();
			expect(store.policyProject).toBeNull();
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
		});

		it('loads the project together with its availability', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(mocks.getProject).toHaveBeenCalledWith(
				expect.objectContaining({ baseUrl: 'http://localhost' }),
				'project-a',
			);
			expect(store.policyProject).toEqual(TEAM_PROJECT);
		});

		it('keeps the availability when the caller cannot read the project', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			mocks.getProject.mockRejectedValue(new Error('Forbidden'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(store.policyProject).toBeNull();
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});
	});

	describe('credential types', () => {
		beforeEach(() => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			mocks.fetchAvailableCredentialTypes.mockResolvedValue(PROJECT_A_CREDENTIALS);
		});

		it('loads credential type availability together with the node types of the project', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(mocks.fetchAvailableCredentialTypes).toHaveBeenCalledWith(
				expect.objectContaining({ baseUrl: 'http://localhost' }),
				'project-a',
			);
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL)).toEqual({
				name: RESTRICTED_CREDENTIAL,
				available: false,
				scope: 'instance',
				matchedRuleId: 'rule-9',
			});
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(false);
			expect(store.getCredentialTypeAvailability(ALLOWED_CREDENTIAL).available).toBe(true);
			expect(store.getCredentialTypeAvailability('doesNotExistApi').available).toBe(true);
		});

		it('reports every credential type as available while a project switch is in flight', async () => {
			const deferredB = createDeferredPromise<AvailableCredentialTypesResponse>();
			mocks.fetchAvailableCredentialTypes
				.mockResolvedValueOnce(PROJECT_A_CREDENTIALS)
				.mockReturnValueOnce(deferredB.promise);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			const pendingB = store.fetchForProject('project-b');

			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(true);

			deferredB.resolve([]);
			await pendingB;

			expect(store.loadedProjectId).toBe('project-b');
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(true);
		});

		it('reloads both kinds for the requested project', async () => {
			mocks.fetchAvailableCredentialTypes
				.mockResolvedValueOnce(PROJECT_A_CREDENTIALS)
				.mockResolvedValueOnce([]);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(false);

			await store.reload();

			expect(mocks.fetchAvailableCredentialTypes).toHaveBeenCalledTimes(2);
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(true);
		});

		it('degrades both kinds to available when only the credential request fails', async () => {
			mocks.fetchAvailableCredentialTypes.mockRejectedValue(new Error('endpoint failure'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');

			expect(errorSpy).toHaveBeenCalledTimes(1);
			expect(store.loadedProjectId).toBeNull();
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(true);
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(true);
		});

		it('clears credential types on reset', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			store.reset();

			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(true);
		});
	});

	describe('sub-workflow checks', () => {
		const CHECK = {
			projectName: 'Child project',
			draft: [
				{
					kind: 'node-type-unavailable',
					checkId: 'node-type-availability',
					message: 'blocked',
					subject: RESTRICTED,
					subjectType: 'nodeType',
					scope: 'project',
				},
			],
			published: null,
		};

		it('loads a check once and answers it for that parent and sub-workflow only', async () => {
			mocks.fetchSubWorkflowPolicyCheck.mockResolvedValue(CHECK);
			const store = useTypeAvailabilityPoliciesStore();

			await Promise.all([
				store.fetchSubWorkflowCheck('parent', 'child'),
				store.fetchSubWorkflowCheck('parent', 'child'),
			]);
			await store.fetchSubWorkflowCheck('parent', 'child');

			expect(mocks.fetchSubWorkflowPolicyCheck).toHaveBeenCalledTimes(1);
			expect(mocks.fetchSubWorkflowPolicyCheck).toHaveBeenCalledWith(
				expect.anything(),
				'parent',
				'child',
			);
			expect(store.getSubWorkflowCheck('parent', 'child')).toEqual(CHECK);
			expect(store.getSubWorkflowCheck('other-parent', 'child')).toBeNull();
		});

		it('refetches a loaded check when forced', async () => {
			mocks.fetchSubWorkflowPolicyCheck.mockResolvedValueOnce(CHECK).mockResolvedValueOnce({
				draft: [],
				published: null,
			});
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchSubWorkflowCheck('parent', 'child');
			await store.fetchSubWorkflowCheck('parent', 'child', { force: true });

			expect(mocks.fetchSubWorkflowPolicyCheck).toHaveBeenCalledTimes(2);
			expect(store.getSubWorkflowCheck('parent', 'child')).toEqual({ draft: [], published: null });
		});

		it.each([404, 403])(
			'caches a %s as a refused call and does not ask again',
			async (httpStatusCode) => {
				mocks.fetchSubWorkflowPolicyCheck.mockRejectedValue(
					new ResponseError('refused', { httpStatusCode }),
				);
				const store = useTypeAvailabilityPoliciesStore();

				await store.fetchSubWorkflowCheck('parent', 'child');
				await store.fetchSubWorkflowCheck('parent', 'child');

				expect(mocks.fetchSubWorkflowPolicyCheck).toHaveBeenCalledTimes(1);
				expect(store.getSubWorkflowCheck('parent', 'child')).toBeNull();
				expect(store.hasSubWorkflowCheckFailed('parent', 'child')).toBe(false);
			},
		);

		it('marks a failed check and retries it on the next fetch', async () => {
			mocks.fetchSubWorkflowPolicyCheck
				.mockRejectedValueOnce(new ResponseError('failed', { httpStatusCode: 500 }))
				.mockResolvedValueOnce(CHECK);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchSubWorkflowCheck('parent', 'child');

			expect(store.hasSubWorkflowCheckFailed('parent', 'child')).toBe(true);
			expect(store.getSubWorkflowCheck('parent', 'child')).toBeNull();

			await store.fetchSubWorkflowCheck('parent', 'child');

			expect(mocks.fetchSubWorkflowPolicyCheck).toHaveBeenCalledTimes(2);
			expect(store.hasSubWorkflowCheckFailed('parent', 'child')).toBe(false);
			expect(store.getSubWorkflowCheck('parent', 'child')).toEqual(CHECK);
		});

		it('makes no request when the module is not active', async () => {
			mocks.isModuleActive.mockReturnValue(false);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchSubWorkflowCheck('parent', 'child');

			expect(mocks.fetchSubWorkflowPolicyCheck).not.toHaveBeenCalled();
		});

		it('drops an answer that arrives after a reset', async () => {
			const deferred = createDeferredPromise<typeof CHECK>();
			mocks.fetchSubWorkflowPolicyCheck.mockReturnValue(deferred.promise);
			const store = useTypeAvailabilityPoliciesStore();

			const pending = store.fetchSubWorkflowCheck('parent', 'child');
			store.reset();
			deferred.resolve(CHECK);
			await pending;

			expect(store.getSubWorkflowCheck('parent', 'child')).toBeNull();
		});
	});

	describe('reading a project through a workflow', () => {
		const forbidden = () => new ResponseError('Forbidden', { httpStatusCode: 403 });

		beforeEach(() => {
			// A user the workflow is shared with has no role in its home project.
			mocks.fetchAvailableTypes.mockRejectedValue(forbidden());
			mocks.fetchAvailableCredentialTypes.mockRejectedValue(forbidden());
			mocks.getProject.mockRejectedValue(forbidden());
			mocks.fetchWorkflowAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			mocks.fetchWorkflowAvailableCredentialTypes.mockResolvedValue(PROJECT_A_CREDENTIALS);
		});

		it('loads both kinds through the workflow and keys them by the project', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledWith(
				expect.anything(),
				'workflow-1',
			);
			expect(mocks.fetchWorkflowAvailableCredentialTypes).toHaveBeenCalledWith(
				expect.anything(),
				'workflow-1',
			);
			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.policyProject).toBeNull();
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(false);
		});

		it('reads through the workflow again when its source is restored', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_B_RESPONSE);
			mocks.fetchAvailableCredentialTypes.mockResolvedValue([]);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			const source = store.requestedSource;
			await store.fetchForProject('personal-project');
			await store.fetchForSource(source as AvailabilitySource);

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(2);
			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(1);
			expect(mocks.fetchAvailableTypes).toHaveBeenCalledWith(expect.anything(), 'personal-project');
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('reloads through the workflow', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			await store.reload();

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(2);
			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
		});

		it('does not join a load of the project that reads the project routes', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			const projectLoad = store.fetchForProject('project-a');
			const workflowLoad = store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			await Promise.all([projectLoad, workflowLoad]);

			expect(mocks.fetchAvailableTypes).toHaveBeenCalledTimes(1);
			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(1);
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('joins a load through a workflow when the project is asked for without it', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			const workflowLoad = store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			const projectLoad = store.fetchForProject('project-a');
			await Promise.all([workflowLoad, projectLoad]);

			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
			expect(store.requestedSource).toEqual({ projectId: 'project-a', workflowId: 'workflow-1' });
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('does not join a load through another workflow of the project', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			const first = store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			const second = store.fetchForProject('project-a', { workflowId: 'workflow-2' });
			await Promise.all([first, second]);

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenLastCalledWith(
				expect.anything(),
				'workflow-2',
			);
			expect(store.requestedSource).toEqual({ projectId: 'project-a', workflowId: 'workflow-2' });
		});

		it('keeps reading through the workflow after a request without it for the loaded project', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			await store.fetchForProject('project-a');
			await store.reload();

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(2);
			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
		});

		it('keeps the answer of a project already loaded through its own routes', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_A_RESPONSE);
			mocks.fetchAvailableCredentialTypes.mockResolvedValue(PROJECT_A_CREDENTIALS);
			mocks.getProject.mockResolvedValue(TEAM_PROJECT);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a');
			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });

			expect(mocks.fetchWorkflowAvailableTypes).not.toHaveBeenCalled();
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.requestedSource).toEqual({ projectId: 'project-a', workflowId: 'workflow-1' });
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
			expect(store.getCredentialTypeAvailability(RESTRICTED_CREDENTIAL).available).toBe(false);
		});

		it('retries through the workflow after its load failed', async () => {
			mocks.fetchWorkflowAvailableTypes.mockRejectedValueOnce(new Error('Network error'));
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			await store.fetchForProject('project-a');

			expect(mocks.fetchAvailableTypes).not.toHaveBeenCalled();
			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(2);
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});

		it('reads the project routes for a request without a workflow', async () => {
			mocks.fetchAvailableTypes.mockResolvedValue(PROJECT_B_RESPONSE);
			mocks.fetchAvailableCredentialTypes.mockResolvedValue([]);
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			await store.fetchForProject('personal-project');
			await store.fetchForProject('project-a');

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(1);
			expect(mocks.fetchAvailableTypes).toHaveBeenLastCalledWith(expect.anything(), 'project-a');
		});

		it('clears the source on reset', async () => {
			const store = useTypeAvailabilityPoliciesStore();

			await store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			store.reset();

			expect(store.requestedSource).toBeNull();
			expect(store.requestedProjectId).toBeNull();
		});

		it('does not join a load that a reset discarded', async () => {
			const deferred = createDeferredPromise<AvailableTypesResponse>();
			mocks.fetchWorkflowAvailableTypes.mockReturnValueOnce(deferred.promise);
			const store = useTypeAvailabilityPoliciesStore();

			const discarded = store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			store.reset();
			const fresh = store.fetchForProject('project-a', { workflowId: 'workflow-1' });
			deferred.resolve(PROJECT_A_RESPONSE);
			await Promise.all([discarded, fresh]);

			expect(mocks.fetchWorkflowAvailableTypes).toHaveBeenCalledTimes(2);
			expect(store.loadedProjectId).toBe('project-a');
			expect(store.isNodeTypeAvailable(RESTRICTED)).toBe(false);
		});
	});
});
