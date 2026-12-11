import { INBOX_VIEW } from '@n8n/frontend-constants/inbox';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import {
	ProjectTypes,
	type Project,
	type ProjectListItem,
} from '@/features/collaboration/projects/projects.types';

import { setSelfHealingAvailability } from './selfHealing.test.utils';
import { useSelfHealingEntry } from './useSelfHealingEntry';

const INBOX_ASSISTANT_RESULT_VIEW = 'InboxAssistantResult';

const { push, track } = vi.hoisted(() => ({
	push: vi.fn(),
	track: vi.fn(),
}));

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRouter: () => ({ push }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

describe('useSelfHealingEntry', () => {
	const personalProject: Project = {
		id: 'proj-personal',
		name: 'Personal',
		type: ProjectTypes.Personal,
		icon: null,
		createdAt: '',
		updatedAt: '',
		relations: [{ id: 'user-1', role: 'project:personalOwner' }],
		scopes: ['project:read'],
		rolesManaged: false,
	};

	const teamAdminProject: ProjectListItem = {
		id: 'proj-team',
		name: 'Engineering',
		type: ProjectTypes.Team,
		icon: null,
		createdAt: '',
		updatedAt: '',
		role: 'project:admin',
		scopes: ['project:read', 'project:update'],
	};

	const teamViewerProject: ProjectListItem = {
		id: 'proj-viewer',
		name: 'Read Only Team',
		type: ProjectTypes.Team,
		icon: null,
		createdAt: '',
		updatedAt: '',
		role: 'project:viewer',
		scopes: ['project:read'],
	};

	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		push.mockResolvedValue(undefined);
		setSelfHealingAvailability();

		const usersStore = useUsersStore();
		usersStore.currentUserId = 'user-1';

		const projectsStore = useProjectsStore();
		projectsStore.personalProject = personalProject;
		projectsStore.myProjects = [
			{
				id: 'proj-personal',
				name: 'Personal',
				type: ProjectTypes.Personal,
				icon: null,
				createdAt: '',
				updatedAt: '',
				role: 'project:personalOwner',
				scopes: ['project:read'],
			},
			teamAdminProject,
			teamViewerProject,
		];
	});

	describe('availability and permission gating', () => {
		it('reflects self-healing availability across feature flags and Enterprise restrictions', () => {
			const entry = useSelfHealingEntry();
			expect(entry.isEnabled.value).toBe(true);
			expect(entry.canConfigure('proj-personal')).toBe(true);
			expect(entry.canConfigure('proj-team')).toBe(true);
			expect(entry.canConfigure('proj-viewer')).toBe(false);

			setSelfHealingAvailability({ setting: true, cloudManaged: false, plan: 'Enterprise' });
			expect(entry.isEnabled.value).toBe(false);
			expect(entry.canConfigure('proj-personal')).toBe(false);
			expect(entry.canConfigure('proj-team')).toBe(false);

			setSelfHealingAvailability({
				setting: true,
				cloudManaged: true,
				flag: false,
				plan: 'Enterprise',
			});
			expect(entry.isEnabled.value).toBe(false);

			setSelfHealingAvailability({
				setting: true,
				cloudManaged: true,
				flag: true,
				plan: 'Enterprise',
			});
			expect(entry.isEnabled.value).toBe(true);
			expect(entry.canConfigure('proj-team')).toBe(true);
		});

		it('allows configuring the current user personal project from myProjects role when relations are omitted', () => {
			const projectsStore = useProjectsStore();
			projectsStore.personalProject = {
				...personalProject,
				relations: undefined as unknown as Project['relations'],
			};
			const entry = useSelfHealingEntry();

			expect(entry.canConfigure('proj-personal')).toBe(true);
			expect(entry.canConfigure({ id: 'proj-personal', type: ProjectTypes.Personal })).toBe(true);
			expect(entry.canConfigure({ id: 'other-personal', type: ProjectTypes.Personal })).toBe(false);
		});

		it('denies configuring a personal project when the user only has viewer role', () => {
			const projectsStore = useProjectsStore();
			projectsStore.personalProject = {
				...personalProject,
				relations: undefined as unknown as Project['relations'],
			};
			projectsStore.myProjects = [
				{
					id: 'proj-personal',
					name: 'Personal',
					type: ProjectTypes.Personal,
					icon: null,
					createdAt: '',
					updatedAt: '',
					role: 'project:viewer',
					scopes: ['project:read'],
				},
			];
			const entry = useSelfHealingEntry();

			expect(entry.canConfigure('proj-personal')).toBe(false);
		});

		it('resolves team project scopes from myProjects when passed a homeProject without scopes', () => {
			const entry = useSelfHealingEntry();

			expect(entry.canConfigure({ id: 'proj-team', type: ProjectTypes.Team })).toBe(true);
			expect(entry.canConfigure({ id: 'proj-viewer', type: ProjectTypes.Team })).toBe(false);
		});

		it('returns false when project cannot be resolved', () => {
			const entry = useSelfHealingEntry();
			expect(entry.canConfigure(undefined)).toBe(false);
			expect(entry.canConfigure('unknown-project')).toBe(false);
		});
	});

	describe('route resolution', () => {
		it('resolves personal project configuration routes with prefill query params', () => {
			const entry = useSelfHealingEntry();

			expect(
				entry.getNewConfigurationLocation('proj-personal', {
					scope: 'selected',
					workflowIds: ['wf-1', 'wf-2', 'wf-1'],
					includeSubWorkflows: false,
				}),
			).toEqual({
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-personal', configurationId: 'new' },
				query: {
					scope: 'selected',
					workflowIds: ['wf-1', 'wf-2'],
					includeSubWorkflows: 'false',
				},
			});

			expect(entry.getConfigurationLocation('proj-personal', 42)).toEqual({
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-personal', configurationId: '42' },
			});
		});

		it('resolves team project configuration routes', () => {
			const entry = useSelfHealingEntry();

			expect(entry.getNewConfigurationLocation('proj-team')).toEqual({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: 'new' },
			});

			expect(entry.getConfigurationLocation('proj-team', 7)).toEqual({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: '7' },
			});
		});

		it('resolves direct Inbox fix link and fallback Inbox root link', () => {
			const entry = useSelfHealingEntry();

			expect(
				entry.getInboxFixLocation({
					resultId: 'res-1',
					projectId: 'proj-team',
					workflowId: 'wf-1',
				}),
			).toEqual({
				name: INBOX_ASSISTANT_RESULT_VIEW,
				params: { resultId: 'res-1' },
				query: { projectId: 'proj-team', workflowId: 'wf-1' },
			});

			expect(entry.getInboxFixLocation()).toEqual({ name: INBOX_VIEW });
		});

		it('keeps a workflow ID that contains a comma as one query value', () => {
			const entry = useSelfHealingEntry();

			expect(
				entry.getNewConfigurationLocation('proj-team', { workflowIds: ['one,two'] }),
			).toMatchObject({ query: { workflowIds: ['one,two'] } });
		});

		it('returns null when project cannot be resolved for configuration links', () => {
			const entry = useSelfHealingEntry();

			expect(entry.getNewConfigurationLocation('missing')).toBeNull();
			expect(entry.getConfigurationLocation('missing', 1)).toBeNull();
		});
	});

	describe('navigation and telemetry', () => {
		it('navigates and tracks telemetry when opening a new configuration', async () => {
			const entry = useSelfHealingEntry();

			const opened = await entry.openNewConfiguration({
				project: 'proj-team',
				source: 'workflow_settings',
				prefill: { scope: 'selected', workflowIds: ['wf-1'] },
				executionId: 'exec-1',
			});

			expect(opened).toBe(true);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_settings',
					action: 'create_configuration',
					project_id: 'proj-team',
					workflow_id: 'wf-1',
					execution_id: 'exec-1',
				},
			);
			expect(push).toHaveBeenCalledWith({
				name: SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-team', configurationId: 'new' },
				query: { scope: 'selected', workflowIds: ['wf-1'] },
			});
		});

		it('does not navigate or track when user cannot configure the project', async () => {
			const entry = useSelfHealingEntry();

			const opened = await entry.openNewConfiguration({
				project: 'proj-viewer',
				source: 'workflow_card_menu',
				prefill: { scope: 'selected', workflowIds: ['wf-1'] },
			});

			expect(opened).toBe(false);
			expect(track).not.toHaveBeenCalled();
			expect(push).not.toHaveBeenCalled();
		});

		it('navigates and tracks telemetry when opening an existing configuration', async () => {
			const entry = useSelfHealingEntry();

			const opened = await entry.openConfiguration({
				project: 'proj-personal',
				configurationId: 12,
				source: 'workflow_settings',
				workflowId: 'wf-1',
			});

			expect(opened).toBe(true);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_settings',
					action: 'edit_configuration',
					project_id: 'proj-personal',
					configuration_id: 12,
					workflow_id: 'wf-1',
				},
			);
			expect(push).toHaveBeenCalledWith({
				name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
				params: { projectId: 'proj-personal', configurationId: '12' },
			});
		});

		it('returns false when a navigation guard stops the navigation', async () => {
			const blockingRouter = createRouter({
				history: createMemoryHistory(),
				routes: [{ path: '/:path(.*)*', component: {} }],
			});
			blockingRouter.beforeEach(() => false);
			push.mockResolvedValue(await blockingRouter.push('/blocked'));
			const entry = useSelfHealingEntry();

			expect(
				await entry.openNewConfiguration({ project: 'proj-team', source: 'workflow_settings' }),
			).toBe(false);
			expect(
				await entry.openConfiguration({
					project: 'proj-team',
					configurationId: 1,
					source: 'workflow_settings',
				}),
			).toBe(false);
			expect(await entry.openInboxFix({ source: 'execution_preview_header' })).toBe(false);
		});

		it('returns true when navigation resolves as duplicated on the current route', async () => {
			const duplicateRouter = createRouter({
				history: createMemoryHistory(),
				routes: [{ path: '/:path(.*)*', component: {} }],
			});
			await duplicateRouter.push('/same');
			push.mockResolvedValue(await duplicateRouter.push('/same'));
			const entry = useSelfHealingEntry();

			expect(
				await entry.openNewConfiguration({ project: 'proj-team', source: 'workflow_settings' }),
			).toBe(true);
		});

		it('navigates and tracks telemetry when opening an Inbox fix link', async () => {
			const entry = useSelfHealingEntry();

			const opened = await entry.openInboxFix({
				source: 'execution_preview_header',
				target: {
					resultId: 'res-9',
					projectId: 'proj-team',
					workflowId: 'wf-5',
				},
				executionId: 'exec-9',
			});

			expect(opened).toBe(true);
			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'execution_preview_header',
					action: 'view_fix',
					project_id: 'proj-team',
					workflow_id: 'wf-5',
					execution_id: 'exec-9',
					result_id: 'res-9',
				},
			);
			expect(push).toHaveBeenCalledWith({
				name: INBOX_ASSISTANT_RESULT_VIEW,
				params: { resultId: 'res-9' },
				query: { projectId: 'proj-team', workflowId: 'wf-5' },
			});
		});

		it('attributes telemetry to the entry-point workflow when opening a parent result from a sub-workflow', async () => {
			const entry = useSelfHealingEntry();

			await entry.openInboxFix({
				source: 'workflow_card_badge',
				target: {
					resultId: 'res-parent',
					projectId: 'proj-team',
					workflowId: 'wf-parent',
				},
				projectId: 'proj-team',
				workflowId: 'wf-sub',
			});

			expect(track).toHaveBeenCalledWith(
				TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
				{
					source: 'workflow_card_badge',
					action: 'view_fix',
					project_id: 'proj-team',
					workflow_id: 'wf-sub',
					result_id: 'res-parent',
				},
			);
			expect(push).toHaveBeenCalledWith({
				name: INBOX_ASSISTANT_RESULT_VIEW,
				params: { resultId: 'res-parent' },
				query: { projectId: 'proj-team', workflowId: 'wf-parent' },
			});
		});
	});
});
