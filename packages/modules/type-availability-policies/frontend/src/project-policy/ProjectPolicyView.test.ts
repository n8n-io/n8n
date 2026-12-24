import type {
	ProjectTypeAccess,
	ProjectTypeAccessResponse,
	SetProjectTypeAccessDto,
} from '@n8n/api-types';
import { capabilities, capabilityRegistry, componentRegistry } from '@n8n/frontend-module-sdk';
import { createComponentRenderer, waitAllPromises } from '@n8n/frontend-test-utils';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { createDeferredPromise } from '@n8n/utils/promise/deferred-promise';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent, screen, waitFor, within } from '@testing-library/vue';
import type { INodeTypeDescription } from 'n8n-workflow';
import { getActivePinia } from 'pinia';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';

import ProjectPolicyView from './ProjectPolicyView.vue';
import { blockedByInstance, mockProjectPolicy, typeAccessSelectStub } from '../__tests__/mocks';
import { findPopupItem, MENU_ITEM, popupLabels } from '../__tests__/popups';
import {
	accessFilter,
	allRowsCheckbox,
	hoverTooltipTrigger,
	policyTableCells,
	rowCheckbox,
} from '../__tests__/table';
import type {
	CredentialTypeSummary,
	InstancePolicy,
	NodeTypeSummary,
	ProjectPolicy,
} from '../type-availability-policies.api';
import {
	INSTANCE_POLICY_VIEW,
	POLICIES_LANDING_VIEW,
	type RestrictedTypeKind,
} from '../type-availability-policies.constants';
import { useRestrictReviewStore } from '../policy-access/restrict-review/restrict-review.store';
import { useTypeAvailabilityPoliciesStore } from '../type-availability-policies.store';

const mocks = vi.hoisted(() => ({
	push: vi.fn(),
	replace: vi.fn(),
	fetchProjectPolicies: vi.fn(),
	deleteProjectPolicy: vi.fn(),
	confirm: vi.fn(),
	fetchProjectPolicy: vi.fn(),
	fetchProjectAccess: vi.fn(),
	fetchProjectTypeUsage: vi.fn(),
	fetchNodeTypeUsage: vi.fn(),
	setProjectTypeAccess: vi.fn(),
	fetchNodeTypeSummaries: vi.fn(),
	fetchCredentialTypeSummaries: vi.fn(),
	showError: vi.fn(),
	showMessage: vi.fn(),
}));

const { track } = vi.hoisted(() => ({ track: vi.fn() }));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

const route = reactive({
	params: { teamProjectId: 'security' },
	query: {} as Record<string, string>,
});

vi.mock('vue-router', () => ({
	useRoute: () => route,
	useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

vi.mock('../type-availability-policies.api', () => mocks);

vi.mock('@n8n/design-system/legacy', async (importOriginal) => ({
	...(await importOriginal()),
	useMessage: () => ({ confirm: mocks.confirm }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: mocks.showError, showMessage: mocks.showMessage }),
}));

const SLACK = 'n8n-nodes-base.slack';
const SLACK_TRIGGER = 'n8n-nodes-base.slackTrigger';
const TELEGRAM = 'n8n-nodes-base.telegram';
const NOTION = 'n8n-nodes-base.notion';
const SLACK_API = 'slackApi';
const NOTION_API = 'notionApi';

const LOCKED_TOOLTIP = 'Restricted by the instance policy. Only an instance admin can change it.';

const nodeSummary = (displayName: string): NodeTypeSummary => ({ displayName, hidden: false });

const DENY_SLACK: InstancePolicy<'node'>['rules'][number] = {
	id: 'deny-slack',
	selector: { kind: 'name', value: SLACK },
	action: 'deny',
};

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
	blockedAllow = false,
): ProjectTypeAccess => ({
	name,
	access,
	scope,
	matchedRuleId: scope === 'project' && access === 'deny' ? 'deny-slack' : null,
	optInAvailable: false,
	blockedAllow,
	instanceAccess: access === 'deny' && scope === 'instance' ? 'deny' : 'allow',
});

const access = (projectVersion: number, types: ProjectTypeAccess[]): ProjectTypeAccessResponse => ({
	instanceVersion: 1,
	projectVersion,
	types,
});

const NODE_TYPES = [
	type(SLACK, 'allow', 'instance'),
	type(SLACK_TRIGGER, 'allow', 'instance'),
	type(TELEGRAM, 'deny', 'instance'),
];

const CREDENTIAL_TYPES = [
	type(SLACK_API, 'allow', 'instance'),
	type(NOTION_API, 'deny', 'instance'),
];

/** The access of `types` after `changes`: a restriction is the project's own, an inherit removes it. */
const applied = (types: ProjectTypeAccess[], changes: SetProjectTypeAccessDto['changes']) =>
	types.map((entry) => {
		const change = changes.find(({ type: name }) => name === entry.name);
		if (!change) return entry;
		return change.access === 'deny'
			? type(entry.name, 'deny', 'project')
			: type(entry.name, 'allow', 'instance');
	});

const written = (saved: ProjectPolicy<'node'>, types: ProjectTypeAccess[]) => ({
	...saved,
	access: access(saved.version, types),
});

/** Each save returns `saved` and the access of the types after its changes. */
const savesAs = (saved: ProjectPolicy<'node'>) =>
	mocks.setProjectTypeAccess.mockImplementation(
		async (
			_context: unknown,
			kind: RestrictedTypeKind,
			_projectId: string,
			{ changes }: SetProjectTypeAccessDto,
		) => written(saved, applied(kind === 'node' ? NODE_TYPES : CREDENTIAL_TYPES, changes)),
	);

const renderView = createComponentRenderer(ProjectPolicyView);

const VERSIONS = { nodeTypesVersion: 3, credentialTypesVersion: 0 };

const rulesOf = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `r${i}` }));

/** The dialog reports the rules of both kinds together. */
function policiesWith(versions: typeof VERSIONS, nodeRuleCount: number, credentialRuleCount = 0) {
	return {
		node: {
			scopeId: 'node-scope',
			defaultAction: 'allow',
			version: versions.nodeTypesVersion,
			rules: rulesOf(nodeRuleCount),
		},
		credential: {
			scopeId: 'credential-scope',
			defaultAction: 'allow',
			version: versions.credentialTypesVersion,
			rules: rulesOf(credentialRuleCount),
		},
	};
}
const POLICIES = policiesWith(VERSIONS, 4, 3);

function renderWithScopes(
	scopes: Array<'nodeTypePolicy:manage' | 'credentialTypePolicy:manage'> = [
		'nodeTypePolicy:manage',
		'credentialTypePolicy:manage',
	],
) {
	const pinia = createTestingPinia({ stubActions: false });
	useSettingsStore().isModuleActive = vi.fn(() => true);
	useRBACStore().setGlobalScopes(scopes);
	vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
	return renderView({ pinia });
}

const renderPage = () => renderWithScopes(['nodeTypePolicy:manage', 'credentialTypePolicy:manage']);

async function openDeleteItem(view: ReturnType<typeof renderWithScopes>) {
	await userEvent.click(await view.findByRole('button', { name: 'Policy actions' }));
	return await findPopupItem(MENU_ITEM, 'Delete policy');
}

/** "Delete policy" turns on only after the versions are read, so this waits for that first. */
async function confirmDelete(
	view: ReturnType<typeof renderWithScopes>,
	answer: 'confirm' | 'cancel' = 'confirm',
) {
	mocks.confirm.mockResolvedValue(answer);
	const item = await openDeleteItem(view);
	await waitFor(() => expect(item).not.toHaveAttribute('data-disabled'));
	await userEvent.click(item);
}

/** Holds the delete request open until the test settles it. */
function deferDelete() {
	let settle!: { resolve: () => void; reject: (error: unknown) => void };
	mocks.deleteProjectPolicy.mockReturnValue(
		new Promise<void>((resolve, reject) => {
			settle = { resolve, reject };
		}),
	);
	return settle;
}

const { accessCell, usageCells, setByCell, pickAccess } = policyTableCells(SLACK);

/** Answers the impact review that opens before a type that the project uses is restricted. */
async function answerReview(button: string) {
	const review = (await screen.findByTestId('restrict-review-dialog')).closest('[role]');
	if (!(review instanceof HTMLElement)) throw new Error('The review was not rendered');
	await userEvent.click(within(review).getByRole('button', { name: button }));
}

/** Selects the rows with these names and clicks Restrict in the bulk bar. */
async function restrictSelected(names: string[]) {
	for (const name of names) await userEvent.click(rowCheckbox(screen.getByRole, name));
	await userEvent.click(
		within(screen.getByTestId('selected-items-info')).getByRole('button', { name: 'Restrict' }),
	);
}

const setByOf = (getByTestId: (id: string) => HTMLElement, name: string) =>
	setByCell(getByTestId, name).textContent?.trim();

describe('ProjectPolicyView', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		route.params = { teamProjectId: 'security' };
		route.query = {};
		mocks.fetchProjectPolicies.mockResolvedValue({
			projects: [
				mockProjectPolicy({ projectId: 'security', name: 'Security Engineering', hasPolicy: true }),
				// A project that the admin moves to, because a link to an unknown project leaves the page.
				mockProjectPolicy({ projectId: 'other', name: 'Other', hasPolicy: true }),
			],
		});
		mocks.fetchProjectPolicy.mockResolvedValue(policy(1));
		mocks.fetchProjectTypeUsage.mockResolvedValue({
			[SLACK]: { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 },
		});
		// The instance counts differ, so a review that showed them would fail the project tests.
		mocks.fetchNodeTypeUsage.mockResolvedValue({
			[SLACK]: { uses: 40, workflows: 30, activeWorkflows: 20, projects: 9 },
		});
		mocks.deleteProjectPolicy.mockResolvedValue(undefined);
		mocks.fetchProjectAccess.mockImplementation(
			async (_context: unknown, kind: RestrictedTypeKind) =>
				access(1, kind === 'node' ? NODE_TYPES : CREDENTIAL_TYPES),
		);
		savesAs(policy(2));
		mocks.fetchNodeTypeSummaries.mockResolvedValue(
			new Map([
				[SLACK, nodeSummary('Slack')],
				[SLACK_TRIGGER, nodeSummary('Slack Trigger')],
				[TELEGRAM, nodeSummary('Telegram')],
			]),
		);
		mocks.fetchCredentialTypeSummaries.mockResolvedValue(
			new Map<string, CredentialTypeSummary>([
				[SLACK_API, { displayName: 'Slack API' }],
				[NOTION_API, { displayName: 'Notion API' }],
			]),
		);
	});

	it('names the page after the project from a direct link', async () => {
		const { findByText } = renderPage();

		expect(await findByText('Security Engineering policy')).toBeInTheDocument();
		expect(
			await findByText(
				'Starts from the instance policy. Restrict nodes and credentials for this project, or allow the ones left for projects to decide.',
			),
		).toBeInTheDocument();
	});

	it('goes back to the landing page', async () => {
		const { getByText } = renderPage();

		await fireEvent.click(getByText('Node and credential policies'));

		expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW });
	});

	it('goes back to the landing page for a project that the list does not have', async () => {
		route.params = { teamProjectId: 'unknown' };

		renderPage();

		await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }));
		route.params = { teamProjectId: 'security' };
	});

	it.each(['nodeTypePolicy:manage', 'credentialTypePolicy:manage'] as const)(
		'redirects a user with only %s to the instance policy page',
		(scope) => {
			const { queryByRole, queryByTestId } = renderWithScopes([scope]);

			expect(mocks.replace).toHaveBeenCalledWith({ name: INSTANCE_POLICY_VIEW });
			expect(mocks.fetchProjectPolicies).not.toHaveBeenCalled();
			expect(mocks.fetchProjectPolicy).not.toHaveBeenCalled();
			expect(queryByRole('button', { name: 'Policy actions' })).not.toBeInTheDocument();
			expect(queryByTestId('project-policy-view')).not.toBeInTheDocument();
		},
	);

	describe('delete policy', () => {
		const servePolicies = (policies: ReturnType<typeof policiesWith>) =>
			mocks.fetchProjectPolicy.mockImplementation(
				async (_context: unknown, _projectId: string, kind: RestrictedTypeKind) => policies[kind],
			);

		beforeEach(() => {
			servePolicies(POLICIES);
		});

		// The save of the node scope that `policiesWith` serves.
		const NODE_SAVED = { ...policy(2, [DENY_SLACK]), scopeId: 'node-scope' };

		/** The policies after another admin deleted the project policy and added it again. */
		const addedAgain = (policies: ReturnType<typeof policiesWith>) => ({
			node: { ...policies.node, scopeId: 'node-scope-2' },
			credential: { ...policies.credential, scopeId: 'credential-scope-2' },
		});

		/** Restricts Slack in the table and answers the review. */
		async function restrictSlack(view: ReturnType<typeof renderWithScopes>) {
			await view.findByText('Slack');
			await pickAccess(view.getByTestId, 'Restricted', SLACK);
			await answerReview('Restrict');
		}

		it('turns the action off with a reason when the project has no policy', async () => {
			mocks.fetchProjectPolicies.mockResolvedValue({
				projects: [
					mockProjectPolicy({
						projectId: 'security',
						name: 'Security Engineering',
						hasPolicy: false,
					}),
				],
			});
			const view = renderWithScopes();

			const item = await openDeleteItem(view);

			expect(item).toHaveAttribute('data-disabled');
			await userEvent.hover(item);
			expect(
				await view.findByText(
					'This project follows the instance policy. It has no policy to delete.',
				),
			).toBeInTheDocument();
		});

		it('keeps the action off and says why when the versions cannot be read', async () => {
			const error = new Error('offline');
			mocks.fetchProjectPolicy.mockRejectedValue(error);
			const view = renderWithScopes();

			await waitFor(() =>
				expect(mocks.showError).toHaveBeenCalledWith(error, 'Could not load the policy'),
			);
			expect(mocks.showError).toHaveBeenCalledTimes(1);
			expect(await openDeleteItem(view)).toHaveAttribute('data-disabled');
		});

		it('asks before it deletes and sends nothing when the admin cancels', async () => {
			await confirmDelete(renderWithScopes(), 'cancel');

			await waitFor(() =>
				expect(mocks.confirm).toHaveBeenCalledWith(
					"Security Engineering follows the instance policy again: its 7 rules are removed. This can't be undone.",
					'Delete the Security Engineering policy?',
					expect.objectContaining({ confirmButtonText: 'Delete policy' }),
				),
			);
			expect(mocks.deleteProjectPolicy).not.toHaveBeenCalled();
			expect(mocks.push).not.toHaveBeenCalled();
		});

		it.each([
			[0, "Security Engineering follows the instance policy again. This can't be undone."],
			[
				1,
				"Security Engineering follows the instance policy again: its 1 rule is removed. This can't be undone.",
			],
		])('says that the delete removes the %i rules of the policy', async (ruleCount, text) => {
			servePolicies(policiesWith(VERSIONS, ruleCount));

			await confirmDelete(renderWithScopes(), 'cancel');

			await waitFor(() =>
				expect(mocks.confirm).toHaveBeenCalledWith(text, expect.any(String), expect.any(Object)),
			);
		});

		it('sends the versions read on load, confirms and opens the landing page', async () => {
			await confirmDelete(renderWithScopes());

			await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }));
			expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(
				expect.anything(),
				'security',
				VERSIONS,
			);
			expect(mocks.showMessage).toHaveBeenCalledWith({
				type: 'success',
				title: 'Security Engineering policy deleted',
				keepTitleCase: true,
				message: 'The project follows the instance policy again.',
			});
		});

		it('turns the action off while the delete runs', async () => {
			const request = deferDelete();
			const view = renderWithScopes();
			await confirmDelete(view);
			await waitFor(() => expect(mocks.deleteProjectPolicy).toHaveBeenCalled());

			expect(await openDeleteItem(view)).toHaveAttribute('data-disabled');

			request.resolve();
			await waitFor(() => expect(mocks.push).toHaveBeenCalled());
		});

		it('stays on the page it opened when the admin left before the delete ended', async () => {
			const request = deferDelete();
			await confirmDelete(renderWithScopes());
			await waitFor(() => expect(mocks.deleteProjectPolicy).toHaveBeenCalled());

			route.params.teamProjectId = 'other';
			request.resolve();

			await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
			expect(mocks.push).not.toHaveBeenCalled();
		});

		it('reads the policy of the new project when only the project in the URL changes', async () => {
			const MARKETING_VERSIONS = { nodeTypesVersion: 8, credentialTypesVersion: 2 };
			mocks.fetchProjectPolicies.mockResolvedValue({
				projects: [
					mockProjectPolicy({
						projectId: 'security',
						name: 'Security Engineering',
						hasPolicy: true,
					}),
					mockProjectPolicy({ projectId: 'marketing', name: 'Marketing Ops', hasPolicy: true }),
				],
			});
			const securityRead = createDeferredPromise();
			mocks.fetchProjectPolicy.mockImplementation(
				async (_context: unknown, projectId: string, kind: RestrictedTypeKind) => {
					if (projectId === 'security') {
						await securityRead.promise;
						return POLICIES[kind];
					}
					return policiesWith(MARKETING_VERSIONS, 1)[kind];
				},
			);
			const view = renderWithScopes();
			await waitFor(() => expect(mocks.fetchProjectPolicy).toHaveBeenCalledTimes(2));

			route.params.teamProjectId = 'marketing';
			await waitFor(() => expect(mocks.fetchProjectPolicy).toHaveBeenCalledTimes(4));
			securityRead.resolve();
			await confirmDelete(view);

			expect(mocks.confirm).toHaveBeenCalledWith(
				"Marketing Ops follows the instance policy again: its 1 rule is removed. This can't be undone.",
				'Delete the Marketing Ops policy?',
				expect.any(Object),
			);
			await waitFor(() =>
				expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(
					expect.anything(),
					'marketing',
					MARKETING_VERSIONS,
				),
			);
		});

		it('reads the policy again and sends the new versions when another admin changed it', async () => {
			const newVersions = { nodeTypesVersion: 4, credentialTypesVersion: 0 };
			mocks.deleteProjectPolicy.mockImplementationOnce(async () => {
				servePolicies(policiesWith(newVersions, 7));
				throw new ResponseError('The node types policy scope has changed', {
					httpStatusCode: 409,
				});
			});
			const view = renderWithScopes();
			await confirmDelete(view);

			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'warning', title: 'The policy changed' }),
				),
			);
			expect(mocks.fetchProjectPolicies).toHaveBeenCalledTimes(2);
			expect(mocks.push).not.toHaveBeenCalled();

			await waitFor(() => expect(mocks.fetchProjectPolicy).toHaveBeenCalledTimes(4));
			await confirmDelete(view);

			await waitFor(() =>
				expect(mocks.deleteProjectPolicy).toHaveBeenLastCalledWith(
					expect.anything(),
					'security',
					newVersions,
				),
			);
		});

		it('keeps the action off when the read after a change fails', async () => {
			mocks.deleteProjectPolicy.mockImplementation(async () => {
				mocks.fetchProjectPolicy.mockRejectedValue(new Error('offline'));
				throw new ResponseError('The node types policy scope has changed', {
					httpStatusCode: 409,
				});
			});
			const view = renderWithScopes();
			await confirmDelete(view);

			await waitFor(() =>
				expect(mocks.showError).toHaveBeenCalledWith(
					expect.any(Error),
					'Could not load the policy',
				),
			);

			expect(await openDeleteItem(view)).toHaveAttribute('data-disabled');
		});

		it('says that nothing was deleted but does not reload a page that the admin left', async () => {
			const request = deferDelete();
			await confirmDelete(renderWithScopes());
			await waitFor(() => expect(mocks.deleteProjectPolicy).toHaveBeenCalled());

			route.params.teamProjectId = 'other';
			request.reject(new ResponseError('changed', { httpStatusCode: 409 }));

			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith({
					type: 'warning',
					title: 'The policy changed',
					message: 'Another admin changed this policy, so nothing was deleted.',
				}),
			);
			expect(mocks.fetchProjectPolicies).toHaveBeenCalledTimes(1);
			expect(mocks.fetchProjectPolicy.mock.calls.map(([, projectId]) => projectId)).toEqual([
				'security',
				'security',
				'other',
				'other',
			]);
		});

		it('opens the landing page when another admin already deleted the policy', async () => {
			mocks.deleteProjectPolicy.mockRejectedValue(
				new ResponseError('Project has no policy: security', { httpStatusCode: 404 }),
			);
			await confirmDelete(renderWithScopes());

			await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }));
			expect(mocks.showMessage).toHaveBeenCalledWith(
				expect.objectContaining({ type: 'warning', title: 'The project has no policy' }),
			);
			expect(mocks.fetchProjectPolicies).toHaveBeenCalledTimes(1);
			expect(mocks.fetchProjectPolicy).toHaveBeenCalledTimes(2);
		});

		it('stays where the admin went when the policy was already deleted', async () => {
			const request = deferDelete();
			await confirmDelete(renderWithScopes());
			await waitFor(() => expect(mocks.deleteProjectPolicy).toHaveBeenCalled());

			route.params.teamProjectId = 'other';
			request.reject(new ResponseError('no policy', { httpStatusCode: 404 }));

			await waitFor(() => expect(mocks.showMessage).toHaveBeenCalled());
			expect(mocks.push).not.toHaveBeenCalled();
		});

		it('shows any other failure and stays on the page', async () => {
			const error = new ResponseError('Server error', { httpStatusCode: 500 });
			mocks.deleteProjectPolicy.mockRejectedValue(error);
			const view = renderWithScopes();
			await confirmDelete(view);

			await waitFor(() =>
				expect(mocks.showError).toHaveBeenCalledWith(error, 'Could not delete the policy'),
			);
			expect(mocks.push).not.toHaveBeenCalled();
			expect(await openDeleteItem(view)).not.toHaveAttribute('data-disabled');
		});

		describe("after the admin's own save", () => {
			beforeEach(() => {
				servePolicies(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 3));
				savesAs(NODE_SAVED);
			});

			/** Renders the page, restricts Slack and waits until the save ends. */
			async function renderAfterOwnSave() {
				const view = renderWithScopes();
				await restrictSlack(view);
				await waitFor(() => expect(setByOf(view.getByTestId, SLACK)).toBe('This project'));
				return view;
			}

			it("counts the rules and sends the versions that the admin's own save returned", async () => {
				const view = await renderAfterOwnSave();

				await confirmDelete(view);

				await waitFor(() =>
					expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }),
				);
				expect(mocks.confirm).toHaveBeenCalledWith(
					"Security Engineering follows the instance policy again: its 4 rules are removed. This can't be undone.",
					expect.any(String),
					expect.any(Object),
				);
				expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'security', {
					nodeTypesVersion: 2,
					credentialTypesVersion: 1,
				});
			});

			it('sends the saved version, and reads the policy again when another admin changed it after the save', async () => {
				mocks.deleteProjectPolicy.mockImplementationOnce(async () => {
					servePolicies(policiesWith({ nodeTypesVersion: 5, credentialTypesVersion: 1 }, 2, 3));
					throw new ResponseError('changed', { httpStatusCode: 409 });
				});
				const view = await renderAfterOwnSave();

				await confirmDelete(view);

				await waitFor(() =>
					expect(mocks.showMessage).toHaveBeenCalledWith(
						expect.objectContaining({ type: 'warning', title: 'The policy changed' }),
					),
				);
				expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'security', {
					nodeTypesVersion: 2,
					credentialTypesVersion: 1,
				});
				expect(mocks.push).not.toHaveBeenCalled();

				await confirmDelete(view);

				await waitFor(() =>
					expect(mocks.deleteProjectPolicy).toHaveBeenLastCalledWith(
						expect.anything(),
						'security',
						{
							nodeTypesVersion: 5,
							credentialTypesVersion: 1,
						},
					),
				);
			});

			it('counts the rules of a policy added again after the delete when the page opens again', async () => {
				const view = await renderAfterOwnSave();
				await confirmDelete(view);
				await waitFor(() =>
					expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }),
				);
				view.unmount();
				servePolicies(
					addedAgain(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 0)),
				);

				await confirmDelete(renderView({ pinia: getActivePinia() }));

				expect(mocks.confirm).toHaveBeenLastCalledWith(
					"Security Engineering follows the instance policy again. This can't be undone.",
					expect.any(String),
					expect.any(Object),
				);
				await waitFor(() =>
					expect(mocks.deleteProjectPolicy).toHaveBeenLastCalledWith(
						expect.anything(),
						'security',
						{
							nodeTypesVersion: 1,
							credentialTypesVersion: 1,
						},
					),
				);
			});

			it('deletes on the second try when another admin deleted the policy and added it again while the page was open', async () => {
				mocks.deleteProjectPolicy.mockImplementationOnce(async () => {
					servePolicies(
						addedAgain(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 2)),
					);
					throw new ResponseError('changed', { httpStatusCode: 409 });
				});
				const view = await renderAfterOwnSave();

				await confirmDelete(view);

				await waitFor(() =>
					expect(mocks.showMessage).toHaveBeenCalledWith(
						expect.objectContaining({ type: 'warning', title: 'The policy changed' }),
					),
				);
				expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'security', {
					nodeTypesVersion: 2,
					credentialTypesVersion: 1,
				});

				await confirmDelete(view);

				expect(mocks.confirm).toHaveBeenLastCalledWith(
					"Security Engineering follows the instance policy again: its 2 rules are removed. This can't be undone.",
					expect.any(String),
					expect.any(Object),
				);
				await waitFor(() =>
					expect(mocks.deleteProjectPolicy).toHaveBeenLastCalledWith(
						expect.anything(),
						'security',
						{
							nodeTypesVersion: 1,
							credentialTypesVersion: 1,
						},
					),
				);
			});
		});

		it('keeps the action off while a save runs', async () => {
			servePolicies(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 3));
			const save = createDeferredPromise<ReturnType<typeof written>>();
			mocks.setProjectTypeAccess.mockReturnValueOnce(save.promise);
			const view = renderWithScopes();
			await restrictSlack(view);
			await waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalled());

			const item = await openDeleteItem(view);
			expect(item).toHaveAttribute('data-disabled');

			save.resolve(written(NODE_SAVED, applied(NODE_TYPES, [{ type: SLACK, access: 'deny' }])));

			await waitFor(() => expect(item).not.toHaveAttribute('data-disabled'));
		});

		it('asks again with the saved count when a save ends while the confirmation is open', async () => {
			servePolicies(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 3));
			savesAs(NODE_SAVED);
			const view = renderWithScopes();
			await view.findByText('Slack');
			const firstAnswer = createDeferredPromise<'confirm'>();
			mocks.confirm.mockReturnValueOnce(firstAnswer.promise).mockResolvedValue('confirm');
			const item = await openDeleteItem(view);
			await waitFor(() => expect(item).not.toHaveAttribute('data-disabled'));
			await userEvent.click(item);
			await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));

			await restrictSlack(view);
			await waitFor(() => expect(setByOf(view.getByTestId, SLACK)).toBe('This project'));
			firstAnswer.resolve('confirm');

			await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }));
			expect(mocks.confirm).toHaveBeenCalledTimes(2);
			expect(mocks.confirm).toHaveBeenNthCalledWith(
				1,
				"Security Engineering follows the instance policy again: its 3 rules are removed. This can't be undone.",
				expect.any(String),
				expect.any(Object),
			);
			expect(mocks.confirm).toHaveBeenNthCalledWith(
				2,
				"Security Engineering follows the instance policy again: its 4 rules are removed. This can't be undone.",
				expect.any(String),
				expect.any(Object),
			);
			expect(mocks.deleteProjectPolicy).toHaveBeenCalledTimes(1);
			expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'security', {
				nodeTypesVersion: 2,
				credentialTypesVersion: 1,
			});
		});

		/**
		 * Opens the confirmation, restricts Slack while it is open, and confirms while the save
		 * still runs. The save ends when the test resolves `save`.
		 */
		async function confirmWhileSaveRuns() {
			servePolicies(policiesWith({ nodeTypesVersion: 1, credentialTypesVersion: 1 }, 0, 3));
			const save = createDeferredPromise<ReturnType<typeof written>>();
			mocks.setProjectTypeAccess.mockReturnValueOnce(save.promise);
			const view = renderWithScopes();
			await view.findByText('Slack');
			const firstAnswer = createDeferredPromise<'confirm'>();
			mocks.confirm.mockReturnValueOnce(firstAnswer.promise).mockResolvedValue('confirm');
			const item = await openDeleteItem(view);
			await waitFor(() => expect(item).not.toHaveAttribute('data-disabled'));
			await userEvent.click(item);
			await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
			await restrictSlack(view);
			await waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalled());
			firstAnswer.resolve('confirm');
			await waitAllPromises();
			return { view, save };
		}

		it('waits for a save that still runs when the admin confirms, and then asks again', async () => {
			const { save } = await confirmWhileSaveRuns();

			expect(mocks.deleteProjectPolicy).not.toHaveBeenCalled();
			expect(mocks.confirm).toHaveBeenCalledTimes(1);

			save.resolve(written(NODE_SAVED, applied(NODE_TYPES, [{ type: SLACK, access: 'deny' }])));

			await waitFor(() => expect(mocks.push).toHaveBeenCalledWith({ name: POLICIES_LANDING_VIEW }));
			expect(mocks.confirm).toHaveBeenCalledTimes(2);
			expect(mocks.confirm).toHaveBeenLastCalledWith(
				"Security Engineering follows the instance policy again: its 4 rules are removed. This can't be undone.",
				expect.any(String),
				expect.any(Object),
			);
			expect(mocks.deleteProjectPolicy).toHaveBeenCalledTimes(1);
			expect(mocks.deleteProjectPolicy).toHaveBeenCalledWith(expect.anything(), 'security', {
				nodeTypesVersion: 2,
				credentialTypesVersion: 1,
			});
		});

		it('does not ask again or delete when the admin leaves the page while the delete waits for the save', async () => {
			const { view, save } = await confirmWhileSaveRuns();

			view.unmount();
			// The landing page has no project in its URL.
			route.params.teamProjectId = '';
			save.resolve(written(NODE_SAVED, applied(NODE_TYPES, [{ type: SLACK, access: 'deny' }])));
			await waitAllPromises();

			expect(mocks.confirm).toHaveBeenCalledTimes(1);
			expect(mocks.deleteProjectPolicy).not.toHaveBeenCalled();
		});
	});

	it('cancels the open review and each review that still loads when the admin leaves', async () => {
		const { findByText, unmount } = renderPage();
		await findByText('Slack');
		const cancelAll = vi.spyOn(useRestrictReviewStore(), 'cancelAll');

		unmount();

		expect(cancelAll).toHaveBeenCalledTimes(1);
	});

	describe('Nodes tab', () => {
		it('lists each node type with its access and who sets it', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed');
			expect(setByOf(getByTestId, SLACK)).toBe('Instance');
			expect(accessCell(getByTestId, TELEGRAM)).toHaveTextContent('Restricted');
			expect(setByOf(getByTestId, TELEGRAM)).toBe('Locked by instance');
		});

		it('shows the usage of each type in this project', async () => {
			const { findByText, getByTestId, getByRole } = renderPage();
			await findByText('Slack');

			for (const name of ['Uses', 'Workflows', 'Active workflows']) {
				expect(getByRole('columnheader', { name })).toBeInTheDocument();
			}
			// A type with no entry has no usage.
			await waitFor(() => expect(usageCells(getByTestId, SLACK)).toEqual(['3', '2', '1']));
			expect(usageCells(getByTestId, TELEGRAM)).toEqual(['0', '0', '0']);
			expect(setByCell(getByTestId, SLACK)).toHaveTextContent('Instance');
			expect(setByCell(getByTestId, TELEGRAM)).toHaveTextContent('Locked by instance');
			expect(mocks.fetchProjectTypeUsage).toHaveBeenCalledWith(
				expect.anything(),
				'node',
				'security',
			);
		});

		it('shows no usage value when the counts do not load', async () => {
			mocks.fetchProjectTypeUsage.mockRejectedValue(new Error('offline'));
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await waitFor(() => expect(mocks.fetchProjectTypeUsage).toHaveBeenCalled());
			expect(usageCells(getByTestId, SLACK)).toEqual(['—', '—', '—']);
		});

		it('restricts a type, and shows it as set by this project', async () => {
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await pickAccess(getByTestId, 'Restricted', SLACK);
			await answerReview('Restrict');

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'security',
					{ changes: [{ type: SLACK, access: 'deny' }], version: 1 },
				),
			);
			await waitFor(() => expect(setByOf(getByTestId, SLACK)).toBe('This project'));
			expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Restricted');
			// The trigger is another type, so the rule on Slack does not change it.
			expect(setByOf(getByTestId, SLACK_TRIGGER)).toBe('Instance');
		});

		it('does not show a change of the last project on the next one', async () => {
			mocks.fetchProjectPolicies.mockResolvedValue({
				projects: [
					mockProjectPolicy({
						projectId: 'security',
						name: 'Security Engineering',
						hasPolicy: true,
					}),
					mockProjectPolicy({ projectId: 'other', name: 'Other', hasPolicy: true }),
				],
			});
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');
			await pickAccess(getByTestId, 'Restricted', SLACK);
			await answerReview('Restrict');
			// The save ends before the route changes, so it does not end on the next project.
			await waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1));
			await waitFor(() => expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Restricted'));

			route.params.teamProjectId = 'other';

			await waitFor(() =>
				expect(mocks.fetchProjectAccess).toHaveBeenCalledWith(expect.anything(), 'node', 'other'),
			);
			await waitFor(() => expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed'));
		});

		it('shows the usage in this project before it restricts a type that the project uses', async () => {
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await pickAccess(getByTestId, 'Restricted', SLACK);

			expect(
				await screen.findByText(
					"Users in this project won't be able to add or use this node. It's currently used in:",
				),
			).toBeInTheDocument();
			expect(screen.getByText('3 uses across 2 workflows')).toBeInTheDocument();
			expect(screen.getByText('1 active workflow')).toBeInTheDocument();
			expect(mocks.fetchNodeTypeUsage).not.toHaveBeenCalled();
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();

			await answerReview('Restrict');

			await waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1));
		});

		it('keeps the access of the type when the admin cancels the review', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await pickAccess(getByTestId, 'Restricted', SLACK);
			await answerReview('Cancel');

			await waitFor(() =>
				expect(screen.queryByTestId('restrict-review-dialog')).not.toBeInTheDocument(),
			);
			expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed');
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('restricts a type that the project does not use without a review', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack Trigger');

			await pickAccess(getByTestId, 'Restricted', SLACK_TRIGGER);

			await waitFor(() => expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1));
			expect(screen.queryByTestId('restrict-review-dialog')).not.toBeInTheDocument();
		});

		it('drops an open review when the project changes', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');
			await pickAccess(getByTestId, 'Restricted', SLACK);
			await screen.findByTestId('restrict-review-dialog');

			route.params.teamProjectId = 'other';

			await waitFor(() =>
				expect(screen.queryByTestId('restrict-review-dialog')).not.toBeInTheDocument(),
			);
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('drops a restriction whose counts still load when the project changes', async () => {
			const counts = createDeferredPromise<Record<string, unknown>>();
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');
			await waitFor(() => expect(mocks.fetchProjectTypeUsage).toHaveBeenCalled());
			mocks.fetchProjectTypeUsage.mockReturnValue(counts.promise);
			await pickAccess(getByTestId, 'Restricted', SLACK);

			route.params.teamProjectId = 'other';
			await waitFor(() =>
				expect(mocks.fetchProjectAccess).toHaveBeenCalledWith(expect.anything(), 'node', 'other'),
			);
			counts.resolve({ [SLACK]: { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 } });

			const review = useRestrictReviewStore();
			await waitFor(() => expect(review.isChecking('node', SLACK)).toBe(false));
			expect(review.request).toBeNull();
			expect(screen.queryByTestId('restrict-review-dialog')).not.toBeInTheDocument();
			await waitFor(() => expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed'));
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('drops a restriction whose counts still load when the admin picks Allowed', async () => {
			const counts = createDeferredPromise<Record<string, unknown>>();
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack Trigger');
			await waitFor(() => expect(mocks.fetchProjectTypeUsage).toHaveBeenCalled());
			mocks.fetchProjectTypeUsage.mockReturnValue(counts.promise);
			await pickAccess(getByTestId, 'Restricted', SLACK_TRIGGER);
			const review = useRestrictReviewStore();
			expect(review.isChecking('node', SLACK_TRIGGER)).toBe(true);

			await pickAccess(getByTestId, 'Allowed', SLACK_TRIGGER);
			expect(review.isChecking('node', SLACK_TRIGGER)).toBe(false);
			counts.resolve({});

			// The dropped review settles after the counts answer, so the test waits for that turn.
			await new Promise((resolve) => setTimeout(resolve, 0));
			expect(accessCell(getByTestId, SLACK_TRIGGER)).toHaveTextContent('Allowed');
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});

		it('allows a type again that the project restricts', async () => {
			mocks.fetchProjectAccess.mockImplementation(
				async (_context: unknown, kind: RestrictedTypeKind) =>
					access(
						3,
						kind === 'node'
							? [type(SLACK, 'deny', 'project'), type(SLACK_TRIGGER, 'allow', 'instance')]
							: CREDENTIAL_TYPES,
					),
			);
			mocks.fetchProjectPolicy.mockResolvedValue(policy(3, [DENY_SLACK]));
			savesAs(policy(4));
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');
			expect(setByOf(getByTestId, SLACK)).toBe('This project');

			await pickAccess(getByTestId, 'Allowed', SLACK);

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'security',
					{ changes: [{ type: SLACK, access: 'allow' }], version: 3 },
				),
			);
		});

		it('locks a type that the instance restricts, and tells why', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Telegram');

			const cell = accessCell(getByTestId, TELEGRAM);
			expect(within(cell).queryByRole('button')).not.toBeInTheDocument();

			// The cell is the trigger of the tooltip, and a keyboard user can focus it.
			expect(cell).toHaveAttribute('tabindex', '0');
			hoverTooltipTrigger(cell);

			// Reka also renders a hidden copy for screen readers, so more than one element has the text.
			expect(await within(document.body).findAllByText(LOCKED_TOOLTIP)).not.toHaveLength(0);
			expect(cell).toHaveAttribute('aria-describedby');
		});

		describe('allow rules that cannot apply', () => {
			const BLOCKED_TOOLTIP = `${LOCKED_TOOLTIP} This project's allow rule can't apply while the instance restricts it.`;
			const ALLOW_TELEGRAM: InstancePolicy<'node'>['rules'][number] = {
				id: 'allow-telegram',
				selector: { kind: 'name', value: TELEGRAM },
				action: 'allow',
			};
			const ALLOW_NOTION: InstancePolicy<'node'>['rules'][number] = {
				id: 'allow-notion',
				selector: { kind: 'name', value: NOTION_API },
				action: 'allow',
			};

			const projectPolicies = (node: ProjectPolicy<'node'>, credential = policy(1)) =>
				mocks.fetchProjectPolicy.mockImplementation(
					async (_context: unknown, _projectId: string, kind: RestrictedTypeKind) =>
						kind === 'node' ? node : credential,
				);

			it('says how many cannot apply, and adds why to the tooltip of the locked row', async () => {
				projectPolicies(policy(2, [ALLOW_TELEGRAM], [blockedByInstance('allow-telegram')]));
				mocks.fetchProjectAccess.mockImplementation(
					async (_context: unknown, kind: RestrictedTypeKind) =>
						access(
							1,
							kind === 'node'
								? [type(SLACK, 'allow', 'instance'), type(TELEGRAM, 'deny', 'instance', true)]
								: CREDENTIAL_TYPES,
						),
				);
				const { findByTestId, findByText, getByTestId } = renderPage();
				await findByText('Telegram');

				expect(await findByTestId('project-policy-blocked-allow-callout')).toHaveTextContent(
					"1 allow rule in this policy can't apply because the instance restricts what it allows. Only an instance admin can change that.",
				);

				hoverTooltipTrigger(accessCell(getByTestId, TELEGRAM));
				expect(await within(document.body).findAllByText(BLOCKED_TOOLTIP)).not.toHaveLength(0);
			});

			it('counts the rules of both kinds', async () => {
				projectPolicies(
					policy(2, [ALLOW_TELEGRAM], [blockedByInstance('allow-telegram')]),
					policy(3, [ALLOW_NOTION], [blockedByInstance('allow-notion')]),
				);
				const { getByTestId } = renderPage();

				await waitFor(() =>
					expect(getByTestId('project-policy-blocked-allow-callout')).toHaveTextContent(
						"2 allow rules in this policy can't apply because the instance restricts what they allow.",
					),
				);
			});

			it('hides the callout when a save returns no blocked rule', async () => {
				projectPolicies(policy(2, [ALLOW_TELEGRAM], [blockedByInstance('allow-telegram')]));
				savesAs(policy(3, [DENY_SLACK]));
				const { findByTestId, findByText, getByTestId, queryByTestId } = renderPage();
				await findByText('Slack');
				await findByTestId('project-policy-blocked-allow-callout');

				await pickAccess(getByTestId, 'Restricted', SLACK);
				await answerReview('Restrict');

				await waitFor(() =>
					expect(queryByTestId('project-policy-blocked-allow-callout')).not.toBeInTheDocument(),
				);
			});

			it('shows no callout when every allow rule applies', async () => {
				projectPolicies(
					policy(2, [ALLOW_TELEGRAM], [{ kind: 'notLoaded', ruleId: 'allow-telegram' }]),
				);
				const { findByText, queryByTestId } = renderPage();
				await findByText('Telegram');

				expect(queryByTestId('project-policy-blocked-allow-callout')).not.toBeInTheDocument();
			});
		});

		it('lets the admin select rows, except a locked one, and restrict them together', async () => {
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText, getByRole, getByTestId, queryByTestId } = renderPage();
			await findByText('Slack');

			expect(rowCheckbox(getByRole, 'Telegram')).toBeDisabled();
			// The header checkbox leaves out the locked row.
			await userEvent.click(allRowsCheckbox(getByRole));
			expect(within(getByTestId('selected-items-info')).getByText('2 rows selected')).toBeVisible();
			await userEvent.click(allRowsCheckbox(getByRole));

			await restrictSelected(['Slack', 'Slack Trigger']);
			// Only Slack is in use, so the review counts it, and it restricts both rows.
			expect(
				await screen.findByText('Restrict 2 nodes in Security Engineering?'),
			).toBeInTheDocument();
			await answerReview('Restrict');

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'security',
					{
						changes: [
							{ type: SLACK, access: 'deny' },
							{ type: SLACK_TRIGGER, access: 'deny' },
						],
						version: 1,
					},
				),
			);
			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith({
					type: 'success',
					title: '2 nodes restricted in Security Engineering',
				}),
			);
			// The saved rows leave the selection, so the bar goes.
			await waitFor(() => expect(queryByTestId('selected-items-info')).not.toBeInTheDocument());
			await waitFor(() => expect(setByOf(getByTestId, SLACK)).toBe('This project'));
			expect(setByOf(getByTestId, SLACK_TRIGGER)).toBe('This project');
			expect(setByOf(getByTestId, TELEGRAM)).toBe('Locked by instance');
		});

		it('says "this project" in the review and the toast while the project list loads', async () => {
			mocks.fetchProjectPolicies.mockReturnValue(new Promise(() => {}));
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText } = renderPage();
			await findByText('Slack');

			await restrictSelected(['Slack', 'Slack Trigger']);

			expect(await screen.findByText('Restrict 2 nodes in this project?')).toBeInTheDocument();
			await answerReview('Restrict');

			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith({
					type: 'success',
					title: '2 nodes restricted in this project',
				}),
			);
		});

		it('shows the usage in this project of the selected types, and changes nothing when the admin cancels', async () => {
			mocks.fetchProjectAccess.mockImplementation(
				async (_context: unknown, kind: RestrictedTypeKind) =>
					access(
						1,
						kind === 'node' ? [...NODE_TYPES, type(NOTION, 'allow', 'instance')] : CREDENTIAL_TYPES,
					),
			);
			mocks.fetchNodeTypeSummaries.mockResolvedValue(
				new Map([
					[SLACK, nodeSummary('Slack')],
					[SLACK_TRIGGER, nodeSummary('Slack Trigger')],
					[TELEGRAM, nodeSummary('Telegram')],
					[NOTION, nodeSummary('Notion')],
				]),
			);
			mocks.fetchProjectTypeUsage.mockResolvedValue({
				[SLACK]: { uses: 3, workflows: 2, activeWorkflows: 1, projects: 1 },
				[NOTION]: { uses: 5, workflows: 1, activeWorkflows: 0, projects: 1 },
			});
			const { findByText, getByRole, getByTestId } = renderPage();
			await findByText('Notion');

			await restrictSelected(['Slack', 'Slack Trigger', 'Notion']);

			expect(
				await screen.findByText('Restrict 3 nodes in Security Engineering?'),
			).toBeInTheDocument();
			expect(
				screen.getByText(
					"Users in this project won't be able to add or use them. 2 of them are currently used in:",
				),
			).toBeInTheDocument();
			// The counts of this project, not of the instance.
			expect(
				screen.getByText('Slack: 3 uses across 2 workflows, 1 active workflow'),
			).toBeInTheDocument();
			expect(
				screen.getByText('Notion: 5 uses across 1 workflow, 0 active workflows'),
			).toBeInTheDocument();
			expect(mocks.fetchNodeTypeUsage).not.toHaveBeenCalled();

			await answerReview('Cancel');

			await waitFor(() =>
				expect(screen.queryByTestId('restrict-review-dialog')).not.toBeInTheDocument(),
			);
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
			for (const name of [SLACK, SLACK_TRIGGER, NOTION]) {
				expect(accessCell(getByTestId, name)).toHaveTextContent('Allowed');
			}
			for (const name of ['Slack', 'Slack Trigger', 'Notion']) {
				expect(rowCheckbox(getByRole, name)).toBeChecked();
			}
			expect(getByTestId('selected-items-info')).toBeInTheDocument();
		});

		it('lists the filters by who sets the access', async () => {
			const { findByText, getByRole, getByTestId } = renderPage();
			await findByText('Slack');

			await userEvent.click(accessFilter(getByRole));

			await waitFor(() =>
				expect(popupLabels(MENU_ITEM)).toEqual([
					'All (3)',
					'Allowed (2)',
					'Restricted (1)',
					'Restricted by default (0)',
					'Set by this project (0)',
					'Locked by instance (1)',
				]),
			);

			await userEvent.click(await findPopupItem(MENU_ITEM, 'Locked by instance (1)'));

			await waitFor(() =>
				expect(getByTestId('instance-policy-table')).toHaveTextContent('Telegram'),
			);
			expect(getByTestId('instance-policy-table')).not.toHaveTextContent('Slack Trigger');
		});

		it('shows the badge until the first rule, and then hides it', async () => {
			savesAs(policy(2, [DENY_SLACK]));
			const { findByText, getByTestId, queryByTestId } = renderPage();
			await findByText('Slack');
			await waitFor(() =>
				expect(queryByTestId('project-policy-follows-instance')).toHaveTextContent(
					'Follows the instance policy',
				),
			);

			await pickAccess(getByTestId, 'Restricted', SLACK);
			await answerReview('Restrict');

			await waitFor(() =>
				expect(queryByTestId('project-policy-follows-instance')).not.toBeInTheDocument(),
			);
		});

		it('does not show the badge when the project policy has a rule', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(policy(3, [DENY_SLACK]));

			const { findByText, queryByTestId } = renderPage();
			await findByText('Slack');

			expect(queryByTestId('project-policy-follows-instance')).not.toBeInTheDocument();
		});

		it('says that the policy changed, and loads it again, when another admin changed it', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(
				new ResponseError('stale', { httpStatusCode: 409 }),
			);
			mocks.fetchProjectPolicy.mockResolvedValueOnce(policy(1)).mockResolvedValue(policy(5));
			mocks.fetchProjectAccess
				.mockResolvedValueOnce(access(1, NODE_TYPES))
				.mockResolvedValueOnce(access(1, CREDENTIAL_TYPES))
				.mockResolvedValue(
					access(5, [type(SLACK_TRIGGER, 'deny', 'project'), type(SLACK, 'allow', 'instance')]),
				);
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await pickAccess(getByTestId, 'Restricted', SLACK);
			await answerReview('Restrict');

			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({ title: 'The policy changed' }),
				),
			);
			await waitFor(() =>
				expect(accessCell(getByTestId, SLACK_TRIGGER)).toHaveTextContent('Restricted'),
			);
			// The change did not apply, so Slack keeps its access.
			expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed');
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
		});

		it('says that the policy changed, and loads it again, when another admin changed it during a bulk restriction', async () => {
			mocks.setProjectTypeAccess.mockRejectedValue(
				new ResponseError('stale', { httpStatusCode: 409 }),
			);
			mocks.fetchProjectPolicy.mockResolvedValueOnce(policy(1)).mockResolvedValue(policy(5));
			mocks.fetchProjectAccess
				.mockResolvedValueOnce(access(1, NODE_TYPES))
				.mockResolvedValueOnce(access(1, CREDENTIAL_TYPES))
				.mockResolvedValue(
					access(5, [
						type(SLACK, 'allow', 'instance'),
						type(SLACK_TRIGGER, 'allow', 'instance'),
						type(TELEGRAM, 'allow', 'instance'),
					]),
				);
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack');

			await restrictSelected(['Slack', 'Slack Trigger']);
			await answerReview('Restrict');

			await waitFor(() =>
				expect(mocks.showMessage).toHaveBeenCalledWith(
					expect.objectContaining({ title: 'The policy changed' }),
				),
			);
			// The read of the newer version shows that another admin allowed Telegram.
			await waitFor(() => expect(accessCell(getByTestId, TELEGRAM)).toHaveTextContent('Allowed'));
			// The change did not apply, so the selected rows keep their access.
			expect(accessCell(getByTestId, SLACK)).toHaveTextContent('Allowed');
			expect(accessCell(getByTestId, SLACK_TRIGGER)).toHaveTextContent('Allowed');
			expect(mocks.setProjectTypeAccess).toHaveBeenCalledTimes(1);
			expect(mocks.showMessage).not.toHaveBeenCalledWith(
				expect.objectContaining({ type: 'success' }),
			);
		});
	});

	describe('Credentials tab', () => {
		beforeEach(() => {
			route.query = { tab: 'credential' };
		});

		it('lists the credential types with the same columns and Set by values', async () => {
			const { findByText, getByTestId, getByRole } = renderPage();
			await findByText('Slack API');

			expect(accessCell(getByTestId, SLACK_API)).toHaveTextContent('Allowed');
			expect(setByOf(getByTestId, SLACK_API)).toBe('Instance');
			expect(accessCell(getByTestId, NOTION_API)).toHaveTextContent('Restricted');
			expect(setByOf(getByTestId, NOTION_API)).toBe('Locked by instance');

			await userEvent.click(accessFilter(getByRole));
			await waitFor(() =>
				expect(popupLabels(MENU_ITEM)).toEqual([
					'All (2)',
					'Allowed (1)',
					'Restricted (1)',
					'Restricted by default (0)',
					'Set by this project (0)',
					'Locked by instance (1)',
				]),
			);
		});

		it('restricts a credential type in the project', async () => {
			const { findByText, getByTestId } = renderPage();
			await findByText('Slack API');

			await pickAccess(getByTestId, 'Restricted', SLACK_API);

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'credential',
					'security',
					{ changes: [{ type: SLACK_API, access: 'deny' }], version: 1 },
				),
			);
		});
	});

	describe('type access dialog', () => {
		const renderWithDialog = createComponentRenderer(ProjectPolicyView, {
			global: { stubs: { TypeAccessSelect: typeAccessSelectStub } },
		});

		const nodeType = (name: string, displayName: string, properties: unknown[] = []) =>
			({
				name,
				displayName,
				version: 1,
				credentials: [{ name: SLACK_API }],
				properties,
			}) as unknown as INodeTypeDescription;

		const TELEGRAM_ACTIONS = [
			{
				name: 'operation',
				options: [{ name: 'Send', value: 'send', action: 'Send a message' }],
			},
		];

		function openDialog(query: Record<string, string>) {
			route.query = query;
			const pinia = createTestingPinia({ stubActions: false });
			useSettingsStore().isModuleActive = vi.fn(() => true);
			useRBACStore().setGlobalScopes(['nodeTypePolicy:manage', 'credentialTypePolicy:manage']);
			vi.spyOn(useTypeAvailabilityPoliciesStore(), 'reload').mockResolvedValue();
			return renderWithDialog({ pinia });
		}

		async function dialogItem(label: string) {
			const dialog = await screen.findByRole('dialog');
			const select = await within(dialog).findByRole('button', { name: label });
			const item = select.closest('[data-test-id="type-access-item"]');
			if (!(item instanceof HTMLElement)) throw new Error(`No dialog item for ${label}`);
			return { item, select };
		}

		beforeEach(() => {
			componentRegistry.register('node-type-icon', {
				props: ['nodeType', 'size'],
				template: '<span />',
			});
			componentRegistry.register('credential-type-icon', {
				props: ['credentialTypeName', 'size'],
				template: '<span />',
			});
			capabilityRegistry.provide(capabilities.typeDescriptions, {
				load: vi.fn(async () => {}),
				toolNodeTypes: async () => [],
				nodeTypes: () => [
					nodeType(SLACK, 'Slack'),
					nodeType(SLACK_TRIGGER, 'Slack Trigger'),
					nodeType(TELEGRAM, 'Telegram', TELEGRAM_ACTIONS),
				],
				credentialTypeDisplayName: (name: string) =>
					({ [SLACK_API]: 'Slack API', [NOTION_API]: 'Notion API' })[name],
			});
		});

		afterEach(() => {
			capabilityRegistry.clear();
			componentRegistry.clear();
		});

		it('opens the dialog of a node type from its row', async () => {
			const { findByTestId } = renderWithScopes();

			await userEvent.click(await findByTestId(`instance-policy-open-${SLACK}`));

			expect(mocks.replace).toHaveBeenCalledWith({ query: { tab: 'node', details: SLACK } });
		});

		it('reports the opening with the project scope and the access that the project sets', async () => {
			// The instance allows Slack, so a report of the instance access fails this test.
			mocks.fetchProjectAccess.mockImplementation(
				async (_context: unknown, kind: RestrictedTypeKind) =>
					access(3, kind === 'node' ? [type(SLACK, 'deny', 'project')] : CREDENTIAL_TYPES),
			);
			mocks.fetchProjectPolicy.mockResolvedValue(policy(3, [DENY_SLACK]));
			openDialog({ tab: 'node', details: SLACK });

			await waitFor(() =>
				expect(track).toHaveBeenCalledExactlyOnceWith(
					TELEMETRY_EVENT.TYPE_AVAILABILITY_POLICIES.USER_OPENED_TYPE_ACCESS_DIALOG,
					{
						kind: 'node-types',
						type_name: SLACK,
						source: 'link',
						current_access: 'deny',
						scope: 'project',
						project_id: 'security',
					},
				),
			);
		});

		it('shows the project access and usage of the node type', async () => {
			openDialog({ tab: 'node', details: SLACK });

			const dialog = await screen.findByRole('dialog');
			expect(
				await within(dialog).findByText('Slack node access in Security Engineering'),
			).toBeInTheDocument();
			expect(
				within(dialog).getByText(
					"Applies to Security Engineering only. What the instance restricts can't be lifted here.",
				),
			).toBeInTheDocument();
			const { item, select } = await dialogItem('Slack');
			await waitFor(() => expect(select).toHaveAttribute('data-value', 'allow'));
			await waitFor(() =>
				expect(within(item).getByTestId('type-access-item-usage')).toHaveTextContent(
					'Used 3 times across 2 workflows · 1 active',
				),
			);
		});

		it('shows who sets the access of the type and of its related types', async () => {
			const view = openDialog({ tab: 'node', details: SLACK });
			const setBy = (item: HTMLElement) =>
				within(item).getByTestId('type-access-item-set-by').textContent?.trim();

			const slack = await dialogItem('Slack');
			await waitFor(() => expect(setBy(slack.item)).toBe('Instance'));
			await view.findByRole('dialog');
			await fireEvent.mouseDown(
				await screen.findByRole('tab', { name: /^Related nodes and credentials/ }),
			);

			expect(setBy((await dialogItem('Telegram')).item)).toBe('Locked by instance');
			const trigger = await dialogItem('Slack Trigger');
			await userEvent.click(trigger.select);
			await waitFor(async () =>
				expect(setBy((await dialogItem('Slack Trigger')).item)).toBe('This project'),
			);
		});

		it('locks a related type that the instance restricts', async () => {
			const view = openDialog({ tab: 'node', details: SLACK });
			await view.findByRole('dialog');
			await fireEvent.mouseDown(
				await screen.findByRole('tab', { name: /^Related nodes and credentials/ }),
			);

			const telegram = await dialogItem('Telegram');
			expect(telegram.select).toBeDisabled();
			expect((await dialogItem('Slack Trigger')).select).toBeEnabled();
		});

		it('restricts a related type in the project, and the table shows it', async () => {
			const { getByTestId } = openDialog({ tab: 'node', details: SLACK });
			await screen.findByRole('dialog');
			await fireEvent.mouseDown(
				await screen.findByRole('tab', { name: /^Related nodes and credentials/ }),
			);

			// The project does not use the trigger, so the change saves without a review.
			await userEvent.click((await dialogItem('Slack Trigger')).select);

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'security',
					{ changes: [{ type: SLACK_TRIGGER, access: 'deny' }], version: 1 },
				),
			);
			await waitFor(() =>
				expect(accessCell(getByTestId, SLACK_TRIGGER)).toHaveTextContent('Restricted'),
			);
			const trigger = await dialogItem('Slack Trigger');
			expect(trigger.select).toHaveAttribute('data-value', 'deny');
		});

		it('shows a pick from the dialog in the table while its save runs', async () => {
			const save = createDeferredPromise<ReturnType<typeof written>>();
			mocks.setProjectTypeAccess.mockReturnValue(save.promise);
			const { getByTestId } = openDialog({ tab: 'node', details: SLACK });
			await screen.findByRole('dialog');
			await fireEvent.mouseDown(
				await screen.findByRole('tab', { name: /^Related nodes and credentials/ }),
			);

			await userEvent.click((await dialogItem('Slack Trigger')).select);

			await waitFor(() =>
				expect(accessCell(getByTestId, SLACK_TRIGGER)).toHaveTextContent('Restricted'),
			);
			save.resolve(
				written(policy(2), applied(NODE_TYPES, [{ type: SLACK_TRIGGER, access: 'deny' }])),
			);
		});

		it('tells the admin when a save from the dialog fails', async () => {
			const error = new Error('offline');
			mocks.setProjectTypeAccess.mockRejectedValue(error);
			openDialog({ tab: 'node', details: SLACK });
			await screen.findByRole('dialog');
			await fireEvent.mouseDown(
				await screen.findByRole('tab', { name: /^Related nodes and credentials/ }),
			);

			await userEvent.click((await dialogItem('Slack Trigger')).select);

			await waitFor(() =>
				expect(mocks.showError).toHaveBeenCalledWith(error, 'Could not save the policy'),
			);
			expect((await dialogItem('Slack Trigger')).select).toHaveAttribute('data-value', 'allow');
		});

		it('shows the credential type with its related types and their access in the project', async () => {
			openDialog({ tab: 'credential', details: SLACK_API });

			const dialog = await screen.findByRole('dialog');
			expect(
				await within(dialog).findByText('Slack API credential access in Security Engineering'),
			).toBeInTheDocument();
			expect((await dialogItem('Slack API')).select).toHaveAttribute('data-value', 'allow');
			expect((await dialogItem('Slack')).select).toHaveAttribute('data-value', 'allow');
			expect((await dialogItem('Telegram')).select).toBeDisabled();
		});

		it('lists the actions read-only and says that the instance restricts the node', async () => {
			openDialog({ tab: 'node', details: TELEGRAM });

			const dialog = await screen.findByRole('dialog');
			expect(
				await within(dialog).findByText(
					'The instance restricts Telegram, so all of its actions are restricted in every project. Only an instance admin can change that.',
				),
			).toBeInTheDocument();
			const action = await within(dialog).findByRole('button', { name: 'Send a message' });
			expect(action).toBeDisabled();
			expect(action).toHaveAttribute('data-value', 'deny');
		});

		it('reads the access and the lock of a type only from the access of the current policy version', async () => {
			mocks.fetchProjectPolicy.mockResolvedValue(policy(2));
			openDialog({ tab: 'credential', details: SLACK_API });

			const telegram = await dialogItem('Telegram');
			expect(telegram.select).not.toHaveAttribute('data-value');
			expect(telegram.select).toBeEnabled();
			expect(
				within(telegram.item).queryByTestId('type-access-item-set-by'),
			).not.toBeInTheDocument();
			expect((await dialogItem('Slack API')).select).not.toHaveAttribute('data-value');
		});

		it('allows a type again from the dialog that the project restricts', async () => {
			mocks.fetchProjectAccess.mockImplementation(
				async (_context: unknown, kind: RestrictedTypeKind) =>
					access(3, kind === 'node' ? [type(SLACK, 'deny', 'project')] : CREDENTIAL_TYPES),
			);
			mocks.fetchProjectPolicy.mockResolvedValue(policy(3, [DENY_SLACK]));
			savesAs(policy(4));
			openDialog({ tab: 'node', details: SLACK });

			const slack = await dialogItem('Slack');
			await waitFor(() => expect(slack.select).toHaveAttribute('data-value', 'deny'));
			await userEvent.click(slack.select);

			await waitFor(() =>
				expect(mocks.setProjectTypeAccess).toHaveBeenCalledWith(
					expect.anything(),
					'node',
					'security',
					{ changes: [{ type: SLACK, access: 'allow' }], version: 3 },
				),
			);
		});

		it('does not say that the instance restricts a node that only the project restricts', async () => {
			mocks.fetchProjectAccess.mockImplementation(
				async (_context: unknown, kind: RestrictedTypeKind) =>
					access(1, kind === 'node' ? [type(TELEGRAM, 'deny', 'project')] : CREDENTIAL_TYPES),
			);
			openDialog({ tab: 'node', details: TELEGRAM });

			const dialog = await screen.findByRole('dialog');
			const action = await within(dialog).findByRole('button', { name: 'Send a message' });
			await waitFor(() => expect(action).toHaveAttribute('data-value', 'deny'));
			expect(action).toBeDisabled();
			expect(within(dialog).queryByText(/^The instance restricts/)).not.toBeInTheDocument();
		});

		it('closes the dialog when the admin changes the tab', async () => {
			const { getByRole } = openDialog({ tab: 'node', details: SLACK });
			await screen.findByRole('dialog');

			await fireEvent.click(getByRole('radio', { name: 'Credentials', hidden: true }));

			expect(mocks.replace).toHaveBeenCalledWith({ query: { tab: 'credential' } });
		});

		it('returns the focus to the row of the type when the dialog closes', async () => {
			const { findByTestId } = openDialog({ tab: 'node', details: SLACK });
			const dialog = await screen.findByRole('dialog');
			const row = await findByTestId(`instance-policy-open-${SLACK}`);

			await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
			expect(mocks.replace).toHaveBeenCalledWith({ query: { tab: 'node' } });
			route.query = { tab: 'node' };

			await waitFor(() => expect(row).toHaveFocus());
		});

		it('closes the dialog of a type that the project does not list', async () => {
			openDialog({ tab: 'node', details: 'n8n-nodes-base.unknown' });

			await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith({ query: { tab: 'node' } }));
		});

		it('stacks the review above the dialog', async () => {
			openDialog({ tab: 'node', details: SLACK });
			await screen.findByRole('dialog');

			// Slack is in use, so restricting it opens the review.
			await userEvent.click((await dialogItem('Slack')).select);

			expect(await screen.findByTestId('restrict-review-dialog')).toBeInTheDocument();
			expect(mocks.setProjectTypeAccess).not.toHaveBeenCalled();
		});
	});

	it('opens the Credentials tab from the tabs', async () => {
		const { findByText, getByRole } = renderPage();
		await findByText('Slack');

		await userEvent.click(getByRole('radio', { name: 'Credentials' }));

		expect(mocks.replace).toHaveBeenCalledWith({ query: { tab: 'credential' } });
	});
});
