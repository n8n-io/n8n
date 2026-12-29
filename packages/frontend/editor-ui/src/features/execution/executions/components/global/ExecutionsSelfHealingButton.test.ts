import type { SelfHealingConfigurationDto } from '@n8n/api-types';
import { fetchConfigurations } from '@n8n/frontend-module-self-healing';
import {
	PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
	SELF_HEALING_CONFIGURATION_VIEW,
} from '@n8n/frontend-constants/self-healing';
import { useUsersStore } from '@n8n/stores/users.store';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import userEvent from '@testing-library/user-event';
import { createPinia, setActivePinia } from 'pinia';

import { createComponentRenderer } from '@/__tests__/render';
import { waitAllPromises } from '@/__tests__/utils';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { ProjectTypes, type Project } from '@/features/collaboration/projects/projects.types';
import { setSelfHealingAvailability } from '@/features/shared/selfHealing/selfHealing.test.utils';

import ExecutionsSelfHealingButton from './ExecutionsSelfHealingButton.vue';

const { route, push, track } = await vi.hoisted(async () => {
	const { reactive } = await import('vue');
	return {
		route: reactive({ params: {} as Record<string, string> }),
		push: vi.fn(),
		track: vi.fn(),
	};
});

vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal<typeof import('vue-router')>()),
	useRoute: () => route,
	useRouter: () => ({ push }),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track }),
}));

// The tests set the page project directly, so the route watcher of the store must not load it.
vi.mock('@/features/collaboration/projects/projects.api', async (importOriginal) => ({
	...(await importOriginal<typeof import('@/features/collaboration/projects/projects.api')>()),
	getProject: vi.fn(async () => await new Promise(() => {})),
}));

vi.mock('@n8n/frontend-module-self-healing', () => ({
	fetchConfigurations: vi.fn(),
}));

const fetchConfigurationsMock = vi.mocked(fetchConfigurations);

const project = (overrides: Partial<Project>): Project => ({
	id: 'proj-team',
	name: 'Engineering',
	type: ProjectTypes.Team,
	icon: null,
	createdAt: '',
	updatedAt: '',
	relations: [],
	scopes: ['project:read', 'project:update'],
	rolesManaged: false,
	...overrides,
});

const configuration = (enabled: boolean) => ({ id: 1, enabled }) as SelfHealingConfigurationDto;

const renderComponent = createComponentRenderer(ExecutionsSelfHealingButton);

describe('ExecutionsSelfHealingButton', () => {
	let projectsStore: ReturnType<typeof useProjectsStore>;

	beforeEach(() => {
		setActivePinia(createPinia());
		vi.clearAllMocks();
		push.mockResolvedValue(undefined);
		route.params = { projectId: 'proj-team' };
		setSelfHealingAvailability();
		useUsersStore().currentUserId = 'user-1';
		projectsStore = useProjectsStore();
		projectsStore.currentProject = project({});
		projectsStore.personalProject = project({
			id: 'proj-personal',
			type: ProjectTypes.Personal,
			relations: [{ id: 'user-1', role: 'project:personalOwner' }],
			scopes: ['project:read'],
		});
	});

	it('opens a new configuration of the page project when it has no enabled configuration', async () => {
		fetchConfigurationsMock.mockResolvedValue([configuration(false)]);
		const { findByTestId } = renderComponent();

		await userEvent.click(await findByTestId('executions-enable-self-healing'));

		expect(fetchConfigurationsMock).toHaveBeenCalledWith(expect.anything(), 'proj-team');
		expect(track).toHaveBeenCalledWith(
			TELEMETRY_EVENT.SELF_HEALING.USER_CLICKED_SELF_HEALING_ENTRY_POINT,
			{
				source: 'executions_list_toolbar',
				action: 'create_configuration',
				project_id: 'proj-team',
			},
		);
		expect(push).toHaveBeenCalledWith({
			name: SELF_HEALING_CONFIGURATION_VIEW,
			params: { projectId: 'proj-team', configurationId: 'new' },
		});
	});

	it('sets up the personal project on the Overview page', async () => {
		route.params = {};
		fetchConfigurationsMock.mockResolvedValue([]);
		const { findByTestId } = renderComponent();

		await userEvent.click(await findByTestId('executions-enable-self-healing'));

		expect(fetchConfigurationsMock).toHaveBeenCalledWith(expect.anything(), 'proj-personal');
		expect(push).toHaveBeenCalledWith({
			name: PERSONAL_SELF_HEALING_CONFIGURATION_VIEW,
			params: { projectId: 'proj-personal', configurationId: 'new' },
		});
	});

	it.each([
		['the project has an enabled configuration', () => [configuration(false), configuration(true)]],
		[
			'the configurations fail to load',
			() => {
				throw new Error('Forbidden');
			},
		],
	])('stays hidden when %s', async (_, loadConfigurations) => {
		fetchConfigurationsMock.mockImplementation(async () => loadConfigurations());
		const { queryByTestId } = renderComponent();

		await waitAllPromises();

		expect(fetchConfigurationsMock).toHaveBeenCalled();

		expect(queryByTestId('executions-enable-self-healing')).not.toBeInTheDocument();
	});

	it('ignores a late response for the project that the user left', async () => {
		let resolveFirst: (configurations: SelfHealingConfigurationDto[]) => void = () => {};
		fetchConfigurationsMock
			.mockImplementationOnce(async () => await new Promise((resolve) => (resolveFirst = resolve)))
			.mockResolvedValueOnce([configuration(true)]);
		const { queryByTestId } = renderComponent();
		await waitAllPromises();

		projectsStore.currentProject = project({ id: 'proj-other' });
		route.params = { projectId: 'proj-other' };
		await waitAllPromises();
		resolveFirst([]);
		await waitAllPromises();

		expect(fetchConfigurationsMock).toHaveBeenLastCalledWith(expect.anything(), 'proj-other');
		expect(queryByTestId('executions-enable-self-healing')).not.toBeInTheDocument();
	});

	it.each([
		[
			'the user cannot configure the project',
			() => (projectsStore.currentProject = project({ scopes: ['project:read'] })),
		],
		['self-healing is off', () => setSelfHealingAvailability({ setting: false })],
		[
			'the instance is self-hosted Enterprise',
			() => setSelfHealingAvailability({ plan: 'Enterprise' }),
		],
	])('stays hidden and loads nothing when %s', async (_, arrange) => {
		arrange();
		const { queryByTestId } = renderComponent();
		await waitAllPromises();

		expect(fetchConfigurationsMock).not.toHaveBeenCalled();
		expect(queryByTestId('executions-enable-self-healing')).not.toBeInTheDocument();
	});
});
