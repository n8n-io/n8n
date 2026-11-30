import { createComponentRenderer } from '@/__tests__/render';
import { createTestingPinia } from '@pinia/testing';
import { waitFor } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { FrontendModuleSettings } from '@n8n/api-types';
import { useSettingsStore } from '@n8n/stores/settings.store';
import { mock } from 'vitest-mock-extended';
import SkillCatalogDetail from './SkillCatalogDetail.vue';
import { SKILL_CATALOG } from './skillCatalog';
const entry = {
	...SKILL_CATALOG[0],
	referenceFiles: ['references/guide.md', 'references/nested/notes.md'],
};
const source = [
	'---',
	'name: build',
	'description: Plan with `node()` and **test** before publishing. ![example](https://example.com/preview.png)',
	'---',
	'# Reviewed instructions',
	'See [another skill](references/other-skill.md) and `references/example.md`.',
].join('\n');
const render = createComponentRenderer(SkillCatalogDetail, {
	props: { entry, installed: [], canAdd: true },
});
beforeEach(() => {
	createTestingPinia();
	vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(source));
});
afterEach(() => vi.restoreAllMocks());

it('shows the author description, file tree, and reviewed file with just the main file request', async () => {
	const view = render();
	expect(await view.findByLabelText('SKILL.md')).toHaveTextContent('# Reviewed instructions');
	expect(view.getByText('node()', { selector: 'header code' })).toBeVisible();
	expect(view.getByText('test', { selector: 'header strong' })).toBeVisible();
	expect(view.queryByRole('img', { name: 'example' })).not.toBeInTheDocument();
	expect(view.getByRole('link', { name: 'Open in GitHub' })).toHaveAttribute('href', entry.url);
	expect(view.getByRole('treeitem', { name: 'guide.md' })).toBeVisible();
	expect(view.queryByRole('treeitem', { name: /other-skill|example\.md/ })).not.toBeInTheDocument();
	expect(fetch).toHaveBeenCalledExactlyOnceWith(
		`https://raw.githubusercontent.com/n8n-io/skills/${entry.reviewedRevision}/${entry.location}/SKILL.md`,
		expect.objectContaining({ credentials: 'omit' }),
	);
	await userEvent.click(view.getByTestId('skill-catalog-add'));
	expect(view.emitted('add')).toHaveLength(1);
});

it('opens a reference while the main file loads and reuses its request when navigating back', async () => {
	const mainFile = Promise.withResolvers<Response>();
	vi.mocked(fetch).mockReturnValueOnce(mainFile.promise);
	const view = render();
	await userEvent.click(view.getByRole('button', { name: 'Expand nested' }));
	vi.mocked(fetch).mockResolvedValueOnce(new Response('# Nested notes'));
	await userEvent.click(view.getByRole('treeitem', { name: 'notes.md' }));
	expect(await view.findByLabelText('references/nested/notes.md')).toHaveTextContent(
		'# Nested notes',
	);
	expect(fetch).toHaveBeenLastCalledWith(
		`https://raw.githubusercontent.com/n8n-io/skills/${entry.reviewedRevision}/${entry.location}/references/nested/notes.md`,
		expect.objectContaining({ credentials: 'omit' }),
	);
	await userEvent.click(view.getByRole('treeitem', { name: 'SKILL.md' }));
	mainFile.resolve(new Response(source));
	expect(await view.findByLabelText('SKILL.md')).toHaveTextContent('# Reviewed instructions');
	expect(fetch).toHaveBeenCalledTimes(2);
});

it('keeps the excerpt visible and lets the user retry a failed file read', async () => {
	vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 503 }));
	const view = render();
	expect(await view.findByText(/Couldn’t load SKILL.md/)).toBeVisible();
	expect(view.getByRole('treeitem', { name: 'guide.md' })).toBeVisible();
	expect(view.getByText(/Gather requirements, ask clarifying questions/)).toBeVisible();
	await userEvent.click(view.getByRole('button', { name: 'Retry loading SKILL.md' }));
	expect(await view.findByLabelText('SKILL.md')).toHaveTextContent('# Reviewed instructions');
});

it('lists only the main file when the skill has no reference paths', async () => {
	vi.mocked(fetch).mockResolvedValueOnce(new Response('# Instructions'));
	const view = render({ props: { entry: { ...entry, referenceFiles: [] } } });
	expect(await view.findByLabelText('SKILL.md')).toHaveTextContent('# Instructions');
	expect(view.getAllByRole('treeitem')).toHaveLength(1);
});

it('keeps browsing available without permission to add and links to the installed skill', async () => {
	const view = render({
		props: { canAdd: false, installed: [{ id: 'saved-1', label: 'Global' }] },
	});
	expect(await view.findByLabelText('SKILL.md')).toBeVisible();
	expect(view.getByTestId('skill-catalog-add')).toHaveAttribute('aria-disabled', 'true');
	const add = view.getByTestId('skill-catalog-add');
	expect(add).toHaveAccessibleDescription(/Ask an admin for permission/);
	add.focus();
	await userEvent.keyboard('{Enter}');
	expect(view.emitted('add')).toBeUndefined();
	await userEvent.click(view.getByRole('button', { name: 'View skill in Global' }));
	expect(view.emitted('openInstalled')).toEqual([['saved-1']]);
});

it.each([
	{ assistantEnabled: true, mcpEnabled: true },
	{ assistantEnabled: true, mcpEnabled: false },
	{ assistantEnabled: false, mcpEnabled: true },
	{ assistantEnabled: false, mcpEnabled: false },
])(
	'explains setup when Assistant is $assistantEnabled and MCP is $mcpEnabled without blocking import',
	async ({ assistantEnabled, mcpEnabled }) => {
		const settings = useSettingsStore();
		vi.mocked(settings.isModuleActive).mockReturnValue(true);
		settings.moduleSettings = {
			'instance-ai': mock<NonNullable<FrontendModuleSettings['instance-ai']>>({
				enabled: assistantEnabled,
			}),
			mcp: mock<NonNullable<FrontendModuleSettings['mcp']>>({ mcpAccessEnabled: mcpEnabled }),
		};
		const view = render();
		expect(
			view.getByText(
				assistantEnabled ? /n8n Assistant is enabled/ : /Enable it in Settings > Assistant/,
			),
		).toBeVisible();
		expect(
			view.getByText(
				mcpEnabled ? /Connect your external agent/ : /enable instance-level MCP in Settings/,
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
	expect(view.queryByText(/n8n Assistant isn't available/)).not.toBeInTheDocument();
	expect(view.queryByText(/Instance-level MCP isn't available/)).not.toBeInTheDocument();
});
