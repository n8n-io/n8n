import { usePostHog } from '@/app/stores/posthog.store';
import { createComponentRenderer } from '@/__tests__/render';
import { type MockedStore, mockedStore } from '@/__tests__/utils';
import { createTestingPinia } from '@pinia/testing';
import {
	SKILL_CATALOG,
	SKILL_NAME_TAKEN_MESSAGE,
	type SkillDetail,
	type SkillListItem,
	type SkillNewUpdate,
	type SkillSourceCheckResponse,
	type SkillSourceListItem,
	type SkillUserDto,
} from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import type { IUser } from '@n8n/rest-api-client/api/users';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { useUsersStore } from '@n8n/stores/users.store';
import { useRBACStore } from '@n8n/stores/rbac.store';
import userEvent from '@testing-library/user-event';
import { strToU8, zipSync } from 'fflate';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/vue';
import { mock } from 'vitest-mock-extended';
import { h, nextTick, reactive, ref } from 'vue';

import { clickDropdownItem, getDropdownItems } from '@/__tests__/utils';
import {
	RECOMMENDED_SKILLS_EXPERIMENT,
	SKILLS_DISCOVER_EXPERIMENT,
} from '@/app/constants/experiments';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalData } from '@/features/agents/components/AgentSkillModal.vue';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import { useSourceControlStore } from '@/features/integrations/sourceControl.ee/sourceControl.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import {
	CHILD_CONFIG_SOURCE,
	CHILD_LIFECYCLE_SOURCE,
	OVERLAPPING_SOURCE_CASES,
} from '@/features/settings/context/__tests__/skillSourceOverlap.fixtures';

import SettingsSkillsView from './SettingsSkillsView.vue';
import * as skillsApi from '../skills.api';
import { useSkillsStore } from '../skills.store';

const push = vi.fn();
const routeQuery = reactive<Record<string, string>>({});
const confirmMock = vi.fn().mockResolvedValue('confirm');
const showMessageMock = vi.fn();
const showErrorMock = vi.fn();
const trackMock = vi.fn();
const saveAsMock = vi.fn();
const usageNoticeMock = vi.fn();

vi.mock('file-saver', () => ({ saveAs: (...args: unknown[]) => saveAsMock(...args) }));
vi.mock('@/app/utils/mcpServerUsageNotice', () => ({
	mcpServerUsageNotice: async (...args: unknown[]) => await usageNoticeMock(...args),
}));

vi.mock('@n8n/composables/useTelemetry', () => ({
	useTelemetry: () => ({ track: trackMock }),
}));

vi.mock('@/app/composables/useMessage', () => ({
	useMessage: () => ({ confirm: confirmMock, alert: vi.fn(), prompt: vi.fn() }),
}));

vi.mock('@n8n/composables/useToast', () => ({
	useToast: () => ({ showError: showErrorMock, showMessage: showMessageMock }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		push,
		replace: push,
		resolve: ({ query }: { query: Record<string, string> }) => ({
			href: '?' + new URLSearchParams(query).toString(),
		}),
	}),
	useRoute: () => ({ params: {}, query: routeQuery }),
	RouterLink: vi.fn(),
}));

/** Answers the skill delete dialog. `removeSource` ticks the source checkbox first. */
async function confirmSkillDelete({ removeSource = false } = {}) {
	const dialog = await screen.findByTestId('skill-delete-dialog');
	if (removeSource) await userEvent.click(within(dialog).getByRole('checkbox'));
	await userEvent.click(within(dialog).getByRole('button', { name: 'Delete skill' }));
	return dialog;
}

function skill(overrides: Partial<SkillListItem> = {}): SkillListItem {
	return {
		id: 's1',
		name: 'research-search',
		description: 'Find research and cite the evidence.',
		scope: 'instance',
		projectId: null,
		projectName: null,
		projectType: null,
		source: 'ui',
		createdBy: null,
		latestVersion: 1,
		availableToAssistant: false,
		usedByAgents: 0,
		availableToMCP: false,
		canEdit: true,
		canDelete: true,
		canStopSyncing: false,
		syncState: null,
		sourceId: null,
		createdAt: '2026-10-01T00:00:00.000Z',
		updatedAt: '2026-10-01T00:00:00.000Z',
		...overrides,
	};
}

function detail(overrides: Partial<SkillDetail> = {}): SkillDetail {
	return {
		...skill(),
		skill: {
			name: 'research-search',
			description: 'Find research and cite the evidence.',
			instructions: 'Cite every source.',
		},
		skillHash: 'hash-1',
		usedBy: { drafts: [], pins: [], hiddenAgents: 0 },
		syncedFrom: null,
		...overrides,
	};
}

function assignVariant(variant: string | undefined, discover?: string) {
	mockedStore(usePostHog).getVariant.mockImplementation((flag) => {
		if (flag === RECOMMENDED_SKILLS_EXPERIMENT.name) return variant;
		if (flag === SKILLS_DISCOVER_EXPERIMENT.name) return discover;
		return undefined;
	});
}

const renderView = createComponentRenderer(SettingsSkillsView);

let skillsStore: MockedStore<typeof useSkillsStore>;
let uiStore: MockedStore<typeof useUIStore>;

/** The data the page handed to the skill modal on its last open. */
function lastModalData(): AgentSkillModalData {
	const call = uiStore.openModalWithData.mock.calls.at(-1);
	if (!call) throw new Error('The modal was not opened');
	return call[0].data as AgentSkillModalData;
}

/** Opens the "Create skills" menu and picks one item. */
async function pickCreateItem(view: ReturnType<typeof renderView>, testId: string) {
	await userEvent.click(view.getByTestId('skills-create-menu-button'));
	await userEvent.click(await view.findByTestId(testId));
}

/** The labels of the open "Create skills" menu, in order. */
function createMenuLabels(): string[] {
	return screen.getAllByRole('menuitem').map((item) => item.textContent?.trim() ?? '');
}

/** A SKILL.md the import reads as a skill. */
function skillFile(content = '---\nname: brand-voice\ndescription: Write copy.\n---\nBe brief.') {
	return new File([content], 'SKILL.md', { type: 'text/markdown' });
}

function skillMarkdown(name: string) {
	return `---\nname: ${name}\ndescription: Write copy.\n---\nBe brief.`;
}

function zipFile(entries: Record<string, string>) {
	const files = Object.fromEntries(
		Object.entries(entries).map(([path, content]) => [path, strToU8(content)]),
	);
	return new File([zipSync(files)], 'skills.zip', { type: 'application/zip' });
}

function setPermissions({
	instance = false,
	projects = [] as Array<Partial<ProjectListItem>>,
}: { instance?: boolean; projects?: Array<Partial<ProjectListItem>> } = {}) {
	mockedStore(useUsersStore).currentUser = mock<IUser>({
		id: 'user-1',
		globalScopes: instance ? ['skill:read', 'skill:create'] : [],
	});
	const projectsStore = mockedStore(useProjectsStore);
	projectsStore.personalProject = {
		id: 'personal-1',
		name: 'Me <me@n8n.io>',
		type: 'personal',
		scopes: ['projectSkill:read', 'projectSkill:create'],
	} as never;
	projectsStore.myProjects = [
		{
			id: 'personal-1',
			name: 'Me <me@n8n.io>',
			type: 'personal',
			scopes: ['projectSkill:read', 'projectSkill:create'],
		},
		...projects,
	] as ProjectListItem[];
	projectsStore.getMyProjects.mockResolvedValue(undefined);
}

function setMcpSettings(mcpAccessEnabled: boolean, skillsEnabled: boolean) {
	mockedStore(useSettingsStore).moduleSettings.mcp = {
		mcpAccessEnabled,
		skillsEnabled,
		mcpManagedByEnv: false,
		autoExposeNewWorkflows: false,
		preferencesEnabled: false,
	};
}

describe('SettingsSkillsView', () => {
	beforeEach(() => {
		createTestingPinia();
		setMcpSettings(true, true);
		localStorage.clear();
		skillsStore = mockedStore(useSkillsStore);
		skillsStore.loading = false;
		skillsStore.skills = [];
		skillsStore.count = 0;
		uiStore = mockedStore(useUIStore);
		setPermissions();
		for (const key of Object.keys(routeQuery)) delete routeQuery[key];
		push.mockClear();
		push.mockImplementation(({ query }: { query?: Record<string, string> }) => {
			if (!query) return;
			for (const key of Object.keys(routeQuery)) delete routeQuery[key];
			for (const [key, value] of Object.entries(query)) {
				if (value !== undefined) routeQuery[key] = value;
			}
		});
		confirmMock.mockClear();
		confirmMock.mockResolvedValue('confirm');
		showMessageMock.mockClear();
		showErrorMock.mockClear();
		trackMock.mockClear();
		saveAsMock.mockClear();
		usageNoticeMock.mockReset();
		usageNoticeMock.mockResolvedValue(null);
		skillsStore.fetchAgents.mockResolvedValue([{ id: 'agent-1', name: 'Support bot' }]);
		skillsStore.fetchCreators.mockResolvedValue([
			{ id: 'user-2', email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace' },
		]);
	});

	/** Opens the filters popover and picks an option of one filter. */
	async function pickFilter(
		view: ReturnType<typeof renderView>,
		testId: string,
		optionText: string,
	) {
		if (!view.queryByTestId('resources-list-filters-dropdown')) {
			await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
		}
		const select = await view.findByTestId(testId);
		const popup = within(select).queryByRole('button', { name: 'Show popup' });
		if (popup) {
			await userEvent.click(popup);
		} else {
			const combobox =
				select.getAttribute('role') === 'combobox'
					? select
					: within(select).getAllByRole('combobox')[0];
			await userEvent.click(combobox);
		}
		await userEvent.click(await screen.findByRole('option', { name: optionText }));
		// A multiple select stays open. Close it so the next control can be clicked.
		await userEvent.keyboard('{Escape}');
	}

	it.each([true, false])(
		'shows the enterprise readiness badge only on the enterprise plan (%s)',
		async (enterprise) => {
			mockedStore(useSettingsStore).isEnterprisePlan = enterprise;
			const view = renderView();
			await new Promise(process.nextTick);

			expect(!!view.queryByTestId('skills-enterprise-readiness-badge')).toBe(enterprise);
		},
	);

	it('loads the first page of 10 skills on mount', async () => {
		renderView();
		await new Promise(process.nextTick);

		expect(skillsStore.fetchSkills).toHaveBeenCalledWith({
			skip: 0,
			take: 10,
			sortBy: 'updatedAt:desc',
		});
	});

	it.each([false, true])(
		'hides creation on a protected instance with skills=%s',
		async (hasSkills) => {
			mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
			setPermissions({ instance: true });
			routeQuery.create = 'true';
			if (hasSkills) {
				skillsStore.skills = [skill({ canEdit: false, canDelete: false })];
				skillsStore.count = 1;
				skillsStore.fetchSkill.mockResolvedValue(detail({ canEdit: false, canDelete: false }));
			}
			const view = renderView();
			await new Promise(process.nextTick);

			expect(view.queryByTestId('skills-create-menu')).not.toBeInTheDocument();
			expect(view.queryByTestId('skills-empty-create-menu')).not.toBeInTheDocument();
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			if (hasSkills) {
				await userEvent.click(view.getByText('research-search'));
				await waitFor(() => expect(lastModalData().readOnly).toBe(true));
			}
		},
	);

	describe('pagination preferences', () => {
		const key = 'n8n-skills-pagination:alice';

		beforeEach(() => {
			mockedStore(useUsersStore).currentUserId = 'alice';
			skillsStore.skills = [skill()];
			skillsStore.count = 200;
		});

		it('restores page and page size with a fresh store after changing the controls', async () => {
			const view = renderView();
			await userEvent.click(await view.findByTestId('pagination-sizes'));
			await userEvent.click(await screen.findByRole('option', { name: /25/ }));
			await userEvent.click(view.getByTestId('pagination-next'));
			await userEvent.click(view.getByTestId('pagination-next'));
			await waitFor(() =>
				expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ page: 2, itemsPerPage: 25 }),
			);
			view.unmount();

			createTestingPinia();
			setPermissions();
			mockedStore(useUsersStore).currentUserId = 'alice';
			skillsStore = mockedStore(useSkillsStore);
			skillsStore.count = 200;
			skillsStore.skills = [skill()];
			renderView();
			await waitFor(() =>
				expect(skillsStore.fetchSkills).toHaveBeenCalledWith({
					skip: 50,
					take: 25,
					sortBy: 'updatedAt:desc',
				}),
			);
		});

		it.each([false, true])('clamps and saves an invalid page with grouping=%s', async (grouped) => {
			localStorage.setItem(key, JSON.stringify({ page: 99, itemsPerPage: 10 }));
			mockedStore(useSettingsStore).moduleSettings.skills = {
				skillSyncEnabled: grouped,
				skillSyncManagedByEnv: false,
			};
			skillsStore.fetchSources.mockResolvedValue([]);
			skillsStore.fetchSkills.mockImplementation(async () => {
				skillsStore.count = 23;
				if (grouped) {
					skillsStore.page = 2;
					skillsStore.pageCount = 3;
				}
				return {
					data: skillsStore.skills,
					count: 23,
					...(grouped ? { page: 2, pageCount: 3 } : {}),
				};
			});
			renderView();
			await waitFor(() =>
				expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ page: 2, itemsPerPage: 10 }),
			);
			if (!grouped) {
				expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
					expect.objectContaining({ skip: 20, take: 10 }),
				);
			}
		});

		it('keeps pagination preferences separate for each user', async () => {
			localStorage.setItem(key, JSON.stringify({ page: 2, itemsPerPage: 25 }));
			mockedStore(useUsersStore).currentUserId = 'bob';
			const view = renderView();
			await waitFor(() =>
				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.objectContaining({ skip: 0, take: 10 }),
				),
			);
			await userEvent.click(view.getByTestId('pagination-next'));
			await waitFor(() =>
				expect(JSON.parse(localStorage.getItem('n8n-skills-pagination:bob')!)).toEqual({
					page: 1,
					itemsPerPage: 10,
				}),
			);
			expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ page: 2, itemsPerPage: 25 });
		});

		it.each([
			{ page: -1, itemsPerPage: 0 },
			{ page: '2', itemsPerPage: 123 },
		])('uses defaults for invalid saved values %j', async (saved) => {
			localStorage.setItem(key, JSON.stringify(saved));
			renderView();
			await waitFor(() =>
				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.objectContaining({ skip: 0, take: 10 }),
				),
			);
		});

		it('resets a restored page when the filter changes and keeps the page size', async () => {
			localStorage.setItem(key, JSON.stringify({ page: 2, itemsPerPage: 25 }));
			const view = renderView();
			await waitFor(() =>
				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.objectContaining({ skip: 50, take: 25 }),
				),
			);
			await pickFilter(view, 'skills-filter-scope', 'Projects');
			await waitFor(() =>
				expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
					expect.objectContaining({ skip: 0, take: 25, scope: 'project' }),
				),
			);
			await waitFor(() =>
				expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ page: 0, itemsPerPage: 25 }),
			);
		});
	});

	it('shows the empty state when there are no skills', async () => {
		const { findByTestId } = renderView();

		expect(await findByTestId('skills-empty-state')).toHaveTextContent('No skills yet');
	});

	it('opens the "Create skills" menu from the empty state', async () => {
		const view = renderView();
		await view.findByTestId('skills-empty-state');

		await userEvent.click(view.getByTestId('skills-empty-create-button'));

		expect(await view.findByTestId('skills-create-upload-folder')).toBeInTheDocument();
		await userEvent.click(view.getByTestId('skills-create-manual'));
		expect(lastModalData().initialStep).toBe('manual');
	});

	it('reports the visit once, with the total count', async () => {
		skillsStore.fetchSkills.mockImplementation(async () => {
			skillsStore.count = 72;
			return { count: 72, data: [] };
		});

		renderView();
		await new Promise(process.nextTick);

		expect(trackMock).toHaveBeenCalledTimes(1);
		expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILLS, {
			count: 72,
		});
	});

	it('reports no visit when the load fails', async () => {
		skillsStore.fetchSkills.mockRejectedValueOnce(new Error('offline'));

		renderView();
		await new Promise(process.nextTick);

		expect(trackMock).not.toHaveBeenCalled();
	});

	it('does not show the empty state when the load fails', async () => {
		skillsStore.fetchSkills.mockRejectedValueOnce(new Error('offline'));

		const { queryByTestId } = renderView();
		await new Promise(process.nextTick);

		expect(showErrorMock).toHaveBeenCalled();
		expect(queryByTestId('skills-empty-state')).not.toBeInTheDocument();
	});

	describe('search', () => {
		beforeEach(() => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('searches on the server and says when nothing matches', async () => {
			const { getByTestId, findByTestId, queryByTestId } = renderView();
			await new Promise(process.nextTick);

			await userEvent.type(getByTestId('skills-search'), 'brand');
			await vi.runAllTimersAsync();

			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith({
				skip: 0,
				take: 10,
				search: 'brand',
				sortBy: 'updatedAt:desc',
			});
			expect(await findByTestId('skills-no-results')).toHaveTextContent(
				'No skills match your search or filter',
			);
			expect(queryByTestId('skills-empty-state')).not.toBeInTheDocument();
		});

		it('keeps the no-results state, not "No skills yet", while a cleared search reloads', async () => {
			const { getByTestId, findByTestId, queryByTestId } = renderView();
			await new Promise(process.nextTick);
			await userEvent.type(getByTestId('skills-search'), 'brand');
			await vi.runAllTimersAsync();
			await findByTestId('skills-no-results');

			const pending = Promise.withResolvers<{ count: number; data: SkillListItem[] }>();
			skillsStore.fetchSkills.mockReturnValueOnce(pending.promise);
			await userEvent.clear(getByTestId('skills-search'));
			await vi.runAllTimersAsync();

			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith({
				skip: 0,
				take: 10,
				sortBy: 'updatedAt:desc',
			});
			expect(queryByTestId('skills-empty-state')).not.toBeInTheDocument();
			expect(getByTestId('skills-no-results')).toBeInTheDocument();

			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			pending.resolve({ count: 1, data: skillsStore.skills });
			await waitFor(() => expect(queryByTestId('skills-no-results')).not.toBeInTheDocument());
			expect(queryByTestId('skills-empty-state')).not.toBeInTheDocument();
			expect(getByTestId('skill-name')).toHaveTextContent('research-search');
		});

		it('keeps the previous rows instead of the loading rows while a search reloads', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			const { getByTestId, container } = renderView();
			await new Promise(process.nextTick);

			skillsStore.fetchSkills.mockImplementationOnce(async () => {
				skillsStore.loading = true;
				return await new Promise(() => {});
			});
			await userEvent.type(getByTestId('skills-search'), 'res');
			await vi.runAllTimersAsync();

			expect(getByTestId('skill-name')).toHaveTextContent('research-search');
			expect(container.querySelector('.table--loading')).not.toBeInTheDocument();
		});

		it('ignores a slower earlier search that ends after a newer one', async () => {
			const { getByTestId, findByTestId } = renderView();
			await new Promise(process.nextTick);

			const stale = Promise.withResolvers<never>();
			skillsStore.fetchSkills.mockReturnValueOnce(stale.promise);
			await userEvent.type(getByTestId('skills-search'), 'brand');
			await vi.runAllTimersAsync();
			await userEvent.clear(getByTestId('skills-search'));
			await vi.runAllTimersAsync();
			expect(await findByTestId('skills-empty-state')).toBeInTheDocument();

			stale.reject(new Error('offline'));
			await new Promise(process.nextTick);

			expect(showErrorMock).not.toHaveBeenCalled();
			expect(getByTestId('skills-empty-state')).toBeInTheDocument();
		});
	});

	it('filters by scope on the server and counts the filter', async () => {
		const view = renderView();
		await new Promise(process.nextTick);

		await pickFilter(view, 'skills-filter-scope', 'Projects');

		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith({
				skip: 0,
				take: 10,
				scope: 'project',
				sortBy: 'updatedAt:desc',
			}),
		);
		expect(view.getByTestId('resources-list-filters-count')).toHaveTextContent('1');
	});

	it('offers only the scope kinds in the scope filter, not single projects', async () => {
		setPermissions({ projects: [{ id: 'team-1', name: 'Marketing', type: 'team', scopes: [] }] });
		const view = renderView();
		await new Promise(process.nextTick);

		await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
		const items = await getDropdownItems(await view.findByTestId('skills-filter-scope'));

		expect([...items].map((item) => item.textContent?.trim())).toEqual(['Global', 'Projects']);
	});

	it('keeps source filtering and source search copy behind Skill Sync', async () => {
		const view = renderView();
		await userEvent.click(view.getByTestId('resources-list-filters-trigger'));

		expect(view.queryByTestId('skills-filter-source')).not.toBeInTheDocument();
		expect(view.getByTestId('skills-search')).toHaveAttribute(
			'placeholder',
			'Search skills by name...',
		);
	});

	it('combines the agent and creator filters with the search, from the first page', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const view = renderView();
		await new Promise(process.nextTick);

		await userEvent.type(view.getByTestId('skills-search'), 'voice');
		await vi.runAllTimersAsync();
		await pickFilter(view, 'skills-filter-agent', 'Support bot');
		await pickFilter(view, 'skills-filter-created-by', 'Ada Lovelace');

		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith({
				skip: 0,
				take: 10,
				search: 'voice',
				agentId: 'agent-1',
				createdById: 'user-2',
				sortBy: 'updatedAt:desc',
			}),
		);
		expect(skillsStore.fetchAgents).toHaveBeenCalledWith({});
		expect(view.getByTestId('resources-list-filters-count')).toHaveTextContent('2');
		vi.useRealTimers();
	});

	it.each([
		['skills-filter-scope', 'Projects'],
		['skills-filter-agent', 'Support bot'],
		['skills-filter-created-by', 'Ada Lovelace'],
	])(
		'says no skills match, not "No skills yet", when %s matches nothing',
		async (testId, option) => {
			const view = renderView();
			await new Promise(process.nextTick);
			expect(await view.findByTestId('skills-empty-state')).toBeInTheDocument();

			await pickFilter(view, testId, option);

			expect(await view.findByTestId('skills-no-results')).toBeInTheDocument();
			expect(view.queryByTestId('skills-empty-state')).not.toBeInTheDocument();
		},
	);

	it.each(['Support bot', 'agent-1'])(
		'keeps the other agents when the field searches for the selected %s',
		async (term) => {
			skillsStore.fetchAgents.mockImplementation(async (query?: { search?: string }) =>
				query?.search === 'Support bot' || query?.search === 'agent-1'
					? [{ id: 'agent-1', name: 'Support bot' }]
					: [
							{ id: 'agent-1', name: 'Support bot' },
							{ id: 'agent-2', name: 'Sales bot' },
						],
			);
			const view = renderView();
			await new Promise(process.nextTick);
			await pickFilter(view, 'skills-filter-agent', 'Support bot');

			// The combobox writes the selected label, or the raw id, into the input and emits it.
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const input = within(view.getByTestId('skills-filter-agent')).getByRole('combobox');
			await userEvent.clear(input);
			await userEvent.type(input, term);
			await vi.runAllTimersAsync();
			vi.useRealTimers();

			expect(skillsStore.fetchAgents).not.toHaveBeenCalledWith({ search: term });
			const select = view.getByTestId('skills-filter-agent');
			if (screen.queryAllByRole('option').length === 0) {
				await userEvent.click(within(select).getByRole('button', { name: 'Show popup' }));
			}
			await waitFor(() =>
				expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
					'Support bot',
					'Sales bot',
				]),
			);
		},
	);

	it('searches agents on the server for the agent filter', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const view = renderView();
		await new Promise(process.nextTick);
		await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
		const select = await view.findByTestId('skills-filter-agent');

		await userEvent.type(within(select).getByRole('combobox'), 'sup');
		await vi.runAllTimersAsync();

		expect(skillsStore.fetchAgents).toHaveBeenLastCalledWith({ search: 'sup' });
		vi.useRealTimers();
	});

	it('keeps the name of the picked agent when a later search leaves it out', async () => {
		const view = renderView();
		await new Promise(process.nextTick);
		await pickFilter(view, 'skills-filter-agent', 'Support bot');

		skillsStore.fetchAgents.mockResolvedValue([{ id: 'agent-2', name: 'Sales bot' }]);
		vi.useFakeTimers({ shouldAdvanceTime: true });
		await userEvent.type(
			within(view.getByTestId('skills-filter-agent')).getByRole('combobox'),
			'sal',
		);
		await vi.runAllTimersAsync();
		vi.useRealTimers();

		await waitFor(() =>
			expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
				'Support bot',
				'Sales bot',
			]),
		);
		expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
			expect.objectContaining({ agentId: 'agent-1' }),
		);
	});

	it('forgets the picked agent when the filters are reset', async () => {
		const view = renderView();
		await new Promise(process.nextTick);
		await pickFilter(view, 'skills-filter-agent', 'Support bot');

		await userEvent.click(
			within(view.getByTestId('resources-list-filters-dropdown')).getByText('Reset all'),
		);
		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
				expect.not.objectContaining({ agentId: expect.anything() }),
			),
		);

		skillsStore.fetchAgents.mockResolvedValue([{ id: 'agent-2', name: 'Sales bot' }]);
		vi.useFakeTimers({ shouldAdvanceTime: true });
		await userEvent.type(
			within(view.getByTestId('skills-filter-agent')).getByRole('combobox'),
			'sal',
		);
		await vi.runAllTimersAsync();
		vi.useRealTimers();

		await waitFor(() =>
			expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
				'Sales bot',
			]),
		);
	});

	it('still loads the list when the filter options fail to load', async () => {
		skillsStore.fetchAgents.mockRejectedValue(new Error('offline'));
		skillsStore.fetchCreators.mockRejectedValue(new Error('offline'));

		renderView();
		await new Promise(process.nextTick);

		expect(skillsStore.fetchSkills).toHaveBeenCalled();
		expect(showErrorMock).not.toHaveBeenCalled();
	});

	it('sorts on the server and turns the order around instead of clearing it', async () => {
		skillsStore.skills = [skill()];
		skillsStore.count = 1;
		const { getByRole } = renderView();
		await new Promise(process.nextTick);
		const header = (title: string) => getByRole('button', { name: title });

		await userEvent.click(header('Skill'));
		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
				expect.objectContaining({ sortBy: 'name:asc' }),
			),
		);
		await userEvent.click(header('Skill'));
		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
				expect.objectContaining({ sortBy: 'name:desc' }),
			),
		);
		await userEvent.click(header('Skill'));
		await waitFor(() =>
			expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
				expect.objectContaining({ sortBy: 'name:asc' }),
			),
		);
	});

	describe('create', () => {
		it('offers Upload folder, Upload SKILL.md and Create manually to every creator', async () => {
			const view = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(view.getByTestId('skills-create-menu-button'));

			await view.findByTestId('skills-create-manual');
			expect(createMenuLabels()).toEqual([
				'Upload folder',
				'Upload SKILL.md',
				'Upload ZIP',
				'Create manually',
			]);
			expect(view.queryByTestId('skills-create-github')).not.toBeInTheDocument();
		});

		it('opens the form at once from "Create manually"', async () => {
			const view = renderView();
			await new Promise(process.nextTick);

			await pickCreateItem(view, 'skills-create-manual');

			expect(lastModalData().initialStep).toBe('manual');
			expect(lastModalData().skill).toBeUndefined();
		});

		it('opens the folder picker from "Upload folder" and fills the modal with the skill', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const input = view.getByTestId<HTMLInputElement>('skills-upload-folder-input');
			const pick = vi.spyOn(input, 'click');
			expect(input).toHaveAttribute('webkitdirectory');

			await pickCreateItem(view, 'skills-create-upload-folder');
			expect(pick).toHaveBeenCalled();
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			await fireEvent.change(input, { target: { files: [skillFile()] } });

			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
			expect(lastModalData().skill).toEqual({
				name: 'brand-voice',
				description: 'Write copy.',
				instructions: 'Be brief.',
			});
			expect(lastModalData().initialMethod).toBe('upload');
			expect(lastModalData().initialStep).toBeUndefined();
			expect(lastModalData().scopeOptions?.[0]?.value).toBe('project:personal-1');
		});

		it('opens the file picker from "Upload SKILL.md" and fills the modal with the skill', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const input = view.getByTestId<HTMLInputElement>('skills-upload-file-input');
			const pick = vi.spyOn(input, 'click');
			expect(input).toHaveAttribute('accept', '.md,text/markdown');

			await pickCreateItem(view, 'skills-create-upload-file');
			expect(pick).toHaveBeenCalled();
			await fireEvent.change(input, { target: { files: [skillFile()] } });

			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
			expect(lastModalData().skill?.name).toBe('brand-voice');
			expect(lastModalData().initialMethod).toBe('upload');
		});

		it('shows a translated error and keeps the modal closed when the upload cannot be read', async () => {
			const view = renderView();
			await new Promise(process.nextTick);

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [skillFile('No frontmatter here')] },
			});

			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(showErrorMock).toHaveBeenCalledWith(
				new Error('SKILL.md must start with YAML frontmatter.'),
				'Could not upload the skill',
			);
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		});

		it('names the number of skills when the folder holds more than one', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const files = ['a', 'b'].map((folder) => {
				const file = skillFile();
				Object.defineProperty(file, 'webkitRelativePath', { value: `root/${folder}/SKILL.md` });
				return file;
			});

			await fireEvent.change(view.getByTestId('skills-upload-folder-input'), {
				target: { files },
			});

			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(showErrorMock).toHaveBeenCalledWith(
				new Error('This folder holds 2 skills. Upload one skill folder at a time.'),
				'Could not upload the skill',
			);
		});

		it('shows the generic translated error when the file cannot be read', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const unreadable = skillFile();
			Object.defineProperty(unreadable, 'text', {
				value: async () => await Promise.reject(new Error('disk')),
			});

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [unreadable] },
			});

			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(showErrorMock).toHaveBeenCalledWith(
				new Error('Could not import the skill. Check the selected files and try again.'),
				'Could not upload the skill',
			);
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		});

		it('reads one upload at a time, so a second pick cannot open the modal twice', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const read = Promise.withResolvers<string>();
			const slow = skillFile();
			Object.defineProperty(slow, 'text', { value: async () => await read.promise });

			await fireEvent.change(view.getByTestId('skills-upload-folder-input'), {
				target: { files: [slow] },
			});
			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [skillFile()] },
			});
			read.resolve('---\nname: slow-skill\ndescription: d\n---\ni');

			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1));
			await new Promise(process.nextTick);
			expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
			expect(lastModalData().skill?.name).toBe('slow-skill');
		});

		it('drops an upload that finishes after the user left the page', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const read = Promise.withResolvers<string>();
			const slow = skillFile();
			Object.defineProperty(slow, 'text', { value: async () => await read.promise });

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [slow] },
			});
			view.unmount();
			read.reject(new Error('disk'));
			await new Promise(process.nextTick);
			await new Promise(process.nextTick);

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('drops an upload when the user opens an existing skill before it finishes', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail());
			const view = renderView();
			await new Promise(process.nextTick);
			const read = Promise.withResolvers<string>();
			const slow = skillFile();
			Object.defineProperty(slow, 'text', { value: async () => await read.promise });

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [slow] },
			});
			await userEvent.click(view.getByText('research-search'));
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1));
			const editData = lastModalData();
			read.resolve('---\nname: slow-skill\ndescription: d\n---\ni');
			await new Promise(process.nextTick);
			await new Promise(process.nextTick);

			expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
			expect(lastModalData()).toBe(editData);
			expect(editData.skill?.name).not.toBe('slow-skill');
		});

		it('ignores a cancelled picker', async () => {
			const view = renderView();
			await new Promise(process.nextTick);

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [] },
			});
			await new Promise(process.nextTick);

			expect(showErrorMock).not.toHaveBeenCalled();
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		});

		it('opens the zip picker from "Upload ZIP" and fills the modal with its only skill', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			const input = view.getByTestId<HTMLInputElement>('skills-upload-zip-input');
			const pick = vi.spyOn(input, 'click');
			expect(input).toHaveAttribute('accept', '.zip,application/zip');

			await pickCreateItem(view, 'skills-create-upload-zip');
			expect(pick).toHaveBeenCalled();
			await fireEvent.change(input, {
				target: { files: [zipFile({ 'brand-voice/SKILL.md': skillMarkdown('brand-voice') })] },
			});

			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
			expect(lastModalData().skill).toEqual({
				name: 'brand-voice',
				description: 'Write copy.',
				instructions: 'Be brief.',
				references: undefined,
			});
			expect(lastModalData().initialMethod).toBe('upload');
			expect(view.queryByTestId('skill-zip-import-dialog')).not.toBeInTheDocument();
		});

		it('reviews ZIP files without scan results and imports only selected skills', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			await fireEvent.change(view.getByTestId('skills-upload-zip-input'), {
				target: {
					files: [
						zipFile({
							'writing/brand/SKILL.md': skillMarkdown('brand-voice'),
							'writing/brand/references/tone.md': 'Be warm.',
							'writing/brand/scripts/check.py': 'print(42)',
							'writing/research/SKILL.md': skillMarkdown('research'),
						}),
					],
				},
			});
			const dialog = within(await screen.findByTestId('skill-zip-import-dialog'));
			expect(dialog.getByRole('checkbox', { name: 'writing' })).toBeChecked();
			expect(dialog.getByText('Be brief.')).toBeInTheDocument();
			expect(dialog.getByText(/tone.md/)).toBeInTheDocument();
			expect(dialog.getByText(/check.py/)).toBeInTheDocument();
			expect(dialog.queryByTestId('skill-source-tabs')).not.toBeInTheDocument();
			expect(dialog.queryByTestId('skill-source-file-link')).not.toBeInTheDocument();
			await userEvent.click(dialog.getByRole('checkbox', { name: 'Select all' }));
			const submit = dialog.getByTestId('skill-zip-import-submit');
			await userEvent.click(submit);
			const selection = dialog.getByRole('group', { name: 'Skills' });
			expect(selection).toHaveAccessibleDescription('Select at least one skill to import');
			expect(selection).toHaveFocus();
			expect(selection).toHaveAttribute('aria-invalid', 'true');
			expect(skillsStore.createSkill).not.toHaveBeenCalled();

			await userEvent.click(dialog.getByRole('checkbox', { name: 'brand-voice' }));
			expect(dialog.queryByText('Select at least one skill to import')).not.toBeInTheDocument();
			expect(selection).not.toHaveAttribute('aria-invalid');
			await userEvent.click(submit);
			expect(skillsStore.createSkill.mock.calls.map(([payload]) => payload.skill.name)).toEqual([
				'brand-voice',
			]);
			expect(skillsStore.createSkill.mock.calls[0][0].skill.references).toContainEqual({
				path: 'scripts/check.py',
				content: 'print(42)',
			});
		});

		it('imports every skill of a ZIP into the chosen scope', async () => {
			const view = renderView();
			await new Promise(process.nextTick);
			skillsStore.fetchSkills.mockClear();

			await fireEvent.change(view.getByTestId('skills-upload-zip-input'), {
				target: {
					files: [
						zipFile({
							'plugin/skills/brand-voice/SKILL.md': skillMarkdown('brand-voice'),
							'plugin/skills/research/SKILL.md': skillMarkdown('research'),
						}),
					],
				},
			});
			const dialog = await screen.findByTestId('skill-zip-import-dialog');
			expect(within(dialog).getByText('brand-voice')).toBeInTheDocument();
			expect(within(dialog).getByText('research')).toBeInTheDocument();
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();

			await userEvent.click(within(dialog).getByTestId('skill-zip-import-submit'));

			await waitFor(() =>
				expect(screen.queryByTestId('skill-zip-import-dialog')).not.toBeInTheDocument(),
			);
			expect(skillsStore.createSkill.mock.calls.map(([payload]) => payload)).toEqual(
				['brand-voice', 'research'].map((name) => ({
					scope: 'project',
					projectId: 'personal-1',
					skill: expect.objectContaining({ name }),
					method: 'upload',
					telemetry: undefined,
				})),
			);
			expect(showMessageMock).toHaveBeenCalledWith({
				title: 'Imported 2 skills',
				type: 'success',
			});
			expect(skillsStore.fetchSkills).toHaveBeenCalled();
		});

		it('shows the reason and retries only failed skills in the new project', async () => {
			setPermissions({
				projects: [
					{ id: 'team-1', name: 'Marketing', type: 'team', scopes: ['projectSkill:create'] },
				],
			});
			skillsStore.createSkill
				.mockResolvedValueOnce(detail({ id: 's-new' }))
				.mockRejectedValueOnce(
					new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
				);
			skillsStore.createSkill.mockResolvedValueOnce(detail({ id: 's-retry' }));
			const view = renderView();
			await new Promise(process.nextTick);

			await fireEvent.change(view.getByTestId('skills-upload-zip-input'), {
				target: {
					files: [
						zipFile({
							'brand-voice/SKILL.md': skillMarkdown('brand-voice'),
							'research/SKILL.md': skillMarkdown('research'),
						}),
					],
				},
			});
			const dialog = await screen.findByTestId('skill-zip-import-dialog');
			await userEvent.click(within(dialog).getByTestId('skill-zip-import-submit'));

			expect(await within(dialog).findByRole('alert')).toHaveTextContent(
				'Could not import research (That name is taken, choose another).',
			);
			expect(within(dialog).queryByText('brand-voice')).not.toBeInTheDocument();
			expect(within(dialog).getByText('research')).toBeInTheDocument();
			expect(showMessageMock).toHaveBeenCalledWith({
				title: 'Imported 1 skill',
				type: 'success',
			});
			await userEvent.click(within(dialog).getByTestId('skill-zip-import-scope'));
			await userEvent.click(await screen.findByRole('option', { name: 'Marketing' }));
			await userEvent.click(within(dialog).getByTestId('skill-zip-import-submit'));
			await waitFor(() =>
				expect(screen.queryByTestId('skill-zip-import-dialog')).not.toBeInTheDocument(),
			);
			expect(
				skillsStore.createSkill.mock.calls.map(([{ projectId, skill }]) => [projectId, skill.name]),
			).toEqual([
				['personal-1', 'brand-voice'],
				['personal-1', 'research'],
				['team-1', 'research'],
			]);
		});

		it.each([
			[
				'names the SKILL.md of a skill in the ZIP that cannot be read',
				zipFile({
					'skills/ok/SKILL.md': skillMarkdown('ok'),
					'skills/broken/SKILL.md': '---\ndescription: d\n---\nBe brief.',
				}),
				'skills/broken/SKILL.md: SKILL.md is missing a name.',
			],
			[
				'explains how to fix a ZIP without skills',
				zipFile({ 'readme.md': 'No skills.' }),
				'The ZIP file has no SKILL.md. Put a SKILL.md file in each skill folder, then upload the ZIP again.',
			],
		])('%s', async (_, zip, message) => {
			const view = renderView();
			await new Promise(process.nextTick);

			await fireEvent.change(view.getByTestId('skills-upload-zip-input'), {
				target: { files: [zip] },
			});

			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(showErrorMock).toHaveBeenCalledWith(new Error(message), 'Could not upload the skill');
			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			expect(view.queryByTestId('skill-zip-import-dialog')).not.toBeInTheDocument();
		});

		it('offers the personal project and the team projects the user can write to', async () => {
			setPermissions({
				projects: [
					{ id: 'team-1', name: 'Marketing', type: 'team', scopes: ['projectSkill:create'] },
					{ id: 'team-2', name: 'Read only', type: 'team', scopes: ['projectSkill:read'] },
				],
			});
			const view = renderView();
			await new Promise(process.nextTick);

			await pickCreateItem(view, 'skills-create-manual');

			expect(lastModalData().scopeOptions).toEqual([
				{
					value: 'project:personal-1',
					label: 'Personal project',
					icon: 'user',
					target: { projectId: 'personal-1' },
				},
				{
					value: 'project:team-1',
					label: 'Marketing',
					icon: 'layers',
					target: { projectId: 'team-1' },
				},
			]);
		});

		it('offers Global only to users who may create instance skills', async () => {
			setPermissions({ instance: true });
			const view = renderView();
			await new Promise(process.nextTick);

			await pickCreateItem(view, 'skills-create-manual');

			expect(lastModalData().scopeOptions?.[0]).toEqual({
				value: 'instance',
				label: 'Global',
				icon: 'globe',
				target: { projectId: null },
			});
		});

		it('asks for a free default name in the scope the user picks', async () => {
			skillsStore.fetchNewSkillName.mockResolvedValue('New skill 2');
			const view = renderView();
			await new Promise(process.nextTick);
			await pickCreateItem(view, 'skills-create-manual');

			const name = await lastModalData().getDefaultName?.('project:personal-1');

			expect(name).toBe('New skill 2');
			expect(skillsStore.fetchNewSkillName).toHaveBeenCalledWith({
				scope: 'project',
				projectId: 'personal-1',
				name: 'New skill',
			});
		});

		it('creates the skill in the chosen scope', async () => {
			assignVariant('variant');
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			// The reloaded list holds the new skill.
			skillsStore.fetchSkills.mockImplementation(async () => {
				skillsStore.skills = [skill({ id: 's-new' })];
				skillsStore.count = 1;
				return { count: 1, data: skillsStore.skills };
			});
			const view = renderView();
			await new Promise(process.nextTick);
			await pickCreateItem(view, 'skills-create-manual');

			const content = {
				name: 'brand-voice',
				description: 'Write copy.',
				instructions: 'Be brief.',
			};
			void lastModalData().onConfirm({
				skill: content,
				scope: 'project:personal-1',
				method: 'upload',
			});
			await new Promise(process.nextTick);

			expect(skillsStore.createSkill).toHaveBeenCalledWith({
				scope: 'project',
				projectId: 'personal-1',
				skill: content,
				method: 'upload',
				telemetry: expect.objectContaining({
					navigation_source: 'direct_or_unknown',
					add_entry_point: 'skills_create_menu',
				}),
			});
			// The new row is the feedback, as on the preferences page.
			expect(showMessageMock).not.toHaveBeenCalled();
		});

		it('keeps the refreshed creators when a slower earlier read answers last', async () => {
			const first = Promise.withResolvers<SkillUserDto[]>();
			skillsStore.fetchCreators.mockReturnValueOnce(first.promise);
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			const view = renderView();
			await new Promise(process.nextTick);
			await pickCreateItem(view, 'skills-create-manual');
			void lastModalData().onConfirm({
				skill: { name: 'brand-voice', description: 'Write copy.', instructions: 'Be brief.' },
				scope: 'project:personal-1',
			});
			await new Promise(process.nextTick);

			first.resolve([{ id: 'user-3', email: 'old@example.com', firstName: 'Old', lastName: null }]);
			await new Promise(process.nextTick);

			await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
			const select = await view.findByTestId('skills-filter-created-by');
			await userEvent.click(within(select).getByRole('button', { name: 'Show popup' }));
			expect(screen.getAllByRole('option').map((item) => item.textContent?.trim())).toEqual([
				'Ada Lovelace',
			]);
		});

		it('reloads the creator filter after a create, so a first-time creator is listed', async () => {
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			const view = renderView();
			await new Promise(process.nextTick);
			expect(skillsStore.fetchCreators).toHaveBeenCalledTimes(1);
			await pickCreateItem(view, 'skills-create-manual');

			void lastModalData().onConfirm({
				skill: { name: 'brand-voice', description: 'Write copy.', instructions: 'Be brief.' },
				scope: 'project:personal-1',
			});
			await new Promise(process.nextTick);

			expect(skillsStore.fetchCreators).toHaveBeenCalledTimes(2);
		});

		it('keeps the modal open with the error on the name when the name is taken', async () => {
			skillsStore.createSkill.mockRejectedValue(
				new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
			);
			const view = renderView();
			await new Promise(process.nextTick);
			await pickCreateItem(view, 'skills-create-manual');

			const result = await lastModalData().onConfirm({
				skill: { name: 'brand-voice', description: 'Write copy.', instructions: 'Be brief.' },
				scope: 'project:personal-1',
			});

			expect(result).toEqual({ saved: false, nameError: SKILL_NAME_TAKEN_MESSAGE });
			expect(showErrorMock).not.toHaveBeenCalled();
		});

		it('says so when the search or the filter hides the new skill', async () => {
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			const view = renderView();
			await new Promise(process.nextTick);
			await pickCreateItem(view, 'skills-create-manual');

			void lastModalData().onConfirm({
				skill: { name: 'brand-voice', description: 'd', instructions: 'i' },
				scope: 'project:personal-1',
			});
			await new Promise(process.nextTick);

			expect(showMessageMock).toHaveBeenCalledWith({
				title: 'Skill created. Your search or filter hides it.',
				type: 'success',
			});
		});
	});

	describe('recommended skills', () => {
		const experimentProperties = {
			variant: 'variant',
			'$feature/143_recommended_skills': 'variant',
		};

		function addedEvents() {
			return trackMock.mock.calls.filter(
				([event]) => event === TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL,
			);
		}

		async function pickCard(container: HTMLElement, id: string) {
			await userEvent.click(
				within(within(container).getByTestId(`recommended-skill-${id}`)).getByTestId(
					'recommended-skill-use-button',
				),
			);
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
		}

		it('keeps the empty state and the menu in the control group, and tracks the exposure', async () => {
			assignVariant('control');
			const view = renderView();

			const emptyState = await view.findByTestId('skills-empty-state');
			expect(within(emptyState).getByText('No skills yet')).toBeVisible();
			expect(view.queryByTestId('recommended-skill-cards')).not.toBeInTheDocument();
			expect(mockedStore(usePostHog).trackExposure).toHaveBeenCalledWith(
				RECOMMENDED_SKILLS_EXPERIMENT.name,
			);

			await userEvent.click(view.getByTestId('skills-create-menu-button'));
			await view.findByTestId('skills-create-manual');
			expect(createMenuLabels()).toEqual([
				'Upload folder',
				'Upload SKILL.md',
				'Upload ZIP',
				'Create manually',
			]);
		});

		it('shows the recommended skills instead of the table in the empty state of the treatment', async () => {
			assignVariant('variant');
			const view = renderView();

			const emptyState = await view.findByTestId('skills-recommended-empty-state');
			expect(within(emptyState).getByText('Start with a recommended skill')).toBeVisible();
			expect(within(emptyState).getByTestId('recommended-skill-cards')).toBeVisible();
			expect(view.queryByTestId('skills-search')).not.toBeInTheDocument();
			expect(view.queryByTestId('skills-empty-state')).not.toBeInTheDocument();
			expect(view.queryByRole('table')).not.toBeInTheDocument();
			expect(mockedStore(usePostHog).trackExposure).toHaveBeenCalledWith(
				RECOMMENDED_SKILLS_EXPERIMENT.name,
			);
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_VIEWED_RECOMMENDED_SKILLS,
				{ entry_point: 'empty_state', ...experimentProperties },
			);

			await userEvent.click(within(emptyState).getByTestId('skills-empty-create-button'));
			await view.findByTestId('skills-create-manual');
			expect(createMenuLabels()).toEqual([
				'Upload folder',
				'Upload SKILL.md',
				'Upload ZIP',
				'Create manually',
			]);
		});

		it.each([
			{ variant: undefined, recommendations: false, discovery: false },
			{ variant: 'control', recommendations: false, discovery: false },
			{ variant: 'variant', recommendations: true, discovery: false },
			{ variant: undefined, recommendations: false, discovery: true },
			{ variant: 'variant', recommendations: true, discovery: true },
		])(
			'shows the assigned skills experience with Skill Sync enabled (%o)',
			async ({ variant, recommendations, discovery }) => {
				assignVariant(variant, discovery ? 'variant' : undefined);
				mockedStore(useSettingsStore).moduleSettings.skills = {
					skillSyncEnabled: true,
					skillSyncManagedByEnv: false,
				};
				const view = renderView();
				const emptyState = await view.findByTestId(
					recommendations ? 'skills-recommended-empty-state' : 'skills-empty-state',
				);
				expect(emptyState).toBeVisible();

				if (variant) {
					expect(mockedStore(usePostHog).trackExposure).toHaveBeenCalledWith(
						RECOMMENDED_SKILLS_EXPERIMENT.name,
					);
				} else {
					expect(mockedStore(usePostHog).trackExposure).not.toHaveBeenCalled();
				}
				if (discovery) {
					await userEvent.click(view.getByRole('tab', { name: 'Discover' }));
					expect(await view.findByTestId('skill-catalog')).toBeVisible();
					expect(view.queryByTestId('recommended-skill-cards')).not.toBeInTheDocument();
				} else {
					expect(view.queryByRole('tab', { name: 'Discover' })).not.toBeInTheDocument();
					expect(skillsStore.fetchSources).not.toHaveBeenCalledWith({ includeCatalogSkills: true });
				}
			},
		);

		it('tracks no exposure when the user has skills', async () => {
			assignVariant('variant');
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			renderView();
			await new Promise(process.nextTick);

			expect(mockedStore(usePostHog).trackExposure).not.toHaveBeenCalled();
		});

		it('tracks the exposure when the variant arrives after the page', async () => {
			const lateVariant = ref<string>();
			mockedStore(usePostHog).getVariant.mockImplementation((flag) =>
				String(flag) === RECOMMENDED_SKILLS_EXPERIMENT.name ? lateVariant.value : undefined,
			);
			renderView();
			await new Promise(process.nextTick);
			expect(mockedStore(usePostHog).trackExposure).not.toHaveBeenCalled();

			lateVariant.value = 'variant';
			await nextTick();

			expect(mockedStore(usePostHog).trackExposure).toHaveBeenCalledExactlyOnceWith(
				RECOMMENDED_SKILLS_EXPERIMENT.name,
			);
		});

		it('tracks the exposure when the last skill goes away', async () => {
			assignVariant('variant');
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			renderView();
			await new Promise(process.nextTick);
			expect(mockedStore(usePostHog).trackExposure).not.toHaveBeenCalled();

			skillsStore.skills = [];
			skillsStore.count = 0;
			await nextTick();

			expect(mockedStore(usePostHog).trackExposure).toHaveBeenCalledExactlyOnceWith(
				RECOMMENDED_SKILLS_EXPERIMENT.name,
			);
		});

		it('tracks no exposure when a source with no synced skills replaces the empty state', async () => {
			assignVariant('variant');
			skillsStore.collapsedSources = [{ sourceId: 'src-1', index: 0, skillCount: 0 }];
			const view = renderView();
			await new Promise(process.nextTick);

			expect(mockedStore(usePostHog).trackExposure).not.toHaveBeenCalled();
			expect(view.queryByTestId('recommended-skill-cards')).not.toBeInTheDocument();
		});

		it('drops an upload when the user opens the recommended skills before it finishes', async () => {
			assignVariant('variant');
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			const view = renderView();
			await new Promise(process.nextTick);
			const read = Promise.withResolvers<string>();
			const slow = skillFile();
			Object.defineProperty(slow, 'text', { value: async () => await read.promise });

			await fireEvent.change(view.getByTestId('skills-upload-file-input'), {
				target: { files: [slow] },
			});
			await userEvent.click(view.getByTestId('skills-create-menu-button'));
			await userEvent.click(await view.findByTestId('skills-create-recommended'));
			await screen.findByTestId('recommended-skills-dialog');
			read.resolve('---\nname: slow-skill\ndescription: d\n---\ni');
			await new Promise(process.nextTick);
			await new Promise(process.nextTick);

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
		});

		it('opens the create modal filled in from a card and reports the saved skill', async () => {
			assignVariant('variant');
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			const view = renderView();

			await pickCard(await view.findByTestId('skills-recommended-empty-state'), 'cold-email');

			const data = lastModalData();
			expect(data.skill?.name).toBe('cold-email');
			expect(data.skill?.references?.map(({ path }) => path)).toEqual([
				'references/personalization.md',
				'references/frameworks.md',
				'references/subject-lines.md',
				'references/follow-up-sequences.md',
			]);
			expect(data.initialStep).toBeUndefined();
			expect(data.availableToAssistant).toBeUndefined();
			expect(addedEvents()).toHaveLength(0);

			await data.onConfirm({ skill: data.skill!, scope: 'project:personal-1', method: 'manual' });

			expect(skillsStore.createSkill).toHaveBeenCalledWith({
				scope: 'project',
				projectId: 'personal-1',
				skill: data.skill,
				method: 'manual',
				telemetry: expect.objectContaining({
					add_entry_point: 'recommended_empty_state',
					recommended_skill_id: 'cold-email',
				}),
			});
			expect(addedEvents()).toEqual([
				[
					TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL,
					{
						recommended_skill_id: 'cold-email',
						skill_id: 's-new',
						entry_point: 'empty_state',
						...experimentProperties,
					},
				],
			]);
		});

		it('reports no added skill when the save is refused', async () => {
			assignVariant('variant');
			skillsStore.createSkill.mockRejectedValue(new Error('Server down'));
			const view = renderView();

			await pickCard(await view.findByTestId('skills-recommended-empty-state'), 'humanizer');
			const data = lastModalData();
			const result = await data.onConfirm({ skill: data.skill!, scope: 'project:personal-1' });

			expect(result).toEqual({ saved: false });
			expect(addedEvents()).toHaveLength(0);
		});

		it('offers "Recommended skills" in the menu with Skill Sync enabled and shows the cards in a dialog', async () => {
			assignVariant('variant');
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.createSkill.mockResolvedValue(detail({ id: 's-new' }));
			mockedStore(useSettingsStore).moduleSettings.skills = {
				skillSyncEnabled: true,
				skillSyncManagedByEnv: false,
			};
			const view = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(view.getByTestId('skills-create-menu-button'));
			await view.findByTestId('skills-create-manual');
			expect(createMenuLabels()).toEqual([
				'Connect to GitHub',
				'Upload folder',
				'Upload SKILL.md',
				'Upload ZIP',
				'Create manually',
				'Recommended skills',
			]);
			await userEvent.click(view.getByTestId('skills-create-recommended'));

			const dialog = await screen.findByTestId('recommended-skills-dialog');
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_VIEWED_RECOMMENDED_SKILLS,
				{ entry_point: 'create_menu', ...experimentProperties },
			);
			await pickCard(dialog, 'research');

			await waitFor(() =>
				expect(screen.queryByTestId('recommended-skills-dialog')).not.toBeInTheDocument(),
			);
			const data = lastModalData();
			expect(data.skill?.name).toBe('research');
			await data.onConfirm({ skill: data.skill!, scope: 'project:personal-1' });
			expect(addedEvents()).toEqual([
				[
					TELEMETRY_EVENT.CONTEXT.USER_ADDED_RECOMMENDED_SKILL,
					{
						recommended_skill_id: 'research',
						skill_id: 's-new',
						entry_point: 'create_menu',
						...experimentProperties,
					},
				],
			]);

			await userEvent.click(view.getByTestId('skills-create-menu-button'));
			await userEvent.click(await view.findByTestId('skills-create-recommended'));
			const reopened = await screen.findByTestId('recommended-skills-dialog');
			expect(
				within(within(reopened).getByTestId('recommended-skill-research')).getByTestId(
					'recommended-skill-added',
				),
			).toHaveTextContent('Added');
			expect(within(reopened).getAllByTestId('recommended-skill-added')).toHaveLength(1);
		});

		it('drops the "Added" badge when the user deletes the skill they added from a card', async () => {
			assignVariant('variant');
			let serverSkills = [skill()];
			skillsStore.fetchSkills.mockImplementation(async () => {
				skillsStore.skills = serverSkills;
				skillsStore.count = serverSkills.length;
				return { count: serverSkills.length, data: serverSkills };
			});
			skillsStore.createSkill.mockImplementation(async () => {
				serverSkills = [skill({ id: 's-new', name: 'research' }), ...serverSkills];
				return detail({ id: 's-new' });
			});
			skillsStore.deleteSkill.mockImplementation(async (id: string) => {
				serverSkills = serverSkills.filter((item) => item.id !== id);
			});
			const view = renderView();
			await waitFor(() => expect(view.getAllByTestId('skill-name')).toHaveLength(1));

			await pickCreateItem(view, 'skills-create-recommended');
			await pickCard(await screen.findByTestId('recommended-skills-dialog'), 'research');
			const data = lastModalData();
			await data.onConfirm({ skill: data.skill!, scope: 'project:personal-1' });
			await waitFor(() => expect(view.getAllByTestId('skill-name')).toHaveLength(2));

			await userEvent.click(view.getAllByTestId('skill-actions')[0].querySelector('button')!);
			await waitFor(() =>
				expect(document.querySelector('[data-test-id="action-delete"]')).toBeInTheDocument(),
			);
			await userEvent.click(document.querySelector('[data-test-id="action-delete"]')!);
			await confirmSkillDelete();
			await waitFor(() => expect(skillsStore.deleteSkill).toHaveBeenCalledWith('s-new'));
			await waitFor(() => expect(view.getAllByTestId('skill-name')).toHaveLength(1));

			await pickCreateItem(view, 'skills-create-recommended');
			const reopened = await screen.findByTestId('recommended-skills-dialog');
			expect(within(reopened).getByTestId('recommended-skill-research')).toBeInTheDocument();
			expect(within(reopened).queryByTestId('recommended-skill-added')).not.toBeInTheDocument();
		});
	});

	describe('edit', () => {
		it.each([
			['instance', true, false, false],
			['instance', true, true, true],
			['project', true, true, true],
			['project', false, true, undefined],
		] as const)(
			'shows availability in the table and modal while the Assistant is on (%s, Assistant on %s)',
			async (scope, assistantOn, availableToAssistant, expected) => {
				mockedStore(useSettingsStore).moduleSettings = {
					'instance-ai': { enabled: assistantOn },
				} as never;
				skillsStore.skills = [skill({ scope, availableToAssistant })];
				skillsStore.count = 1;
				skillsStore.fetchSkill.mockResolvedValue(detail({ scope, availableToAssistant }));
				const { getByText, queryByTestId } = renderView();
				expect(queryByTestId('skill-assistant-badge') !== null).toBe(expected === true);
				await userEvent.click(getByText('research-search'));
				await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
				expect(lastModalData().availableToAssistant).toBe(expected);
			},
		);

		it('persists a toggle-only save and reloads the list', async () => {
			mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail());
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v1',
				version: 1,
				created: false,
				skill: detail().skill,
				skillHash: 'hash-1',
			});
			const { getByText } = renderView();
			await userEvent.click(getByText('research-search'));
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
			skillsStore.fetchSkills.mockClear();
			await lastModalData().onConfirm({ skill: detail().skill, availableToAssistant: true });
			expect(skillsStore.saveSkill).toHaveBeenCalledWith(
				's1',
				expect.objectContaining({ availableToAssistant: true }),
			);
			expect(skillsStore.fetchSkills).toHaveBeenCalled();
			expect(showMessageMock).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'info' }));
		});

		describe('move from the editor', () => {
			async function openEditor() {
				skillsStore.skills = [skill()];
				skillsStore.count = 1;
				skillsStore.fetchSkill.mockResolvedValue(detail({ scope: 'instance', usedByAgents: 0 }));
				const { getByText } = renderView();
				await userEvent.click(getByText('research-search'));
				await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
				return lastModalData();
			}

			it('saves only the scope, and later saves send no move', async () => {
				skillsStore.saveSkill.mockResolvedValue({
					id: 's1',
					versionId: 'v1',
					version: 1,
					created: false,
					skill: detail().skill,
					skillHash: 'hash-2',
				});
				const data = await openEditor();

				await expect(data.onMove!('project:personal-1')).resolves.toEqual({ moved: true });
				const [, payload] = skillsStore.saveSkill.mock.calls[0];
				expect(payload).toEqual(
					expect.objectContaining({ scope: 'project', projectId: 'personal-1' }),
				);
				expect(payload).not.toHaveProperty('name');
				expect(payload).not.toHaveProperty('instructions');

				// The editor now holds the new scope, so its next save does not move the skill again.
				await data.onConfirm({ skill: detail().skill, scope: 'project:personal-1' });
				const [, next] = skillsStore.saveSkill.mock.calls[1];
				expect(next).not.toHaveProperty('scope');
				expect(next).toEqual(expect.objectContaining({ baseSkillHash: 'hash-2' }));
			});

			it('gives the reason when the destination already has the name', async () => {
				skillsStore.saveSkill.mockRejectedValue(
					new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
				);
				const data = await openEditor();

				await expect(data.onMove!('project:personal-1')).resolves.toEqual({
					moved: false,
					reason:
						'Personal project already has a skill with this name. Rename one of the skills, then move this skill again.',
				});
				expect(showErrorMock).not.toHaveBeenCalled();
			});
		});

		it('opens a skill read-only when the user cannot change it', async () => {
			skillsStore.skills = [skill({ canEdit: false })];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail({ canEdit: false }));
			const { getByText } = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			expect(lastModalData().readOnly).toBe(true);
			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_OPENED_SKILL, {
				skill_id: 's1',
				scope: 'instance',
				read_only: true,
			});
		});

		it('passes the fetched project type to the modal for an unlisted personal project', async () => {
			const projectSkill = {
				scope: 'project' as const,
				projectId: 'other-personal',
				projectName: 'Ada Lovelace <ada@example.com>',
				projectType: 'personal' as const,
			};
			skillsStore.skills = [skill(projectSkill)];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail(projectSkill));
			const { getByText } = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(getByText('research-search'));

			await waitFor(() => expect(lastModalData().projectType).toBe('personal'));
			expect(lastModalData().initialScope).toBe('project:other-personal');
		});

		it('lets the user move a skill that agents use, and hands the modal who uses it', async () => {
			const usedBy = {
				drafts: [
					{
						agentId: 'a1',
						agentName: 'FirstClassDarwin',
						projectId: 'team-1',
						version: 1,
						pinned: false,
					},
				],
				pins: [],
				hiddenAgents: 0,
			};
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail({ usedByAgents: 1, usedBy }));
			const { getByText } = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			expect(lastModalData().initialScope).toBe('instance');
			// The modal warns about a scope that drops an agent, so the picker stays open.
			expect(lastModalData().scopeLockedReason).toBeUndefined();
			expect(lastModalData().usedBy).toEqual(usedBy);
		});

		it('locks the scope when the user may edit but not delete the skill', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail({ canEdit: true, canDelete: false }));
			const { getByText } = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			expect(lastModalData().readOnly).toBe(false);
			expect(lastModalData().scopeLockedReason).toBe(
				'You need permission to delete this skill to move it, because moving removes it from where it is now.',
			);
		});

		it('moves an unused skill to the scope the user picks', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail({ scope: 'instance', usedByAgents: 0 }));
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v1',
				version: 1,
				created: false,
				skill: detail().skill,
				skillHash: 'hash-1',
			});
			const { getByText } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			expect(lastModalData().scopeLockedReason).toBeUndefined();
			void lastModalData().onConfirm({
				id: 's1',
				skill: detail().skill,
				scope: 'project:personal-1',
			});
			await new Promise(process.nextTick);

			expect(skillsStore.saveSkill).toHaveBeenCalledWith(
				's1',
				expect.objectContaining({ scope: 'project', projectId: 'personal-1' }),
			);
			// A move is a change even when the content stays the same: no "Nothing to save", and the list reloads.
			expect(showMessageMock).not.toHaveBeenCalled();
			expect(skillsStore.fetchSkills).toHaveBeenCalledTimes(2);
		});

		it('says "Nothing to save" when the content matches the latest version', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail());
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v1',
				version: 1,
				created: false,
				skill: detail().skill,
				skillHash: 'hash-1',
			});
			const { getByText } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			void lastModalData().onConfirm({ id: 's1', skill: detail().skill });
			await new Promise(process.nextTick);

			expect(skillsStore.saveSkill).toHaveBeenCalledWith('s1', {
				...detail().skill,
				references: [],
				baseSkillHash: 'hash-1',
			});
			expect(showMessageMock).toHaveBeenCalledWith({ title: 'Nothing to save', type: 'info' });
		});

		it('sends the hash of the last save when the modal saves again', async () => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(detail());
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v2',
				version: 2,
				created: true,
				skill: detail().skill,
				skillHash: 'hash-2',
			});
			const { getByText } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);

			await lastModalData().onConfirm({ id: 's1', skill: detail().skill, restoredFrom: 1 });
			await lastModalData().onConfirm({ id: 's1', skill: detail().skill });

			expect(skillsStore.saveSkill).toHaveBeenLastCalledWith(
				's1',
				expect.objectContaining({ baseSkillHash: 'hash-2' }),
			);
		});
	});

	describe('MCP availability', () => {
		async function openSkill(item: SkillDetail) {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(item);
			const { getByText } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByText('research-search'));
			await new Promise(process.nextTick);
		}

		it.each([
			{ access: true, skills: false },
			{ access: false, skills: true },
		])(
			'hides the MCP toggle with access=$access and skills=$skills',
			async ({ access, skills }) => {
				setMcpSettings(access, skills);
				mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
				await openSkill(detail({ availableToMCP: true }));

				expect(lastModalData().availableToMCP).toBeUndefined();
			},
		);

		it('hides the toggle while the MCP skills extension is off', async () => {
			await openSkill(detail({ availableToMCP: true }));

			expect(lastModalData().availableToMCP).toBeUndefined();
		});

		it('passes the MCP availability of a skill that has it off, so the editor can turn it on', async () => {
			mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
			await openSkill(detail({ scope: 'project', projectId: 'p1', availableToMCP: false }));

			expect(lastModalData().availableToMCP).toBe(false);
		});

		it('marks the skills that MCP clients get in the table', async () => {
			mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
			skillsStore.skills = [
				skill({ id: 's1', name: 'Served', availableToMCP: true }),
				skill({ id: 's2', name: 'Hidden', availableToMCP: false }),
			];
			skillsStore.count = 2;
			const { getAllByTestId } = renderView();
			await new Promise(process.nextTick);

			const icons = getAllByTestId('skill-available-to-mcp-icon');
			expect(icons).toHaveLength(1);
			expect(icons[0].closest('tr')).toHaveTextContent('Served');
		});

		it('saves a change of the toggle without new content and reloads the list', async () => {
			mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v1',
				version: 1,
				created: false,
				skill: detail().skill,
				skillHash: 'hash-1',
			});
			await openSkill(detail({ availableToMCP: false }));

			expect(lastModalData().availableToMCP).toBe(false);
			void lastModalData().onConfirm({ id: 's1', skill: detail().skill, availableToMCP: true });
			await new Promise(process.nextTick);

			expect(skillsStore.saveSkill).toHaveBeenCalledWith(
				's1',
				expect.objectContaining({ availableToMCP: true, baseSkillHash: 'hash-1' }),
			);
			expect(showMessageMock).not.toHaveBeenCalled();
			expect(skillsStore.fetchSkills).toHaveBeenCalledTimes(2);
		});
	});

	it('keeps the modal open and shows a toast when a save fails for another reason', async () => {
		skillsStore.skills = [skill()];
		skillsStore.count = 1;
		skillsStore.fetchSkill.mockResolvedValue(detail());
		skillsStore.saveSkill.mockRejectedValue(
			new ResponseError('The skill was changed somewhere else.', { httpStatusCode: 409 }),
		);
		const { getByText } = renderView();
		await new Promise(process.nextTick);
		await userEvent.click(getByText('research-search'));
		await new Promise(process.nextTick);

		const result = await lastModalData().onConfirm({ id: 's1', skill: detail().skill });

		expect(result).toEqual({ saved: false });
		expect(showErrorMock).toHaveBeenCalledWith(
			expect.any(ResponseError),
			'Could not save the skill',
		);
	});

	it('deletes a skill after confirmation', async () => {
		skillsStore.skills = [skill()];
		skillsStore.count = 1;
		const { getByTestId } = renderView();
		await new Promise(process.nextTick);

		await userEvent.click(getByTestId('skill-actions').querySelector('button')!);
		await waitFor(() =>
			expect(document.querySelector('[data-test-id="action-delete"]')).toBeInTheDocument(),
		);
		await userEvent.click(document.querySelector('[data-test-id="action-delete"]')!);
		const dialog = await screen.findByTestId('skill-delete-dialog');
		expect(within(dialog).getByText('Delete "research-search"?')).toBeVisible();
		expect(skillsStore.deleteSkill).not.toHaveBeenCalled();

		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete skill' }));

		await waitFor(() => expect(skillsStore.deleteSkill).toHaveBeenCalledWith('s1'));
	});

	it('keeps the skill when the user cancels the delete', async () => {
		skillsStore.skills = [skill()];
		skillsStore.count = 1;
		const { getByTestId } = renderView();
		await new Promise(process.nextTick);

		await userEvent.click(getByTestId('skill-actions').querySelector('button')!);
		await userEvent.click(await screen.findByTestId('action-delete'));
		const dialog = await screen.findByTestId('skill-delete-dialog');
		await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

		await waitFor(() => expect(screen.queryByTestId('skill-delete-dialog')).toBeNull());
		expect(skillsStore.deleteSkill).not.toHaveBeenCalled();
	});

	it('opens the delete dialog for the latest skill when an earlier lookup ends later', async () => {
		let finishFirstLookup = () => {};
		usageNoticeMock
			.mockReturnValueOnce(
				new Promise<null>((resolve) => {
					finishFirstLookup = () => resolve(null);
				}),
			)
			.mockResolvedValueOnce(null);
		skillsStore.skills = [skill(), skill({ id: 's2', name: 'brand-voice' })];
		skillsStore.count = 2;
		const { getAllByTestId } = renderView();
		await new Promise(process.nextTick);

		await userEvent.click(getAllByTestId('skill-actions')[0].querySelector('button')!);
		await userEvent.click(await screen.findByTestId('action-delete'));
		await userEvent.click(getAllByTestId('skill-actions')[1].querySelector('button')!);
		await userEvent.click(await screen.findByTestId('action-delete'));
		const dialog = await screen.findByTestId('skill-delete-dialog');
		finishFirstLookup();
		await new Promise((resolve) => setTimeout(resolve, 0));

		expect(within(dialog).getByText('Delete "brand-voice"?')).toBeVisible();
		await userEvent.click(within(dialog).getByRole('button', { name: 'Delete skill' }));
		await waitFor(() => expect(skillsStore.deleteSkill).toHaveBeenCalledWith('s2'));
		expect(skillsStore.deleteSkill).not.toHaveBeenCalledWith('s1');
	});

	it('lists the custom MCP servers that serve the skill in the delete confirmation', async () => {
		usageNoticeMock.mockResolvedValue(h('ul', { 'data-test-id': 'usage-notice' }, 'Sales tools'));
		skillsStore.skills = [skill()];
		skillsStore.count = 1;
		const { getByTestId } = renderView();
		await new Promise(process.nextTick);

		await userEvent.click(getByTestId('skill-actions').querySelector('button')!);
		await userEvent.click(await screen.findByTestId('action-delete'));
		const dialog = await screen.findByTestId('skill-delete-dialog');

		expect(usageNoticeMock).toHaveBeenCalledWith('skill', 's1');
		expect(
			within(dialog).getByText(
				"This permanently deletes the skill and all its versions. This can't be undone.",
			),
		).toBeVisible();
		expect(within(dialog).getByTestId('usage-notice')).toHaveTextContent('Sales tools');
	});

	describe('move from the row menu', () => {
		async function openMove() {
			const view = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(view.getByTestId('skill-actions').querySelector('button')!);
			await waitFor(() =>
				expect(document.querySelector('[data-test-id="action-move"]')).toBeInTheDocument(),
			);
			await userEvent.click(document.querySelector('[data-test-id="action-move"]')!);
			await waitFor(() => expect(view.getByTestId('skill-move-dialog')).toBeInTheDocument());
			return view;
		}

		/** The move picker is the project picker of the workflow move modal. */
		async function pickPersonalProject(view: Awaited<ReturnType<typeof openMove>>) {
			const picker = view.getByTestId('project-sharing-select');
			const items = await getDropdownItems(picker);
			const item = [...items].find(
				(el) => el.querySelector('p')?.textContent?.trim() === 'Personal project',
			);
			expect(item).toBeDefined();
			await clickDropdownItem(item as Element);
		}

		beforeEach(() => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
		});

		it('moves the skill in its move dialog without the editor and keeps its content', async () => {
			skillsStore.fetchSkill.mockResolvedValue(detail({ scope: 'instance', usedByAgents: 0 }));
			skillsStore.saveSkill.mockResolvedValue({
				id: 's1',
				versionId: 'v1',
				version: 1,
				created: false,
				skill: detail().skill,
				skillHash: 'hash-1',
			});
			const view = await openMove();

			expect(uiStore.openModalWithData).not.toHaveBeenCalled();
			await pickPersonalProject(view);
			await userEvent.click(view.getByTestId('skill-move-submit'));

			await waitFor(() => expect(view.queryByTestId('skill-move-dialog')).not.toBeInTheDocument());
			const [, payload] = skillsStore.saveSkill.mock.calls[0];
			expect(payload).toEqual(
				expect.objectContaining({ scope: 'project', projectId: 'personal-1' }),
			);
			expect(payload).not.toHaveProperty('instructions');
			expect(showMessageMock).toHaveBeenCalledWith(
				expect.objectContaining({ title: 'Skill moved', type: 'success' }),
			);
		});

		it('keeps the dialog open when the move fails', async () => {
			skillsStore.fetchSkill.mockResolvedValue(detail({ scope: 'instance', usedByAgents: 0 }));
			skillsStore.saveSkill.mockRejectedValue(new Error('conflict'));
			const view = await openMove();

			await pickPersonalProject(view);
			await userEvent.click(view.getByTestId('skill-move-submit'));

			await waitFor(() => expect(showErrorMock).toHaveBeenCalled());
			expect(view.getByTestId('skill-move-dialog')).toBeInTheDocument();
		});

		it('says why and blocks the destination when it already has a skill with the name', async () => {
			skillsStore.fetchSkill.mockResolvedValue(detail({ scope: 'instance', usedByAgents: 0 }));
			skillsStore.saveSkill.mockRejectedValue(
				new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
			);
			const view = await openMove();

			await pickPersonalProject(view);
			await userEvent.click(view.getByTestId('skill-move-submit'));

			// The dialog has no name field, so the reason shows in the dialog itself.
			expect(await view.findByTestId('skill-move-blocked')).toHaveTextContent(
				'Personal project already has a skill with this name.',
			);
			expect(view.getByTestId('skill-move-submit')).toBeDisabled();
			expect(showErrorMock).not.toHaveBeenCalled();
		});
	});

	describe('download', () => {
		async function clickDownload() {
			const { getByTestId } = renderView();
			await new Promise(process.nextTick);
			await userEvent.click(getByTestId('skill-actions').querySelector('button')!);
			await waitFor(() =>
				expect(document.querySelector('[data-test-id="action-download"]')).toBeInTheDocument(),
			);
			await userEvent.click(document.querySelector('[data-test-id="action-download"]')!);
			await waitFor(() => expect(skillsStore.fetchSkill).toHaveBeenCalledWith('s1'));
			await new Promise(process.nextTick);
		}

		beforeEach(() => {
			skillsStore.skills = [skill()];
			skillsStore.count = 1;
		});

		it('saves a skill without references as SKILL.md and reports it', async () => {
			skillsStore.fetchSkill.mockResolvedValue(detail());

			await clickDownload();

			expect(saveAsMock).toHaveBeenCalledWith(expect.any(Blob), 'SKILL.md');
			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_DOWNLOADED_SKILL, {
				skill_id: 's1',
				scope: 'instance',
				format: 'markdown',
			});
		});

		it('saves a skill with references as a zip', async () => {
			skillsStore.fetchSkill.mockResolvedValue(
				detail({
					scope: 'project',
					projectId: 'p1',
					skill: {
						name: 'research-search',
						description: 'Find research and cite the evidence.',
						instructions: 'Cite every source.',
						references: [{ path: 'references/style.md', content: '# Style' }],
					},
				}),
			);

			await clickDownload();

			await waitFor(() =>
				expect(saveAsMock).toHaveBeenCalledWith(expect.any(Blob), 'research-search.zip'),
			);
			expect(trackMock).toHaveBeenCalledWith(TELEMETRY_EVENT.CONTEXT.USER_DOWNLOADED_SKILL, {
				skill_id: 's1',
				scope: 'project',
				project_id: 'p1',
				format: 'zip',
			});
		});

		it('shows a toast and reports nothing when the skill does not load', async () => {
			skillsStore.fetchSkill.mockRejectedValue(new Error('offline'));

			await clickDownload();

			expect(saveAsMock).not.toHaveBeenCalled();
			expect(showErrorMock).toHaveBeenCalledWith(expect.any(Error), 'Could not download the skill');
			expect(trackMock).not.toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_DOWNLOADED_SKILL,
				expect.anything(),
			);
		});
	});

	describe('deep links', () => {
		it('opens the skill named by ?skillId', async () => {
			routeQuery.skillId = 's9';
			skillsStore.fetchSkill.mockResolvedValue(detail({ id: 's9' }));

			renderView();
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());

			expect(skillsStore.fetchSkill).toHaveBeenCalledWith('s9');
			expect(lastModalData().skillId).toBe('s9');
		});

		it('starts a new skill for ?create=true', async () => {
			routeQuery.create = 'true';

			renderView();
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());

			expect(lastModalData().skillId).toBeUndefined();
			expect(lastModalData().scopeOptions).not.toHaveLength(0);
		});
	});

	describe('Skill Sync', () => {
		beforeEach(() => {
			const read = vi.spyOn(skillsApi, 'getCatalogSkillFile').mockResolvedValue('# Instructions');
			return () => read.mockRestore();
		});

		/** Stands in for the connect dialog, which has its own tests. */
		const connected = {
			response: {
				sourceId: 'src-1',
				imported: [
					{ key: 'a', skillId: 'k1', name: 'brand-voice' },
					{ key: 'b', skillId: 'k2', name: 'seo-check' },
				],
				failed: [{ key: 'c', name: 'web-scraper', reason: 'parse_error' }],
			},
			sourceLabel: 'acme/skills',
			scopeLabel: 'Global',
		};
		const ConnectDialogStub = {
			name: 'SkillSourceConnectDialog',
			props: ['open', 'scopeOptions', 'telemetryContext'],
			emits: ['update:open', 'connected', 'openSource'],
			setup: () => ({ connected }),
			template: `
				<div v-if="open" data-test-id="connect-dialog-stub">{{ JSON.stringify(telemetryContext) }}</div>
				<button data-test-id="connect-dialog-open-source" @click="$emit('openSource', 'src-1')" />
				<button data-test-id="connect-dialog-done" @click="$emit('connected', connected)" />
			`,
		};

		function enableSkillSync({ switchOn = true, managedByEnv = false } = {}) {
			mockedStore(useSettingsStore).moduleSettings = {
				skills: { skillSyncEnabled: switchOn, skillSyncManagedByEnv: managedByEnv },
			};
		}

		async function openSkillSyncSettings(view: ReturnType<typeof renderView>) {
			await userEvent.click(view.getByTestId('skill-sync-settings-button'));
			return await view.findByTestId('skill-sync-settings');
		}

		function allowSkillSyncManage(allowed = true) {
			mockedStore(useRBACStore).hasScope.mockImplementation(
				(scope) => allowed && scope === 'skill:manage',
			);
		}

		function renderWithDialogStub() {
			return renderView({ global: { stubs: { SkillSourceConnectDialog: ConnectDialogStub } } });
		}

		it('opens the detail page before the GitHub import dialog', async () => {
			assignVariant(undefined, 'variant');
			enableSkillSync();
			mockedStore(useProjectsStore).myProjects = [];
			routeQuery.skillsFrom = 'assistant_menu';
			routeQuery.create = 'true';
			const view = renderWithDialogStub();
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
			expect(skillsStore.fetchSources).not.toHaveBeenCalledWith({ includeCatalogSkills: true });
			trackMock.mockClear();
			const sources = Promise.withResolvers<SkillSourceListItem[]>();
			skillsStore.fetchSources.mockReturnValueOnce(sources.promise);
			await userEvent.click(view.getByRole('tab', { name: 'Discover' }));
			await view.findByTestId('skill-catalog');
			expect(routeQuery.create).toBeUndefined();
			expect(skillsStore.fetchSources).toHaveBeenCalledWith({ includeCatalogSkills: true });
			await userEvent.click(view.getAllByTestId('skill-catalog-details')[0]);
			expect(await view.findByTestId('skill-catalog-detail')).toBeVisible();
			expect(routeQuery).toEqual({
				view: 'discover',
				catalogSkill: expect.any(String),
			});
			expect(skillsApi.getCatalogSkillFile).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ path: 'SKILL.md' }),
				'personal-1',
			);
			expect(view.queryByTestId('connect-dialog-stub')).not.toBeInTheDocument();
			expect(
				trackMock.mock.calls.filter(
					([event]) => event === TELEMETRY_EVENT.CONTEXT.USER_STARTED_ADDING_SKILL,
				),
			).toHaveLength(0);
			expect(view.queryByRole('button', { name: 'Add skill' })).not.toBeInTheDocument();
			sources.resolve([]);
			await userEvent.click(await view.findByRole('button', { name: 'Add skill' }));
			const started = trackMock.mock.calls.filter(
				([event]) => event === TELEMETRY_EVENT.CONTEXT.USER_STARTED_ADDING_SKILL,
			);
			expect(started).toHaveLength(1);
			expect(started[0][1]).toMatchObject({
				navigation_source: 'assistant_menu',
				add_entry_point: 'discover_detail',
				catalog_skill_id: expect.any(String),
			});
			expect(view.getByTestId('connect-dialog-stub')).toHaveTextContent(started[0][1].flow_id);
			expect(trackMock).toHaveBeenCalledWith(
				TELEMETRY_EVENT.CONTEXT.USER_VIEWED_CATALOG_SKILL,
				expect.objectContaining({ flow_id: started[0][1].flow_id }),
			);
		});

		it.each([
			{ read: true, create: false },
			{ read: false, create: true },
			{ read: true, create: true },
		])(
			'requires read and create in the same destination for deep links (%o)',
			async ({ read, create }) => {
				assignVariant(undefined, 'variant');
				enableSkillSync();
				mockedStore(useProjectsStore).personalProject = null;
				mockedStore(useProjectsStore).myProjects = [
					{ id: 'read-project', type: 'team', scopes: read ? ['projectSkill:read'] : [] },
					{ id: 'create-project', type: 'team', scopes: create ? ['projectSkill:create'] : [] },
				] as ProjectListItem[];
				routeQuery.catalogSkill = SKILL_CATALOG[0].id;
				const view = renderView();
				await view.findByRole('heading', { name: 'Skills' });
				expect(view.queryByRole('tab', { name: 'Discover' })).not.toBeInTheDocument();
				expect(view.queryByTestId('skill-catalog')).not.toBeInTheDocument();
				expect(skillsApi.getCatalogSkillFile).not.toHaveBeenCalled();
			},
		);

		it('opens Discover from the agent picker link on an instance with skills', async () => {
			assignVariant(undefined, 'variant');
			enableSkillSync();
			skillsStore.count = 1;
			routeQuery.view = 'discover';
			routeQuery.skillsFrom = 'agent_picker_discover';
			const view = renderWithDialogStub();
			expect(await view.findByRole('tab', { name: 'Discover' })).toHaveAttribute(
				'aria-selected',
				'true',
			);
			expect(routeQuery).toEqual({ view: 'discover' });
			await waitFor(() =>
				expect(trackMock).toHaveBeenCalledWith(
					TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILLS,
					expect.objectContaining({
						view: 'discover',
						navigation_source: 'agent_picker_discover',
						'$feature/178_skills_discover': 'variant',
					}),
				),
			);
			expect(skillsStore.fetchAgents).not.toHaveBeenCalled();
			expect(skillsStore.fetchCreators).not.toHaveBeenCalled();
			routeQuery.view = 'installed';
			await waitFor(() =>
				expect(view.getByRole('tab', { name: 'Your skills' })).toHaveAttribute(
					'aria-selected',
					'true',
				),
			);
			routeQuery.view = 'discover';
			await waitFor(() =>
				expect(view.getByRole('tab', { name: 'Discover' })).toHaveAttribute(
					'aria-selected',
					'true',
				),
			);
			expect(skillsStore.fetchAgents).toHaveBeenCalledTimes(1);
			expect(skillsStore.fetchCreators).toHaveBeenCalledTimes(1);
		});

		it.each(['control', 'variant', undefined])(
			'ignores catalog deep links without the Discover treatment (%s)',
			async (variant) => {
				enableSkillSync();
				assignVariant(variant);
				routeQuery.catalogSkill = SKILL_CATALOG[0].id;
				routeQuery.view = 'discover';
				const view = renderWithDialogStub();
				const hasRecommendations = variant === 'variant';
				await view.findByTestId(
					hasRecommendations ? 'skills-recommended-empty-state' : 'skills-empty-state',
				);
				expect(view.queryByTestId('skill-catalog')).not.toBeInTheDocument();
				expect(view.queryByRole('tab', { name: 'Discover' })).not.toBeInTheDocument();
				expect(skillsApi.getCatalogSkillFile).not.toHaveBeenCalled();
				expect(trackMock).toHaveBeenCalledWith(
					TELEMETRY_EVENT.CONTEXT.USER_VIEWED_SKILLS,
					hasRecommendations
						? expect.objectContaining({ count: 0, view: 'installed', variant })
						: { count: 0 },
				);
				await userEvent.click(
					view.getByTestId(
						hasRecommendations ? 'skills-empty-create-button' : 'skills-create-menu-button',
					),
				);
				await userEvent.click(await view.findByTestId('skills-create-github'));
				expect(await view.findByTestId('connect-dialog-stub')).toBeInTheDocument();
			},
		);

		it('hides Discover when Skill Sync is disabled', async () => {
			assignVariant('variant', 'variant');
			const view = renderWithDialogStub();
			await view.findByTestId('skills-recommended-empty-state');
			expect(view.queryByRole('tab', { name: 'Discover' })).not.toBeInTheDocument();
		});

		it('allows Skill Sync settings on a protected instance', async () => {
			enableSkillSync();
			allowSkillSyncManage();
			mockedStore(useSourceControlStore).preferences.branchReadOnly = true;
			const view = renderWithDialogStub();
			await new Promise(process.nextTick);

			const settings = await openSkillSyncSettings(view);
			expect(within(settings).getByTestId('skill-sync-enable-toggle')).toBeEnabled();
		});

		it('shows only the settings button above the recommended-skills empty state', async () => {
			enableSkillSync({ switchOn: false });
			allowSkillSyncManage();
			assignVariant('variant');
			const view = renderWithDialogStub();

			await view.findByTestId('skills-recommended-empty-state');
			expect(view.queryByTestId('skills-search')).not.toBeInTheDocument();
			expect(view.queryByTestId('skills-create-menu-button')).not.toBeInTheDocument();
			const settings = await openSkillSyncSettings(view);
			expect(within(settings).getByTestId('skill-sync-enable-toggle')).toBeEnabled();
		});

		it('offers "Connect to GitHub" first in the "Create skills" menu when the flag is on', async () => {
			enableSkillSync();
			const view = renderWithDialogStub();

			await userEvent.click(view.getByTestId('skills-create-menu-button'));

			await view.findByTestId('skills-create-manual');
			expect(createMenuLabels()).toEqual([
				'Connect to GitHub',
				'Upload folder',
				'Upload SKILL.md',
				'Upload ZIP',
				'Create manually',
			]);
			await userEvent.click(await view.findByTestId('skills-create-github'));
			expect(await view.findByTestId('connect-dialog-stub')).toBeInTheDocument();
		});

		describe('switch', () => {
			it('shows the switch to an admin', async () => {
				enableSkillSync();
				allowSkillSyncManage();
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				expect(view.getByTestId('skill-sync-settings-button')).toHaveAttribute(
					'aria-label',
					'Skill settings',
				);
				expect(view.queryByTestId('skill-sync-settings')).not.toBeInTheDocument();

				const settings = await openSkillSyncSettings(view);

				expect(settings).toHaveTextContent('Skill Sync');
				expect(view.getByTestId('skill-sync-enable-toggle')).not.toBeDisabled();
			});

			it('hides the switch from a user without the manage scope', async () => {
				enableSkillSync();
				allowSkillSyncManage(false);
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				expect(view.queryByTestId('skill-sync-settings-button')).not.toBeInTheDocument();
			});

			it('hides "Connect to GitHub" and the sources while the switch is off', async () => {
				enableSkillSync({ switchOn: false });
				allowSkillSyncManage();
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				await userEvent.click(view.getByTestId('skills-create-menu-button'));

				await view.findByTestId('skills-create-manual');
				expect(view.queryByTestId('skills-create-github')).not.toBeInTheDocument();
				expect(skillsStore.fetchSources).not.toHaveBeenCalled();
				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.not.objectContaining({ groupBy: 'source' }),
				);
			});

			it('saves the switch', async () => {
				enableSkillSync();
				allowSkillSyncManage();
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				await openSkillSyncSettings(view);
				await userEvent.click(view.getByTestId('skill-sync-enable-toggle'));

				expect(skillsStore.setSkillSyncEnabled).toHaveBeenCalledWith(false);
			});

			it('shows an error when the save fails', async () => {
				enableSkillSync();
				allowSkillSyncManage();
				const error = new Error('nope');
				skillsStore.setSkillSyncEnabled.mockRejectedValue(error);
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				await openSkillSyncSettings(view);
				await userEvent.click(view.getByTestId('skill-sync-enable-toggle'));

				await waitFor(() =>
					expect(showErrorMock).toHaveBeenCalledWith(
						error,
						'Could not save the Skill Sync setting',
					),
				);
				expect(view.getByTestId('skill-sync-enable-toggle')).not.toBeDisabled();
			});

			it('falls back to the plain list when another admin turned Skill Sync off', async () => {
				enableSkillSync();
				const settingsStore = mockedStore(useSettingsStore);
				settingsStore.getModuleSettings.mockImplementation(async () => {
					settingsStore.moduleSettings = {
						skills: { skillSyncEnabled: false, skillSyncManagedByEnv: false },
					};
				});
				skillsStore.fetchSkills.mockImplementation(async (query) => {
					if (query?.groupBy === 'source') throw new Error('Not found');
					return { data: [], count: 0, page: 1, pageCount: 1 };
				});
				skillsStore.fetchSources.mockRejectedValue(new Error('Not found'));
				renderWithDialogStub();

				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
						expect.not.objectContaining({ groupBy: 'source' }),
					),
				);
				expect(showErrorMock).not.toHaveBeenCalled();
			});

			it('locks the switch while env manages it', async () => {
				enableSkillSync({ managedByEnv: true });
				allowSkillSyncManage();
				const view = renderWithDialogStub();
				await new Promise(process.nextTick);

				await openSkillSyncSettings(view);

				expect(view.getByTestId('skill-sync-enable-toggle')).toBeDisabled();
				expect(view.getByText('Managed via environment variables')).toBeInTheDocument();
			});
		});

		it('reloads the list and names the imported and failed skills', async () => {
			enableSkillSync();
			const view = renderWithDialogStub();
			await new Promise(process.nextTick);
			skillsStore.fetchSkills.mockClear();

			await userEvent.click(view.getByTestId('connect-dialog-done'));

			await waitFor(() => expect(skillsStore.fetchSkills).toHaveBeenCalled());
			expect(showMessageMock).toHaveBeenCalledWith({
				title: 'Added 2 skills to Global from acme/skills',
				message: 'Could not add web-scraper (n8n cannot read its SKILL.md).',
				type: 'warning',
			});
		});

		it('opens a synced skill read-only with where it comes from', async () => {
			const syncedFrom = {
				sourceId: 'src-1',
				type: 'github' as const,
				label: 'acme/skills',
				ref: 'main',
				webUrl: 'https://github.com/acme/skills/tree/main/research-search',
				canStopSyncing: false,
			};
			skillsStore.skills = [skill({ source: 'github', canEdit: false })];
			skillsStore.count = 1;
			skillsStore.fetchSkill.mockResolvedValue(
				detail({ source: 'github', canEdit: false, syncedFrom }),
			);
			const { getByText } = renderView();
			await new Promise(process.nextTick);

			await userEvent.click(getByText('research-search'));
			await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());

			expect(lastModalData().readOnly).toBe(true);
			expect(lastModalData().syncedFrom).toEqual(syncedFrom);
		});

		describe('sources in the table', () => {
			const source = {
				id: 'src-1',
				type: 'github' as const,
				label: 'acme/skills',
				ref: 'main',
				path: '',
				webUrl: 'https://github.com/acme/skills/tree/main',
				projectId: null,
				projectName: null,
				projectType: null,
				projectIcon: null,
				skillCount: 1,
				updatesAvailable: 0,
				newSkillsAvailable: 0,
				updatesBlocked: 0,
				health: 'connected' as const,
				lastCheckedAt: null,
				missingSkills: [],
				canReplaceCredential: true,
				canReview: true,
				canImport: true,
				canMove: true,
				canDelete: true,
			};

			async function renderWithSource() {
				enableSkillSync();
				skillsStore.fetchSources.mockImplementation(async () => {
					skillsStore.sources = [source];
					return [source];
				});
				skillsStore.skills = [skill({ source: 'github', canEdit: false, sourceId: 'src-1' })];
				skillsStore.count = 1;
				const view = renderView();
				await waitFor(() => expect(view.getByTestId('skill-group-title')).toBeInTheDocument());
				return view;
			}

			it('retries saved scopes and offers only destinations where the skill can still be added', async () => {
				enableSkillSync();
				assignVariant(undefined, 'variant');
				setPermissions({
					instance: true,
					projects: [
						{
							id: 'team',
							name: 'Support',
							type: 'team',
							scopes: ['projectSkill:read', 'projectSkill:create'],
						},
					],
				});
				mockedStore(useSettingsStore).getModuleSettings.mockResolvedValue(undefined);
				const entry = SKILL_CATALOG[0];
				routeQuery.catalogSkill = entry.id;
				const installed = {
					...source,
					projectId: 'personal-1',
					projectType: 'personal' as const,
					catalogSkills: [{ id: 'saved', catalogSkillId: entry.id }],
				};
				skillsStore.fetchSources
					.mockRejectedValueOnce(new Error('offline'))
					.mockImplementation(async () => {
						skillsStore.sources = [installed];
						return [installed];
					});
				const view = renderView();
				await view.findByText('Couldn’t check where skills have been added');
				expect(view.queryByTestId('skill-catalog-add')).not.toBeInTheDocument();
				await userEvent.click(view.getByRole('button', { name: 'Retry' }));
				expect(await view.findByText('Added to Personal project')).toBeVisible();
				expect(view.queryByRole('button', { name: 'Add skill' })).not.toBeInTheDocument();
				await userEvent.click(view.getByRole('button', { name: 'View Skill' }));
				expect(await view.findByRole('menuitem', { name: 'Personal project' })).toBeVisible();
				await userEvent.click(view.getByRole('menuitem', { name: 'Add to…' }));
				await userEvent.click(await view.findByTestId('skill-source-scope-select'));
				expect(view.getAllByRole('option')).toHaveLength(2);
				expect(view.getByRole('option', { name: 'Global' })).toBeVisible();
				expect(view.getByRole('option', { name: 'Support' })).toBeVisible();
			});

			it.each([null, 'personal-1'])(
				'omits Add when the installation in %s covers all eligible destinations',
				async (projectId) => {
					enableSkillSync();
					assignVariant(undefined, 'variant');
					routeQuery.catalogSkill = SKILL_CATALOG[0].id;
					const installed = {
						...source,
						projectId,
						catalogSkills: [{ id: 'saved', catalogSkillId: SKILL_CATALOG[0].id }],
					};
					skillsStore.sources = [installed];
					skillsStore.fetchSources.mockResolvedValue([installed]);
					const view = renderView();
					expect(await view.findByRole('button', { name: 'View Skill' })).toBeVisible();
					expect(view.queryByTestId('skill-catalog-add')).not.toBeInTheDocument();
				},
			);

			it('opens the connected repository review for a skill from Discover', async () => {
				enableSkillSync();
				assignVariant(undefined, 'variant');
				const entry = SKILL_CATALOG[0];
				routeQuery.catalogSkill = entry.id;
				const existing = { ...source, label: entry.repository };
				skillsStore.sources = [existing];
				skillsStore.fetchSources.mockResolvedValue([existing]);
				const pending: SkillNewUpdate = {
					key: entry.location,
					location: entry.location,
					name: entry.name,
					description: null,
					nameTaken: false,
					skipped: false,
					skippedFiles: [],
					previewFiles: [],
					previewTruncated: false,
					webUrl: entry.url,
					check: { verdict: 'pass', findings: [] },
					error: null,
					revision: entry.reviewedRevision,
					contentHash: 'hash',
				};
				skillsStore.discoverSource.mockResolvedValue({
					source: existing,
					duplicate: { kind: 'blocked', where: 'global', sourceId: existing.id },
					skills: [pending],
					truncated: false,
				});
				skillsStore.fetchSourceUpdates.mockResolvedValue({
					updates: [],
					newSkills: [pending],
					commit: null,
				});
				const view = renderView();
				await userEvent.click(await view.findByRole('button', { name: 'Add skill' }));
				await userEvent.click(await view.findByRole('button', { name: 'Review skill' }));
				expect(await view.findByText(/already connected in Global.*add this skill/)).toBeVisible();
				await userEvent.click(view.getByRole('button', { name: 'Review skills' }));

				expect(skillsStore.fetchSourceUpdates).toHaveBeenCalledWith(existing.id);
				const checkbox = await view.findByRole('checkbox', { name: entry.name });
				expect(checkbox).not.toBeChecked();
				await userEvent.click(checkbox);
				expect(view.getByRole('button', { name: 'Import 1 skill to Global' })).toBeEnabled();
				expect(view.queryByRole('button', { name: 'Review skills' })).not.toBeInTheDocument();
				expect(skillsStore.connectSource).not.toHaveBeenCalled();
			});

			async function clickCheck(view: Awaited<ReturnType<typeof renderWithSource>>) {
				skillsStore.fetchSkills.mockClear();
				skillsStore.fetchSources.mockClear();
				await userEvent.click(view.getByTestId('skill-group-actions').querySelector('button')!);
				await waitFor(() =>
					expect(document.querySelector('[data-test-id="action-checkNow"]')).toBeInTheDocument(),
				);
				await userEvent.click(document.querySelector('[data-test-id="action-checkNow"]')!);
			}

			it.each([
				['skill-group-review-new', 'review-new', 'review-updates'],
				['skill-group-review-updates', 'review-updates', 'review-new'],
			])('opens only its own dialog from %s', async (badge, opened, closed) => {
				enableSkillSync();
				const pending = { ...source, newSkillsAvailable: 2, updatesAvailable: 3 };
				skillsStore.fetchSources.mockImplementation(async () => {
					skillsStore.sources = [pending];
					return [pending];
				});
				skillsStore.skills = [skill({ source: 'github', canEdit: false, sourceId: 'src-1' })];
				skillsStore.count = 1;
				const view = renderView({
					global: {
						stubs: {
							SkillSourceUpdatesDialog: {
								name: 'SkillSourceUpdatesDialog',
								props: ['source', 'mode'],
								template:
									'<div :data-test-id="`review-${mode ?? \'updates\'}`">{{ source.id }}</div>',
							},
						},
					},
				});
				await waitFor(() => expect(view.getByTestId('skill-group-title')).toBeInTheDocument());

				await userEvent.click(view.getByTestId(badge));

				expect(view.getByTestId(opened)).toHaveTextContent('src-1');
				expect(view.queryByTestId(closed)).toBeNull();
			});

			it('asks for the list grouped by source and heads the skills with their source', async () => {
				const view = await renderWithSource();

				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.objectContaining({ groupBy: 'source' }),
				);
				expect(view.getByTestId('skill-group-title')).toHaveTextContent('acme/skills · main');
			});

			it('selects multiple sources, combines filters, resets the page and clears the selection', async () => {
				const view = await renderWithSource();
				skillsStore.sources = [
					source,
					{
						...source,
						id: 'src-2',
						projectId: 'team-1',
						projectName: 'Marketing',
						projectType: 'team',
					},
				];
				skillsStore.count = 21;
				skillsStore.pageCount = 3;
				await userEvent.click(await view.findByTestId('pagination-next'));
				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
						expect.objectContaining({ page: 1 }),
					),
				);
				await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
				const select = await view.findByTestId('skills-filter-source');
				await userEvent.click(within(select).getByRole('button', { name: 'Show popup' }));
				const items = screen.getAllByRole('option');
				expect(items.map((item) => item.textContent?.trim())).toEqual([
					'acme/skills · main · Global',
					'acme/skills · main · Marketing',
				]);
				await userEvent.click(items[0]);
				await userEvent.click(items[1]);
				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
						expect.objectContaining({ sourceIds: 'src-1,src-2', page: 0, skip: 0 }),
					),
				);
				expect(view.getByTestId('resources-list-filters-count')).toHaveTextContent('1');
				await userEvent.keyboard('{Escape}');
				await pickFilter(view, 'skills-filter-scope', 'Projects');
				await pickFilter(view, 'skills-filter-agent', 'Support bot');
				await pickFilter(view, 'skills-filter-created-by', 'Ada Lovelace');
				await userEvent.type(view.getByTestId('skills-search'), 'acme');
				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith(
						expect.objectContaining({
							sourceIds: 'src-1,src-2',
							search: 'acme',
							scope: 'project',
							agentId: 'agent-1',
							createdById: 'user-2',
						}),
					),
				);
				expect(view.getByTestId('skills-search')).toHaveAttribute(
					'placeholder',
					'Search skills or sources…',
				);
				if (!view.queryByTestId('resources-list-filters-dropdown')) {
					await userEvent.click(view.getByTestId('resources-list-filters-trigger'));
				}
				await userEvent.click(await view.findByText('Reset all'));
				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenLastCalledWith({
						groupBy: 'source',
						page: 0,
						skip: 0,
						take: 10,
						sortBy: 'updatedAt:desc',
						search: 'acme',
					}),
				);
				expect(view.queryByTestId('resources-list-filters-count')).not.toBeInTheDocument();
			});

			it('shows a selected empty source instead of the no-results state', async () => {
				const view = await renderWithSource();
				skillsStore.skills = [];
				skillsStore.collapsedSources = [{ sourceId: source.id, index: 0, skillCount: 0 }];

				await pickFilter(view, 'skills-filter-source', 'acme/skills · main · Global');

				expect(await view.findByTestId('skill-group-empty')).toHaveTextContent('No synced skills');
				expect(view.queryByTestId('skills-no-results')).not.toBeInTheDocument();
			});

			it('shows no results when a source selection matches nothing', async () => {
				const view = await renderWithSource();
				skillsStore.skills = [];
				skillsStore.count = 0;

				await pickFilter(view, 'skills-filter-source', 'acme/skills · main · Global');

				expect(await view.findByTestId('skills-no-results')).toBeInTheDocument();
				expect(view.queryByTestId('skills-empty-state')).not.toBeInTheDocument();
			});

			it('confirms source deletion and reloads the sources, skills, and creators', async () => {
				const view = await renderWithSource();
				await userEvent.click(view.getByTestId('skill-group-actions').querySelector('button')!);
				const action = await screen.findByTestId('action-deleteSource');
				await userEvent.click(action);
				const dialog = await screen.findByRole('dialog');
				expect(dialog).toHaveTextContent("This can't be undone.");
				expect(skillsStore.deleteSource).not.toHaveBeenCalled();
				skillsStore.fetchSkills.mockClear();
				skillsStore.fetchSources.mockClear();
				skillsStore.fetchCreators.mockClear();
				await userEvent.click(within(dialog).getByRole('button', { name: 'Delete skills' }));
				await waitFor(() => expect(skillsStore.deleteSource).toHaveBeenCalledWith('src-1'));
				await waitFor(() => expect(skillsStore.fetchSkills).toHaveBeenCalled());
				expect(skillsStore.fetchSources).toHaveBeenCalled();
				expect(skillsStore.fetchCreators).toHaveBeenCalled();
				await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
			});

			it.each([false, true])(
				'offers optional source removal for the last skill with checked=%s',
				async (checked) => {
					const view = await renderWithSource();

					await userEvent.click(view.getByTestId('skill-actions').querySelector('button')!);
					await userEvent.click(await screen.findByTestId('action-delete'));
					const dialog = await screen.findByTestId('skill-delete-dialog');
					const checkbox = within(dialog).getByRole('checkbox', {
						name: 'Also remove acme/skills. This is its last synced skill.',
					});
					expect(checkbox).not.toBeChecked();
					if (checked) await userEvent.click(checkbox);
					await userEvent.click(within(dialog).getByRole('button', { name: 'Delete skill' }));
					await waitFor(() => {
						if (checked)
							expect(skillsStore.deleteSource).toHaveBeenCalledWith('src-1', { onlySkillId: 's1' });
						else expect(skillsStore.deleteSkill).toHaveBeenCalledWith('s1');
					});
					if (checked) expect(skillsStore.deleteSkill).not.toHaveBeenCalled();
					else expect(skillsStore.deleteSource).not.toHaveBeenCalled();
				},
			);

			it('counts the blocking agents when agent use blocks the last-skill source removal', async () => {
				const view = await renderWithSource();
				skillsStore.deleteSource.mockRejectedValue(
					new ResponseError('Remove the skills from these agents first.', {
						httpStatusCode: 409,
						meta: {
							reason: 'skills_in_use',
							agents: [
								{ agentId: 'a1', agentName: 'Research', projectId: 'p1', projectName: 'Marketing' },
							],
							hiddenAgents: 1,
						},
					}),
				);

				await userEvent.click(view.getByTestId('skill-actions').querySelector('button')!);
				await userEvent.click(await screen.findByTestId('action-delete'));
				await confirmSkillDelete({ removeSource: true });

				await waitFor(() =>
					expect(showMessageMock).toHaveBeenCalledWith({
						title: 'Could not delete the skill',
						message: 'Used by 2 agents. Remove the skill from each agent first.',
						type: 'error',
						duration: 0,
					}),
				);
				expect(showErrorMock).not.toHaveBeenCalled();
			});

			it('omits source removal for a skill that is not from the single-skill source', async () => {
				const view = await renderWithSource();
				skillsStore.skills = [skill()];
				await userEvent.click(view.getByTestId('skill-actions').querySelector('button')!);
				await userEvent.click(await screen.findByTestId('action-delete'));
				const dialog = await confirmSkillDelete();
				expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
				await waitFor(() => expect(skillsStore.deleteSkill).toHaveBeenCalledWith('s1'));
				expect(skillsStore.deleteSource).not.toHaveBeenCalled();
			});

			it.each([{ skillCount: 2 }, { canDelete: false }])(
				'omits source removal when the source is not eligible: %j',
				async (overrides) => {
					const view = await renderWithSource();
					skillsStore.sources = [{ ...source, ...overrides }];
					await userEvent.click(view.getByTestId('skill-actions').querySelector('button')!);
					await userEvent.click(await screen.findByTestId('action-delete'));
					const dialog = await screen.findByTestId('skill-delete-dialog');
					expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument();
					expect(dialog).toHaveTextContent(
						"This permanently deletes the skill and all its versions. This can't be undone.",
					);
				},
			);

			it('opens and focuses the page of a duplicate source', async () => {
				enableSkillSync();
				localStorage.setItem('n8n-skills-collapsed-sources:anonymous', JSON.stringify(['src-1']));
				skillsStore.skills = [skill({ sourceId: 'src-1' })];
				skillsStore.count = 21;
				skillsStore.sources = [source];
				skillsStore.fetchSources.mockResolvedValue([source]);
				skillsStore.fetchSkills.mockImplementation(async (query) => {
					if (query?.focusSourceId) skillsStore.page = 2;
					return { data: skillsStore.skills, count: 21, page: 2, pageCount: 3 };
				});
				const view = renderWithDialogStub();
				await pickFilter(view, 'skills-filter-source', 'acme/skills · main · Global');
				await userEvent.click(view.getByTestId('connect-dialog-open-source'));
				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
						expect.objectContaining({ focusSourceId: 'src-1' }),
					),
				);
				expect(skillsStore.fetchSkills.mock.lastCall?.[0]).not.toHaveProperty('sourceIds');
				expect(
					JSON.parse(localStorage.getItem('n8n-skills-collapsed-sources:anonymous') ?? '[]'),
				).toEqual([]);
				const header = view.getByTestId('skill-group-header');
				await waitFor(() => expect(header).toHaveFocus());
				expect(header.className).toMatch(/groupFocused/);
			});

			// CONTEXT-598: Overlapping parent-folder and repository-root imports must identify an
			// actual connected child source instead of the entered parent/root, and View source
			// must close the dialog and focus that connected source.
			it.each(OVERLAPPING_SOURCE_CASES)(
				'identifies the connected child source and focuses it from View source for an overlapping $kind (CONTEXT-598)',
				async ({ url, label, path, unconnectedClaim }) => {
					enableSkillSync();
					setPermissions({ instance: true });
					skillsStore.sources = [CHILD_LIFECYCLE_SOURCE, CHILD_CONFIG_SOURCE];
					skillsStore.fetchSources.mockResolvedValue([CHILD_LIFECYCLE_SOURCE, CHILD_CONFIG_SOURCE]);
					skillsStore.fetchSourceCredentials.mockResolvedValue([]);
					skillsStore.skills = [
						skill({
							id: 's1',
							name: 'n8n-workflow-lifecycle-official',
							sourceId: CHILD_LIFECYCLE_SOURCE.id,
						}),
						skill({
							id: 's2',
							name: 'n8n-node-configuration-official',
							sourceId: CHILD_CONFIG_SOURCE.id,
						}),
					];
					skillsStore.count = 2;
					skillsStore.fetchSkills.mockResolvedValue({
						data: skillsStore.skills,
						count: 2,
						page: 0,
						pageCount: 1,
					});
					skillsStore.discoverSource.mockResolvedValue({
						source: {
							type: 'github',
							label,
							ref: 'main',
							path,
							webUrl: url,
						},
						duplicate: {
							kind: 'blocked',
							where: 'global',
							sourceId: CHILD_LIFECYCLE_SOURCE.id,
							overlap: true,
							existingSource: {
								label: CHILD_LIFECYCLE_SOURCE.label,
								ref: CHILD_LIFECYCLE_SOURCE.ref,
								path: CHILD_LIFECYCLE_SOURCE.path,
							},
						},
						skills: [],
						truncated: false,
					});

					const view = renderView();
					await waitFor(() => expect(view.getAllByTestId('skill-group-header')).toHaveLength(2));

					await pickCreateItem(view, 'skills-create-github');
					const repoInput = await screen.findByPlaceholderText(
						'Paste a link to a public repository',
					);
					await userEvent.type(repoInput, url);
					await userEvent.click(screen.getByTestId('skill-source-next'));

					const message = await screen.findByTestId('skill-source-duplicate');
					expect(screen.getByTestId('skill-source-next')).toBeDisabled();
					expect(message).not.toHaveTextContent(unconnectedClaim);
					expect(message).toHaveTextContent('skills/n8n-workflow-lifecycle-official');

					skillsStore.fetchSkills.mockClear();
					await userEvent.click(screen.getByTestId('skill-source-view-existing'));

					await waitFor(() =>
						expect(screen.queryByTestId('skill-source-connect-dialog')).not.toBeInTheDocument(),
					);
					await waitFor(() =>
						expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
							expect.objectContaining({ focusSourceId: CHILD_LIFECYCLE_SOURCE.id }),
						),
					);
					const targetHeader = document.getElementById(`skill-source-${CHILD_LIFECYCLE_SOURCE.id}`);
					const siblingHeader = document.getElementById(`skill-source-${CHILD_CONFIG_SOURCE.id}`);
					await waitFor(() => expect(targetHeader).toHaveFocus());
					expect(targetHeader?.className).toMatch(/groupFocused/);
					expect(siblingHeader?.className).not.toMatch(/groupFocused/);

					targetHeader?.blur();
					await waitFor(() => expect(targetHeader?.className).not.toMatch(/groupFocused/));
				},
			);

			it('opens the page of the source named by ?sourceId', async () => {
				const sourceId = '01a1c9d1-fddc-739b-843c-6b8061befdbb';
				routeQuery.sourceId = sourceId;
				enableSkillSync();
				skillsStore.fetchSources.mockResolvedValue([source]);

				renderView();

				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
						expect.objectContaining({ focusSourceId: sourceId }),
					),
				);
			});

			it('ignores a ?sourceId that is not a source id', async () => {
				routeQuery.sourceId = 'not-a-uuid';
				enableSkillSync();
				skillsStore.fetchSources.mockResolvedValue([source]);

				renderView();
				await waitFor(() => expect(skillsStore.fetchSkills).toHaveBeenCalled());
				await new Promise(process.nextTick);

				expect(skillsStore.fetchSkills).not.toHaveBeenCalledWith(
					expect.objectContaining({ focusSourceId: expect.anything() }),
				);
			});

			it('keeps folds separate for users of the same browser', async () => {
				mockedStore(useUsersStore).currentUserId = 'alice';
				const view = await renderWithSource();
				await userEvent.click(view.getByTestId('skill-group-toggle'));
				await waitFor(() =>
					expect(localStorage.getItem('n8n-skills-collapsed-sources:alice')).toBe('["src-1"]'),
				);
				mockedStore(useUsersStore).currentUserId = 'bob';
				await waitFor(() =>
					expect(view.getByTestId('skill-group-toggle')).toHaveAttribute('aria-expanded', 'true'),
				);
				expect(localStorage.getItem('n8n-skills-collapsed-sources:alice')).toBe('["src-1"]');
			});

			it('keeps the loaded fold state when another tab changes the saved preference', async () => {
				const view = await renderWithSource();
				window.dispatchEvent(
					new StorageEvent('storage', {
						key: 'n8n-skills-collapsed-sources:anonymous',
						newValue: '["src-1"]',
						storageArea: localStorage,
					}),
				);
				await new Promise(process.nextTick);
				expect(view.getByTestId('skill-group-toggle')).toHaveAttribute('aria-expanded', 'true');
			});

			it('asks for the plain list with Skill Sync off', async () => {
				renderView();
				await waitFor(() => expect(skillsStore.fetchSkills).toHaveBeenCalled());

				expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
					expect.not.objectContaining({ groupBy: 'source' }),
				);
				expect(skillsStore.fetchSources).not.toHaveBeenCalled();
			});

			it('folds a source, keeps it folded in this browser, and asks for the list again', async () => {
				const view = await renderWithSource();
				skillsStore.fetchSkills.mockClear();

				await userEvent.click(view.getByTestId('skill-group-toggle'));

				await waitFor(() =>
					expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
						expect.objectContaining({ collapsedSourceIds: 'src-1' }),
					),
				);
				expect(
					JSON.parse(localStorage.getItem('n8n-skills-collapsed-sources:anonymous') ?? '[]'),
				).toEqual(['src-1']);
				localStorage.removeItem('n8n-skills-collapsed-sources:anonymous');
			});

			it('keeps the current page when folding and unfolding a source on a later page', async () => {
				mockedStore(useUsersStore).currentUserId = 'alice';
				localStorage.setItem(
					'n8n-skills-pagination:alice',
					JSON.stringify({ page: 2, itemsPerPage: 10 }),
				);
				skillsStore.fetchSkills.mockImplementation(async () => {
					skillsStore.page = 2;
					skillsStore.pageCount = 3;
					skillsStore.count = 23;
					return { data: skillsStore.skills, count: 23, page: 2, pageCount: 3 };
				});
				const view = await renderWithSource();
				for (const expanded of ['false', 'true']) {
					skillsStore.fetchSkills.mockClear();
					await userEvent.click(view.getByTestId('skill-group-toggle'));
					await waitFor(() =>
						expect(skillsStore.fetchSkills).toHaveBeenCalledWith(
							expect.objectContaining({ page: 2 }),
						),
					);
					expect(skillsStore.fetchSkills).not.toHaveBeenCalledWith(
						expect.objectContaining({ focusSourceId: expect.anything() }),
					);
					expect(view.getByTestId('skill-group-toggle')).toHaveAttribute('aria-expanded', expanded);
				}
			});

			it('forgets the folds of sources that are gone', async () => {
				localStorage.setItem(
					'n8n-skills-collapsed-sources:anonymous',
					JSON.stringify(['src-1', 'deleted-source']),
				);
				await renderWithSource();

				await waitFor(() =>
					expect(
						JSON.parse(localStorage.getItem('n8n-skills-collapsed-sources:anonymous') ?? '[]'),
					).toEqual(['src-1']),
				);
				localStorage.removeItem('n8n-skills-collapsed-sources:anonymous');
			});

			it('shows a source with no synced skills instead of the empty state', async () => {
				enableSkillSync();
				const empty = { ...source, skillCount: 0 };
				skillsStore.collapsedSources = [{ sourceId: source.id, index: 0, skillCount: 0 }];
				skillsStore.fetchSources.mockImplementation(async () => {
					skillsStore.sources = [empty];
					return [empty];
				});
				skillsStore.skills = [];
				skillsStore.count = 0;
				const view = renderView();

				await waitFor(() =>
					expect(view.getByTestId('skill-group-empty')).toHaveTextContent('No synced skills'),
				);
				expect(view.queryByTestId('skills-empty-state')).toBeNull();
			});

			it('reloads the sources after stop syncing, so the counts stay right', async () => {
				skillsStore.stopSyncingSkill.mockResolvedValue(undefined);
				const view = await renderWithSource();
				skillsStore.fetchSources.mockClear();
				skillsStore.skills = [
					skill({ source: 'github', canEdit: false, canStopSyncing: true, sourceId: 'src-1' }),
				];

				await userEvent.click(view.getAllByTestId('skill-actions')[0].querySelector('button')!);
				await waitFor(() =>
					expect(document.querySelector('[data-test-id="action-stopSyncing"]')).toBeInTheDocument(),
				);
				await userEvent.click(document.querySelector('[data-test-id="action-stopSyncing"]')!);

				await waitFor(() => expect(skillsStore.fetchSources).toHaveBeenCalled());
			});

			it.each([
				{
					updatesFound: 0,
					newSkillsFound: 0,
					throttled: false,
					title: 'Checked acme/skills',
					message: 'No new changes.',
				},
				{
					updatesFound: 2,
					newSkillsFound: 0,
					throttled: false,
					title: 'Checked acme/skills',
					message: '2 skills have updates.',
				},
				{
					updatesFound: 1,
					newSkillsFound: 0,
					throttled: true,
					title: 'acme/skills was checked less than a minute ago',
					message: '1 skill has an update.',
				},
				{
					updatesFound: 0,
					newSkillsFound: 2,
					throttled: false,
					title: 'Checked acme/skills',
					message: '2 new skills are available to review',
				},
			])(
				'checks a source for updates ($updatesFound, throttled $throttled) and refreshes the source row',
				async ({ updatesFound, newSkillsFound, throttled, title, message }) => {
					skillsStore.checkSource.mockResolvedValue({
						label: 'acme/skills',
						updatesFound,
						newSkillsFound,
						throttled,
						lastCheckedAt: '2026-10-29T12:00:00.000Z',
					});
					const view = await renderWithSource();

					await clickCheck(view);
					await waitFor(() => expect(skillsStore.fetchSources).toHaveBeenCalled());
					expect(skillsStore.fetchSkills).not.toHaveBeenCalled();

					expect(skillsStore.checkSource).toHaveBeenCalledWith('src-1');
					expect(skillsStore.fetchSources).toHaveBeenCalled();
					expect(showMessageMock).toHaveBeenCalledWith({ title, message, type: 'success' });
				},
			);

			it('shows progress on the row while the check runs', async () => {
				let finish: (value: SkillSourceCheckResponse) => void = () => {};
				skillsStore.checkSource.mockReturnValue(
					new Promise((resolve) => {
						finish = resolve;
					}),
				);
				const view = await renderWithSource();

				await clickCheck(view);

				await waitFor(() => expect(view.getByTestId('skill-group-checking')).toBeInTheDocument());
				finish({
					label: 'acme/skills',
					updatesFound: 0,
					newSkillsFound: 0,
					throttled: false,
					lastCheckedAt: null,
				});
				await waitFor(() => expect(view.queryByTestId('skill-group-checking')).toBeNull());
			});

			it.each([
				{
					reason: 'credential_missing',
					text: 'The credential of this source no longer exists, or this location can no longer use it.',
				},
			])('shows the text of $reason when the check fails', async ({ reason, text }) => {
				skillsStore.checkSource.mockRejectedValue(
					new ResponseError('Server text', { meta: { reason } }),
				);
				const view = await renderWithSource();

				await clickCheck(view);
				await waitFor(() => expect(showErrorMock).toHaveBeenCalled());

				expect(showErrorMock).toHaveBeenCalledWith(new Error(text), 'Could not check for updates');
				expect(skillsStore.fetchSources).toHaveBeenCalled();
				expect(showMessageMock).not.toHaveBeenCalled();
			});

			it('refreshes source health after a failed check', async () => {
				const view = await renderWithSource();
				skillsStore.checkSource.mockRejectedValue(new Error('Network down'));
				skillsStore.fetchSources.mockImplementation(async () => {
					const failedSource = { ...source, health: 'source_unavailable' as const };
					skillsStore.sources = [failedSource];
					return [failedSource];
				});

				await clickCheck(view);

				await waitFor(() =>
					expect(view.getByRole('button', { name: 'Source unavailable' })).toBeInTheDocument(),
				);
				expect(view.queryByTestId('skill-group-checking')).toBeNull();
			});

			it('reports a rate limit as delayed checking instead of an error', async () => {
				skillsStore.checkSource.mockRejectedValue(
					new ResponseError('Wait', { meta: { reason: 'rate_limited' } }),
				);
				const view = await renderWithSource();
				await clickCheck(view);
				await waitFor(() =>
					expect(showMessageMock).toHaveBeenCalledWith({
						title: 'Checking delayed',
						message: 'GitHub has limited requests. n8n will check again later.',
						type: 'info',
					}),
				);
				expect(showErrorMock).not.toHaveBeenCalled();
				expect(skillsStore.fetchSources).toHaveBeenCalled();
			});

			it('keeps the error of a failure without a reason', async () => {
				const error = new Error('Network down');
				skillsStore.checkSource.mockRejectedValue(error);
				const view = await renderWithSource();

				await clickCheck(view);
				await waitFor(() => expect(showErrorMock).toHaveBeenCalled());

				expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not check for updates');
			});
		});

		describe('stop syncing', () => {
			const syncedFrom = {
				sourceId: 'src-1',
				type: 'github' as const,
				label: 'acme/skills',
				ref: 'main',
				webUrl: 'https://github.com/acme/skills/tree/main/research-search',
				canStopSyncing: true,
			};

			async function openSynced(overrides: Partial<SkillDetail> = {}) {
				skillsStore.skills = [skill({ source: 'github', canEdit: false })];
				skillsStore.count = 1;
				skillsStore.fetchSkill.mockResolvedValue(
					detail({ source: 'github', canEdit: false, latestVersion: 3, syncedFrom, ...overrides }),
				);
				const view = renderView();
				await new Promise(process.nextTick);
				await userEvent.click(view.getByText('research-search'));
				await waitFor(() => expect(uiStore.openModalWithData).toHaveBeenCalled());
				skillsStore.fetchSkills.mockClear();
				return view;
			}

			it('stops syncing from the row menu with the same confirmation', async () => {
				skillsStore.skills = [
					skill({ source: 'github', canEdit: false, canStopSyncing: true, latestVersion: 3 }),
				];
				skillsStore.count = 1;
				skillsStore.stopSyncingSkill.mockResolvedValue(undefined);
				const { getByTestId } = renderView();
				await new Promise(process.nextTick);
				skillsStore.fetchSkills.mockClear();

				await userEvent.click(getByTestId('skill-actions').querySelector('button')!);
				await waitFor(() =>
					expect(document.querySelector('[data-test-id="action-stopSyncing"]')).toBeInTheDocument(),
				);
				await userEvent.click(document.querySelector('[data-test-id="action-stopSyncing"]')!);
				await waitFor(() => expect(skillsStore.fetchSkills).toHaveBeenCalled());

				expect(confirmMock).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'div' }),
					'Stop syncing research-search?',
					expect.anything(),
				);
				expect(skillsStore.stopSyncingSkill).toHaveBeenCalledWith('s1');
				expect(skillsStore.fetchSources).not.toHaveBeenCalled();
				expect(showMessageMock).toHaveBeenCalledWith({
					title: 'research-search stopped syncing',
					type: 'success',
				});
			});

			it('locks the scope of a synced skill to its source while Skill Sync is on', async () => {
				enableSkillSync();
				await openSynced();

				expect(lastModalData().scopeLockedReason).toBe(
					'Set by the source acme/skills. To move all its skills, select Move in the source menu. To move only this skill, stop syncing it first.',
				);
			});

			it('does not mention the source menu in the scope lock tooltip while Skill Sync is off', async () => {
				await openSynced();

				expect(lastModalData().scopeLockedReason).toBe(
					'Set by the source acme/skills. To move this skill, stop syncing it first.',
				);
			});

			it('does not mention stopping sync in the scope lock tooltip when the user cannot stop syncing while Skill Sync is off', async () => {
				await openSynced({ syncedFrom: { ...syncedFrom, canStopSyncing: false } });

				expect(lastModalData().scopeLockedReason).toBe('Set by the source acme/skills');
			});

			it('saves only the availability of a synced skill and reloads the list', async () => {
				mockedStore(usePostHog).isFeatureEnabled.mockReturnValue(true);
				skillsStore.saveSkill.mockResolvedValue({
					id: 's1',
					versionId: 'v1',
					version: 3,
					created: false,
					skill: detail().skill,
					skillHash: 'hash-1',
				});
				await openSynced({ availableToMCP: false });

				expect(lastModalData().availableToMCP).toBe(false);
				await lastModalData().onConfirm({
					id: 's1',
					skill: detail().skill,
					availableToMCP: true,
				});

				expect(skillsStore.saveSkill).toHaveBeenCalledWith('s1', {
					baseSkillHash: 'hash-1',
					availableToMCP: true,
				});
				expect(skillsStore.fetchSkills).toHaveBeenCalled();
			});

			it('offers Stop syncing only when the user may stop syncing the skill', async () => {
				await openSynced({ syncedFrom: { ...syncedFrom, canStopSyncing: false } });

				expect(lastModalData().onStopSyncing).toBeUndefined();
			});

			it('uses short paragraphs that explain local editing and stopped updates', async () => {
				await openSynced();
				confirmMock.mockResolvedValue('cancel');

				await lastModalData().onStopSyncing?.('s1');

				expect(confirmMock).toHaveBeenCalledWith(
					expect.objectContaining({ type: 'div' }),
					'Stop syncing research-search?',
					expect.objectContaining({
						confirmButtonText: 'Stop syncing',
						cancelButtonText: 'Cancel',
					}),
				);
				const confirmation = render({ render: () => confirmMock.mock.calls[0][0] });
				expect(confirmation.container.querySelectorAll('p')).toHaveLength(3);
				expect(confirmation.container).toHaveTextContent(
					'The skill stays in Global with its version history.',
				);
				expect(confirmation.container).toHaveTextContent(
					'Agents can still use the skill. Users with edit access can edit it in n8n.',
				);
				expect(confirmation.container).toHaveTextContent('GitHub updates stop.');
				expect(confirmation.container).not.toHaveTextContent('cannot undo');
				expect(skillsStore.stopSyncingSkill).not.toHaveBeenCalled();
				expect(uiStore.closeModal).not.toHaveBeenCalled();
				expect(skillsStore.fetchSkills).not.toHaveBeenCalled();
			});

			it('stops syncing on confirm, closes the modal and reloads the list', async () => {
				await openSynced();
				skillsStore.stopSyncingSkill.mockResolvedValue(undefined);

				await lastModalData().onStopSyncing?.('s1');

				expect(skillsStore.stopSyncingSkill).toHaveBeenCalledWith('s1');
				expect(uiStore.closeModal).toHaveBeenCalled();
				expect(showMessageMock).toHaveBeenCalledWith({
					title: 'research-search stopped syncing',
					type: 'success',
				});
				expect(skillsStore.fetchSkills).toHaveBeenCalled();
			});

			it('shows an error and keeps the modal open when the request fails', async () => {
				await openSynced();
				const error = new Error('Forbidden');
				skillsStore.stopSyncingSkill.mockRejectedValue(error);

				await lastModalData().onStopSyncing?.('s1');

				expect(showErrorMock).toHaveBeenCalledWith(error, 'Could not stop syncing the skill');
				expect(uiStore.closeModal).not.toHaveBeenCalled();
				expect(showMessageMock).not.toHaveBeenCalled();
			});
		});
	});

	it('goes back to the Context overview', async () => {
		const { getByText } = renderView();

		await userEvent.click(getByText('Back to Context'));

		expect(push).toHaveBeenCalledWith({ name: 'SettingsContext' });
	});
});
