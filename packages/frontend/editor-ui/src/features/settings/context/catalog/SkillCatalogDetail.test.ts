import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import { SKILL_CATALOG, type FrontendModuleSettings } from '@n8n/api-types';
import * as restApi from '@n8n/rest-api-client';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mock } from 'vitest-mock-extended';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { ProjectListItem } from '@/features/collaboration/projects/projects.types';
import SkillCatalogDetail from './SkillCatalogDetail.vue';
const entry = {
	...SKILL_CATALOG[0],
	referenceFiles: ['references/guide.md', 'references/nested/notes.md'],
};
const reviewedFolder = `https://github.com/${entry.repository}/blob/${entry.reviewedRevision}/${entry.location}`;
const source = [
	'---',
	'name: build',
	'description: Plan with `node()` and **test** before publishing. ![example](https://example.com/preview.png)',
	'---',
	'# Reviewed instructions',
	'See [Guide](references/guide.md) and `references/example.md`.',
	'![Preview](https://example.com/preview.png) @[youtube](abcdefghijk)',
].join('\n');
const render = createComponentRenderer(SkillCatalogDetail, {
	props: { entry, installed: [], projectId: null, canAdd: true },
});
beforeEach(() => {
	createTestingPinia();
	vi.spyOn(restApi, 'makeRestApiRequest').mockResolvedValue(source);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it('shows the author description, file tree, and reviewed file with just the main file request', async () => {
	const view = render();
	expect(await view.findByRole('heading', { name: 'Reviewed instructions' })).toBeVisible();
	expect(view.getByText('node()', { selector: 'header code' })).toBeVisible();
	expect(view.getByText('test', { selector: 'header strong' })).toBeVisible();
	expect(view.container.querySelector('img,iframe')).not.toBeInTheDocument();
	expect(view.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute(
		'href',
		`${reviewedFolder}/SKILL.md`,
	);
	expect(view.getByRole('heading', { name: 'Skill files' })).toBeVisible();
	expect(view.getByRole('tree', { name: 'Skill files' })).toBeVisible();
	expect(view.getByRole('treeitem', { name: 'guide.md' })).toBeVisible();
	expect(view.queryByRole('treeitem', { name: /other-skill|example\.md/ })).not.toBeInTheDocument();
	expect(restApi.makeRestApiRequest).toHaveBeenCalledExactlyOnceWith(
		expect.anything(),
		'GET',
		'/skill-sources/catalog/file',
		{ id: entry.id, path: 'SKILL.md' },
	);
	vi.mocked(restApi.makeRestApiRequest).mockResolvedValueOnce('## Getting started');
	await userEvent.click(view.getByRole('link', { name: 'Guide' }));
	expect(await view.findByRole('heading', { name: 'Getting started' })).toBeVisible();
	await userEvent.click(view.getByTestId('skill-catalog-add'));
	expect(view.emitted('add')).toHaveLength(1);
});

it('opens a reference while the main file loads and reuses its request when navigating back', async () => {
	const mainFile = Promise.withResolvers<string>();
	vi.mocked(restApi.makeRestApiRequest).mockReturnValueOnce(mainFile.promise);
	const view = render({ props: { projectId: 'team-1' } });
	expect(view.getByRole('status')).toHaveTextContent('Loading SKILL.md');
	expect(view.queryByText(/Gather requirements, ask clarifying questions/)).not.toBeInTheDocument();
	await userEvent.click(view.getByRole('button', { name: 'Expand nested' }));
	vi.mocked(restApi.makeRestApiRequest).mockResolvedValueOnce('# Nested notes');
	await userEvent.click(view.getByRole('treeitem', { name: 'notes.md' }));
	expect(await view.findByRole('heading', { name: 'Nested notes' })).toBeVisible();
	expect(view.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute(
		'href',
		`${reviewedFolder}/references/nested/notes.md`,
	);
	expect(restApi.makeRestApiRequest).toHaveBeenLastCalledWith(
		expect.anything(),
		'GET',
		'/projects/team-1/skill-sources/catalog/file',
		{ id: entry.id, path: 'references/nested/notes.md' },
	);
	await userEvent.click(view.getByRole('treeitem', { name: 'SKILL.md' }));
	mainFile.resolve(source);
	expect(await view.findByRole('heading', { name: 'Reviewed instructions' })).toBeVisible();
	expect(restApi.makeRestApiRequest).toHaveBeenCalledTimes(2);
});

it('keeps the excerpt visible and lets the user retry a failed file read', async () => {
	const report = vi.fn();
	vi.stubGlobal('reportError', report);
	vi.mocked(restApi.makeRestApiRequest).mockRejectedValueOnce(
		new restApi.ResponseError('Unavailable'),
	);
	const view = render();
	expect(await view.findByText(/Couldn’t load SKILL.md/)).toBeVisible();
	expect(view.getByRole('treeitem', { name: 'guide.md' })).toBeVisible();
	expect(view.getByText(/Gather requirements, ask clarifying questions/)).toBeVisible();
	await userEvent.click(view.getByRole('button', { name: 'Retry loading SKILL.md' }));
	expect(await view.findByRole('heading', { name: 'Reviewed instructions' })).toBeVisible();
	expect(report).not.toHaveBeenCalled();
});

it('lists only the main file when the skill has no reference paths', async () => {
	vi.mocked(restApi.makeRestApiRequest).mockResolvedValueOnce('# Instructions');
	const view = render({ props: { entry: { ...entry, referenceFiles: [] } } });
	expect(await view.findByRole('heading', { name: 'Instructions' })).toBeVisible();
	expect(view.getAllByRole('treeitem')).toHaveLength(1);
});

it('shows installations and links only to skills the user can read', async () => {
	useProjectsStore().myProjects = [
		mock<ProjectListItem>({ id: 'team', scopes: ['projectSkill:list'] }),
		mock<ProjectListItem>({ id: 'design', scopes: ['projectSkill:read'] }),
	];
	const view = render({
		props: {
			canAdd: false,
			installed: [
				{ id: 'saved-1', label: 'Global', projectId: null },
				{ id: 'saved-2', label: 'Support', projectId: 'team' },
			],
		},
	});
	expect(view.getByText('Added to Global, Support')).toBeVisible();
	expect(view.queryByRole('button', { name: 'Add skill' })).not.toBeInTheDocument();
	const viewSkill = view.getByRole('button', { name: 'View Skill' });
	expect(viewSkill).toHaveAccessibleDescription('Added to Global');
	await userEvent.click(viewSkill);
	expect(view.emitted('openInstalled')).toEqual([['saved-1']]);
	await view.rerender({
		installed: [
			{ id: 'saved-1', label: 'Global', projectId: null },
			{ id: 'saved-2', label: 'Support', projectId: 'team' },
			{ id: 'saved-3', label: 'Design', projectId: 'design' },
		],
	});
	await userEvent.click(view.getByRole('button', { name: 'View Skill' }));
	expect(view.queryByRole('menuitem', { name: 'Support' })).not.toBeInTheDocument();
	await userEvent.click(await view.findByRole('menuitem', { name: 'Design' }));
	expect(view.emitted('openInstalled')?.at(-1)).toEqual(['saved-3']);
	await view.rerender({
		canAdd: true,
		installed: [{ id: 'saved-2', label: 'Support', projectId: 'team' }],
	});
	expect(view.queryByRole('button', { name: 'View Skill' })).not.toBeInTheDocument();
	await userEvent.click(view.getByRole('button', { name: 'Add skill' }));
	expect(view.emitted('add')).toHaveLength(1);
});

it.each([
	{ assistantEnabled: true, mcpEnabled: false, skillsEnabled: true },
	{ assistantEnabled: true, mcpEnabled: true, skillsEnabled: false },
	{ assistantEnabled: false, mcpEnabled: true, skillsEnabled: true },
])(
	'explains setup when Assistant is $assistantEnabled and MCP is $mcpEnabled (Skills: $skillsEnabled)',
	async ({ assistantEnabled, mcpEnabled, skillsEnabled }) => {
		const settings = useSettingsStore();
		vi.mocked(settings.isModuleActive).mockReturnValue(true);
		settings.moduleSettings = {
			'instance-ai': mock<NonNullable<FrontendModuleSettings['instance-ai']>>({
				enabled: assistantEnabled,
			}),
			mcp: mock<NonNullable<FrontendModuleSettings['mcp']>>({
				mcpAccessEnabled: mcpEnabled,
				skillsEnabled,
			}),
		};
		const view = render();
		expect(view.getByText('Give your agent access to n8n workflow tools')).toBeVisible();
		expect(
			view.getByText(
				assistantEnabled ? /n8n Assistant is enabled/ : /enable it in Settings > Assistant/,
			),
		).toBeVisible();
		expect(
			view.getByText(
				mcpEnabled && skillsEnabled
					? /Connect your external agent/
					: /enable instance-level MCP and Skills in Settings/,
			),
		).toBeVisible();
		await waitFor(() => expect(view.getByTestId('skill-catalog-add')).toBeEnabled());
	},
);

it('does not offer settings for unavailable modules', () => {
	const settings = useSettingsStore();
	vi.mocked(settings.isModuleActive).mockReturnValue(false);
	settings.moduleSettings = {
		'instance-ai': mock<NonNullable<FrontendModuleSettings['instance-ai']>>({ enabled: true }),
		mcp: mock<NonNullable<FrontendModuleSettings['mcp']>>({ mcpAccessEnabled: true }),
	};
	const view = render();
	expect(view.getByText(/n8n Assistant isn't available/)).toBeVisible();
	expect(view.getByText(/Instance-level MCP isn't available/)).toBeVisible();
	expect(view.queryByText(/Settings >/)).not.toBeInTheDocument();
});

it('keeps requirements for content skills independent of n8n tool settings', () => {
	const view = render({
		props: {
			entry: { ...entry, requirementsKey: 'settings.context.skills.catalog.requirements.text' },
		},
	});
	expect(view.getByText(/Provide the relevant text, audience, and product context/)).toBeVisible();
	expect(view.queryByRole('heading', { name: 'Where to use this skill' })).not.toBeInTheDocument();
	expect(view.queryByText(/n8n Assistant isn't available/)).not.toBeInTheDocument();
	expect(view.queryByText(/Instance-level MCP isn't available/)).not.toBeInTheDocument();
});
