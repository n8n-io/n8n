import { fireEvent, waitFor } from '@testing-library/vue';
import { EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, SCHEDULE_TRIGGER_NODE_TYPE } from 'n8n-workflow';
import { defineComponent } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import AgentSkillFileNav from './AgentSkillFileNav.vue';
import {
	countsByFile,
	diffSkills,
} from '@/features/agents/components/skillVersions/skillVersionDiff';

const flag = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/app/stores/posthog.store', () => ({
	usePostHog: () => ({
		isVariantEnabled: (name: string, variant: string) =>
			name === '152_workflows_in_skills' && variant === (flag.enabled ? 'variant' : 'control'),
	}),
}));

const searchWorkflows = vi.hoisted(() => vi.fn());
vi.mock('@/app/stores/workflowsList.store', () => ({
	useWorkflowsListStore: () => ({ searchWorkflows }),
}));

vi.mock('vue-router', () => ({
	useRouter: () => ({
		resolve: ({ params }: { params: { workflowId: string } }) => ({
			href: `/base/workflow/${params.workflowId}`,
		}),
	}),
}));

const PickerStub = defineComponent({
	name: 'SkillWorkflowMentionPicker',
	props: ['mode', 'projectId', 'projectName', 'mentionedWorkflowIds'],
	emits: ['select'],
	template: `<button data-testid="picker-stub" :data-ids="mentionedWorkflowIds.join(',')" @click="$emit('select', { workflowId: 'wf9', name: 'New flow' })" />`,
});

const renderComponent = createComponentRenderer(AgentSkillFileNav, {
	global: { stubs: { SkillWorkflowMentionPicker: PickerStub } },
});

const MENTIONING_SKILL = {
	name: 'Report',
	description: 'Send the report',
	instructions:
		'Run [Weekly report](n8n://workflow/wf1), then [Weekly report](n8n://workflow/wf1).',
	references: [{ path: 'references/steps.md', content: 'Or [Archive](n8n://workflow/wf2).' }],
};

// The file list uses `data-testid`, which the shared test setup does not query.
const byTestId = (root: Element, id: string) => root.querySelector(`[data-testid="${id}"]`);

describe('AgentSkillFileNav', () => {
	beforeEach(() => {
		flag.enabled = false;
		searchWorkflows.mockReset();
		searchWorkflows.mockResolvedValue([]);
	});

	it('loads the note data of all mentioned workflows in one request and notes what each caller misses', async () => {
		flag.enabled = true;
		searchWorkflows.mockResolvedValue([
			{
				id: 'wf1',
				nodes: [{ type: SCHEDULE_TRIGGER_NODE_TYPE, name: 'Schedule' }],
				activeVersionId: null,
				settings: {},
				homeProject: { id: 'p1' },
			},
			{
				id: 'wf2',
				nodes: [{ type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, name: 'Start' }],
				activeVersionId: 'v1',
				settings: {},
				homeProject: { id: 'p1' },
			},
		]);
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', mentionProjectId: 'p1' },
		});

		await waitFor(() =>
			expect(container.querySelectorAll('[data-testid="agent-skill-workflow-notes"]')).toHaveLength(
				1,
			),
		);
		expect(searchWorkflows).toHaveBeenCalledTimes(1);
		expect(searchWorkflows).toHaveBeenCalledWith({
			ids: ['wf1', 'wf2'],
			select: ['id', 'nodes', 'activeVersionId', 'settings', 'isArchived', 'ownedBy', 'updatedAt'],
			options: { take: 2, includeScopes: false },
		});
		const [weeklyRow, archiveRow] = container.querySelectorAll(
			'[data-testid="agent-skill-workflow-item"]',
		);
		expect(byTestId(weeklyRow, 'agent-skill-workflow-notes')).toHaveAttribute(
			'aria-label',
			"To use this workflow in agents, add an 'Execute Workflow Trigger' (When Executed by Another Workflow). To use this workflow in a published agent, publish the workflow.",
		);
		expect(byTestId(archiveRow, 'agent-skill-workflow-notes')).toBeNull();
		expect(
			byTestId(weeklyRow, 'agent-skill-workflow-notes')?.closest(
				'[data-testid="agent-skill-workflow-link"]',
			),
		).toBeNull();
	});

	it('shows the notes that block an agent as a warning in the agent context', async () => {
		flag.enabled = true;
		searchWorkflows.mockResolvedValue([
			{
				id: 'wf1',
				nodes: [{ type: SCHEDULE_TRIGGER_NODE_TYPE, name: 'Schedule' }],
				activeVersionId: null,
				settings: {},
			},
		]);
		const { container } = renderComponent({
			props: {
				skill: { ...MENTIONING_SKILL, references: [] },
				selectedPath: 'SKILL.md',
				agentContext: true,
			},
		});

		await waitFor(() =>
			expect(byTestId(container, 'agent-skill-workflow-warnings')).toHaveAttribute(
				'aria-label',
				"To use this workflow in agents, add an 'Execute Workflow Trigger' (When Executed by Another Workflow). To use this workflow in a published agent, publish the workflow.",
			),
		);
		expect(byTestId(container, 'agent-skill-workflow-notes')).toBeNull();
	});

	it('disables the add workflow button of an instance skill and keeps its workflows', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' },
		});

		const disabled = byTestId(container, 'skill-workflow-mention-disabled');
		expect(disabled).toHaveAttribute('aria-disabled', 'true');
		expect(disabled).toHaveAttribute(
			'aria-describedby',
			byTestId(container, 'agent-skill-workflows-project-only')?.id,
		);
		expect(byTestId(container, 'agent-skill-workflows-project-only')).toHaveTextContent(
			'Workflows can be added only to skills in a project.',
		);
		expect(byTestId(container, 'picker-stub')).toBeNull();
		expect(container.querySelectorAll('[data-testid="agent-skill-workflow-item"]')).toHaveLength(2);
	});

	it('shows no add workflow button in a read-only instance skill', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: {
				skill: MENTIONING_SKILL,
				selectedPath: 'SKILL.md',
				readOnly: true,
			},
		});

		expect(byTestId(container, 'skill-workflow-mention-disabled')).toBeNull();
		expect(byTestId(container, 'agent-skill-workflows-project-only')).toBeNull();
		expect(byTestId(container, 'picker-stub')).toBeNull();
	});

	it('shows no warning outside the agent context', async () => {
		flag.enabled = true;
		searchWorkflows.mockResolvedValue([
			{ id: 'wf1', nodes: [], activeVersionId: null, settings: {} },
		]);
		const { container } = renderComponent({
			props: { skill: { ...MENTIONING_SKILL, references: [] }, selectedPath: 'SKILL.md' },
		});

		await waitFor(() => expect(byTestId(container, 'agent-skill-workflow-notes')).not.toBeNull());
		expect(byTestId(container, 'agent-skill-workflow-warnings')).toBeNull();
	});

	it('adds the MCP notes for a skill available to MCP', async () => {
		flag.enabled = true;
		searchWorkflows.mockResolvedValue([
			{
				id: 'wf1',
				nodes: [{ type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, name: 'Start', disabled: true }],
				activeVersionId: 'v1',
				settings: { availableInMCP: false },
			},
		]);
		const { container } = renderComponent({
			props: {
				skill: { ...MENTIONING_SKILL, references: [] },
				selectedPath: 'SKILL.md',
				availableToMcp: true,
			},
		});

		await waitFor(() =>
			expect(byTestId(container, 'agent-skill-workflow-notes')).toHaveAttribute(
				'aria-label',
				'To run this workflow from MCP, add a Schedule, Webhook, Form, Chat, or "When Executed by Another Workflow" trigger.',
			),
		);
	});

	it('loads the note data in pages of 50 workflows and keeps the pages that load', async () => {
		flag.enabled = true;
		const ids = Array.from({ length: 51 }, (_, index) => `wf${index}`);
		searchWorkflows.mockImplementation(async ({ ids: page }: { ids: string[] }) => {
			if (page.length === 1)
				return [{ id: page[0], nodes: [], activeVersionId: null, settings: {} }];
			throw new Error('Failed');
		});
		const { container } = renderComponent({
			props: {
				skill: {
					...MENTIONING_SKILL,
					instructions: ids.map((id) => `[${id}](n8n://workflow/${id})`).join(' '),
					references: [],
				},
				selectedPath: 'SKILL.md',
			},
		});

		await waitFor(() =>
			expect(container.querySelectorAll('[data-testid="agent-skill-workflow-notes"]')).toHaveLength(
				1,
			),
		);
		expect(searchWorkflows.mock.calls.map(([{ ids: page }]) => page.length)).toEqual([50, 1]);
	});

	it('notes a workflow that is archived or that the request does not return, and warns about it in the agent context', async () => {
		flag.enabled = true;
		searchWorkflows.mockResolvedValue([
			{ id: 'wf1', nodes: [], activeVersionId: null, settings: {}, isArchived: true },
		]);
		const props = { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' };
		const { container } = renderComponent({ props });

		await waitFor(() =>
			expect(container.querySelectorAll('[data-testid="agent-skill-workflow-notes"]')).toHaveLength(
				2,
			),
		);
		const [archivedRow, missingRow] = container.querySelectorAll(
			'[data-testid="agent-skill-workflow-item"]',
		);
		expect(byTestId(archivedRow, 'agent-skill-workflow-notes')).toHaveAttribute(
			'aria-label',
			'This workflow is archived. Restore it, then publish it.',
		);
		expect(byTestId(missingRow, 'agent-skill-workflow-notes')).toHaveAttribute(
			'aria-label',
			"This workflow was deleted or you can't access it. Remove the mention or pick a different workflow.",
		);
		expect(container.querySelector('[data-testid="agent-skill-workflow-warnings"]')).toBeNull();

		const agent = renderComponent({ props: { ...props, agentContext: true } });
		await waitFor(() =>
			expect(
				agent.container.querySelectorAll('[data-testid="agent-skill-workflow-warnings"]'),
			).toHaveLength(2),
		);
	});

	it('notes a workflow outside the project of a project skill in the skills hub only', async () => {
		flag.enabled = true;
		// The disabled trigger still produces an MCP note in the agent context.
		const startNode = { type: EXECUTE_WORKFLOW_TRIGGER_NODE_TYPE, name: 'Start', disabled: true };
		searchWorkflows.mockResolvedValue([
			{
				id: 'wf1',
				nodes: [startNode],
				activeVersionId: 'v1',
				settings: {},
				homeProject: { id: 'p2' },
				sharedWithProjects: [],
			},
			{
				id: 'wf2',
				nodes: [startNode],
				activeVersionId: 'v1',
				settings: {},
				homeProject: { id: 'p2' },
				sharedWithProjects: [{ id: 'p1' }],
			},
		]);
		const props = { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', mentionProjectId: 'p1' };
		const { container } = renderComponent({ props });

		await waitFor(() =>
			expect(container.querySelectorAll('[data-testid="agent-skill-workflow-notes"]')).toHaveLength(
				1,
			),
		);
		const [outsideRow, sharedRow] = container.querySelectorAll(
			'[data-testid="agent-skill-workflow-item"]',
		);
		expect(byTestId(outsideRow, 'agent-skill-workflow-notes')).toHaveAttribute(
			'aria-label',
			"Agents in this skill's project can't use this workflow. Share it with this project and set 'This workflow can be called by' to 'Any workflow'.",
		);
		expect(byTestId(sharedRow, 'agent-skill-workflow-notes')).toBeNull();

		const agent = renderComponent({
			props: { ...props, agentContext: true, availableToMcp: true },
		});
		await waitFor(() =>
			expect(
				agent.container.querySelectorAll('[data-testid="agent-skill-workflow-notes"]'),
			).toHaveLength(2),
		);
		for (const note of agent.container.querySelectorAll(
			'[data-testid="agent-skill-workflow-notes"]',
		)) {
			expect(note.getAttribute('aria-label')).not.toContain("skill's project");
		}
	});

	it('selects the column that the server sorts by, so the server can page workflows with their projects', async () => {
		flag.enabled = true;
		renderComponent({ props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' } });

		await waitFor(() => expect(searchWorkflows).toHaveBeenCalledTimes(1));
		const [{ select, options }] = searchWorkflows.mock.calls[0];
		expect(select).toContain((options.sortBy ?? 'updatedAt').split(':')[0]);
	});

	it('sends no request for notes while the flag is off', () => {
		renderComponent({ props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' } });

		expect(searchWorkflows).not.toHaveBeenCalled();
	});

	it('lists each mentioned workflow once, from SKILL.md and the references', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', mentionProjectId: 'p1' },
		});

		const rows = container.querySelectorAll('[data-testid="agent-skill-workflow-item"]');
		expect([...rows].map((row) => row.textContent?.trim())).toEqual(['Weekly report', 'Archive']);
		expect(byTestId(container, 'picker-stub')).toHaveAttribute('data-ids', 'wf1,wf2');
	});

	it('shows the workflow ID when a mention has no name', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: {
				skill: { ...MENTIONING_SKILL, instructions: 'Run [](n8n://workflow/wf3).', references: [] },
				selectedPath: 'SKILL.md',
			},
		});

		expect(byTestId(container, 'agent-skill-workflow-link')).toHaveTextContent('wf3');
	});

	it('links each listed workflow to its page in a new tab', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' },
		});

		const links = container.querySelectorAll('[data-testid="agent-skill-workflow-link"]');
		expect([...links].map((link) => link.getAttribute('href'))).toEqual([
			'/base/workflow/wf1',
			'/base/workflow/wf2',
		]);
		expect(links[0]).toHaveAttribute('target', '_blank');
		expect(links[0]).toHaveAttribute('rel', 'noopener');
		expect(links[0]).toHaveTextContent('Weekly report');
	});

	it('shows an empty state when the skill mentions no workflow', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: {
				skill: { ...MENTIONING_SKILL, instructions: 'No links', references: [] },
				selectedPath: 'SKILL.md',
				mentionProjectId: 'p1',
			},
		});

		expect(byTestId(container, 'agent-skill-workflows')).toHaveTextContent('No workflows yet');
	});

	it('emits the workflow that the user adds', async () => {
		flag.enabled = true;
		const { container, emitted } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', mentionProjectId: 'p1' },
		});

		await fireEvent.click(byTestId(container, 'picker-stub')!);

		expect(emitted('add-workflow')).toEqual([[{ workflowId: 'wf9', name: 'New flow' }]]);
	});

	it('hides the add button for a read-only skill', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', readOnly: true },
		});

		expect(byTestId(container, 'agent-skill-workflows')).not.toBeNull();
		expect(byTestId(container, 'picker-stub')).toBeNull();
	});

	it('warns about the workflows that the agent project cannot use', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: {
				skill: MENTIONING_SKILL,
				selectedPath: 'SKILL.md',
				readOnly: true,
				outsideProjectWorkflowIds: ['wf2'],
			},
		});

		const warnings = container.querySelectorAll('[data-testid="agent-skill-workflow-warnings"]');
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toHaveAttribute(
			'aria-label',
			'This agent\'s project can\'t use workflow "Archive". Share the workflow with this project and set "This workflow can be called by" to "Any workflow".',
		);
	});

	it('shows no project warning without an agent project', () => {
		flag.enabled = true;
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', readOnly: true },
		});

		expect(byTestId(container, 'agent-skill-workflow-warnings')).toBeNull();
	});

	it('hides the workflows section when the flag is off', () => {
		const { container } = renderComponent({
			props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' },
		});

		expect(byTestId(container, 'agent-skill-workflows')).toBeNull();
	});

	it('marks new and deleted reference files and shows only their lines', () => {
		const { container } = renderComponent({
			props: {
				skill: {
					name: 'Tone',
					description: 'Writing style',
					instructions: 'Be brief.',
					references: [
						{ path: 'references/new.md', content: 'One\nTwo' },
						{ path: 'references/old.md', content: 'Old' },
						{ path: 'references/same.md', content: 'Same\nOther' },
					],
				},
				selectedPath: 'SKILL.md',
				readOnly: true,
				changeCounts: {
					'SKILL.md': { added: 0, removed: 0 },
					'references/new.md': { added: 2, removed: 0, status: 'added' },
					'references/old.md': { added: 0, removed: 1, status: 'removed' },
					'references/same.md': { added: 1, removed: 1 },
				},
			},
		});

		const newRow = byTestId(container, 'agent-skill-reference-nav-item-references-new-md');
		const oldRow = byTestId(container, 'agent-skill-reference-nav-item-references-old-md');
		const sameRow = byTestId(container, 'agent-skill-reference-nav-item-references-same-md');

		expect(
			byTestId(container, 'agent-skill-reference-nav-item-references-new-md-added'),
		).not.toBeNull();
		expect(
			byTestId(container, 'agent-skill-reference-nav-item-references-old-md-removed'),
		).not.toBeNull();
		// The icon is hidden from screen readers, so the row's name says the status.
		expect(newRow).toHaveAttribute('aria-label', 'references/new.md, New file');
		expect(oldRow).toHaveAttribute('aria-label', 'references/old.md, Deleted file');
		expect(sameRow).toHaveAttribute('aria-label', 'references/same.md');
		// A new file has no removed lines, and a deleted file has no added lines.
		expect(newRow).toHaveTextContent('+2');
		expect(newRow).not.toHaveTextContent('−0');
		expect(oldRow).toHaveTextContent('−1');
		expect(oldRow).not.toHaveTextContent('+0');
		expect(sameRow).toHaveTextContent('−1+1');
		expect(
			byTestId(container, 'agent-skill-reference-nav-item-references-same-md-added'),
		).toBeNull();
	});

	describe('sections', () => {
		const skill = {
			...MENTIONING_SKILL,
			references: [{ path: 'references/steps.md', content: '' }],
		};

		it('hides the references when the user closes the section, and shows them again', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			const toggle = byTestId(view.container, 'agent-skill-folder-toggle-references')!;
			expect(toggle).toHaveAttribute('aria-expanded', 'true');

			await fireEvent.click(toggle);

			expect(toggle).toHaveAttribute('aria-expanded', 'false');
			expect(view.queryByRole('option', { name: 'references/steps.md' })).toBeNull();
			// SKILL.md is not in a section, so it stays.
			expect(view.getByRole('option', { name: 'SKILL.md' })).toBeInTheDocument();

			await fireEvent.click(toggle);

			expect(view.getByRole('option', { name: 'references/steps.md' })).toBeInTheDocument();
		});

		it('opens a closed section when a reference opens from outside the list', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			await fireEvent.click(byTestId(view.container, 'agent-skill-folder-toggle-references')!);

			await view.rerender({ skill, selectedPath: 'references/steps.md' });

			expect(view.getByRole('option', { name: 'references/steps.md' })).toBeInTheDocument();
		});

		it('opens a closed section when a reference blocks a save', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			await fireEvent.click(byTestId(view.container, 'agent-skill-folder-toggle-references')!);

			await view.rerender({
				skill,
				selectedPath: 'SKILL.md',
				invalidPaths: ['references/steps.md'],
			});

			expect(view.getByRole('option', { name: /references\/steps\.md/ })).toBeInTheDocument();
		});

		it('opens a closed section when the user adds a reference', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			const toggle = byTestId(view.container, 'agent-skill-folder-toggle-references')!;
			await fireEvent.click(toggle);

			await fireEvent.click(byTestId(view.container, 'agent-skill-add-reference')!);

			expect(view.emitted('add-reference')).toHaveLength(1);
			expect(toggle).toHaveAttribute('aria-expanded', 'true');
		});

		it('hides the workflows when the user closes their section', async () => {
			flag.enabled = true;
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			expect(byTestId(view.container, 'agent-skill-workflow-item')).not.toBeNull();

			await fireEvent.click(byTestId(view.container, 'agent-skill-workflows-toggle')!);

			expect(byTestId(view.container, 'agent-skill-workflow-item')).toBeNull();
			expect(view.getByRole('option', { name: 'references/steps.md' })).toBeInTheDocument();
		});
	});

	it('names the sidebar, and uses a plain block with no sidebar when stacked', async () => {
		const view = renderComponent({ props: { skill: MENTIONING_SKILL, selectedPath: 'SKILL.md' } });
		expect(view.getByRole('complementary', { name: 'Skill files' })).toBeInTheDocument();

		await view.rerender({ skill: MENTIONING_SKILL, selectedPath: 'SKILL.md', stacked: true });

		expect(view.queryByRole('complementary')).toBeNull();
		expect(view.getByRole('option', { name: 'SKILL.md' })).toBeInTheDocument();
	});

	describe('folders', () => {
		const skill = {
			...MENTIONING_SKILL,
			references: [
				{ path: 'README.md', content: '' },
				{ path: 'assets/logo.png', content: 'AP8=', isBinary: true as const },
				{ path: 'openapi/example.yaml', content: '' },
				{ path: 'references/guides/tone.md', content: '' },
				{ path: 'references/steps.md', content: '' },
				{ path: 'scripts/run.py', content: '' },
			],
		};

		it('puts each folder in its own section, so no row repeats its folder', () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			const section = (folder: string) => byTestId(view.container, `agent-skill-folder-${folder}`)!;

			expect(section('references')).toHaveTextContent('steps.md');
			expect(section('references')).not.toHaveTextContent('references/');
			expect(section('scripts')).toHaveTextContent('run.py');
			expect(section('scripts')).not.toHaveTextContent('scripts/');
			expect(section('assets')).toHaveTextContent('logo.png');
			expect(section('assets')).not.toHaveTextContent('assets/');
			// A folder inside a section keeps its name, so two files stay different.
			expect(section('references')).toHaveTextContent('guides/tone.md');
			// The full path is still the accessible name of a row.
			expect(view.getByRole('option', { name: 'scripts/run.py' })).toBeInTheDocument();
		});

		it('names the usual folders and uses the folder name for another folder', () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			const title = (folder: string) =>
				byTestId(view.container, `agent-skill-folder-toggle-${folder}`)?.textContent?.trim();

			expect(title('references')).toBe('References');
			expect(title('scripts')).toBe('Scripts');
			expect(title('assets')).toBe('Assets');
			expect(title('openapi')).toBe('openapi');
		});

		it('uses the folder name for a folder that has the name of an object property', () => {
			const view = renderComponent({
				props: {
					skill: { ...MENTIONING_SKILL, references: [{ path: 'constructor/a.md', content: '' }] },
					selectedPath: 'SKILL.md',
				},
			});

			expect(
				byTestId(view.container, 'agent-skill-folder-toggle-constructor')?.textContent?.trim(),
			).toBe('constructor');
		});

		it('keeps the workflows open when the user closes a folder with the name ":workflows"', async () => {
			flag.enabled = true;
			const view = renderComponent({
				props: {
					skill: {
						...MENTIONING_SKILL,
						references: [...MENTIONING_SKILL.references, { path: ':workflows/a.md', content: '' }],
					},
					selectedPath: 'SKILL.md',
				},
			});

			await fireEvent.click(byTestId(view.container, 'agent-skill-folder-toggle-:workflows')!);

			expect(view.queryByRole('option', { name: ':workflows/a.md' })).toBeNull();
			expect(byTestId(view.container, 'agent-skill-workflow-item')).not.toBeNull();
		});

		it('lists References first, then the other folders in alphabetical order', () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });

			const folders = [
				...view.container.querySelectorAll('[data-testid^="agent-skill-folder-toggle-"]'),
			].map((toggle) => toggle.getAttribute('data-testid')?.replace(/^.*toggle-/, ''));
			expect(folders).toEqual(['references', 'assets', 'openapi', 'scripts']);
		});

		it('keeps a file with no folder beside SKILL.md, outside the sections', () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });

			const readme = view.getByRole('option', { name: 'README.md' });
			expect(readme.closest('[data-testid^="agent-skill-folder-"]')).toBeNull();
		});

		it('shows no section for a folder with no files, but always shows References', () => {
			const view = renderComponent({
				props: { skill: { ...MENTIONING_SKILL, references: [] }, selectedPath: 'SKILL.md' },
			});

			expect(byTestId(view.container, 'agent-skill-folder-toggle-references')).not.toBeNull();
			expect(byTestId(view.container, 'agent-skill-folder-references')).toHaveTextContent(
				'No references yet',
			);
			expect(byTestId(view.container, 'agent-skill-folder-toggle-scripts')).toBeNull();
			expect(byTestId(view.container, 'agent-skill-folder-toggle-assets')).toBeNull();
		});

		it('closes one folder and keeps the others open', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });

			await fireEvent.click(byTestId(view.container, 'agent-skill-folder-toggle-scripts')!);

			expect(view.queryByRole('option', { name: 'scripts/run.py' })).toBeNull();
			expect(view.getByRole('option', { name: 'references/steps.md' })).toBeInTheDocument();
			expect(view.getByRole('option', { name: 'assets/logo.png' })).toBeInTheDocument();
		});

		it('opens the closed folder of a file that opens from outside the list', async () => {
			const view = renderComponent({ props: { skill, selectedPath: 'SKILL.md' } });
			await fireEvent.click(byTestId(view.container, 'agent-skill-folder-toggle-scripts')!);

			await view.rerender({ skill, selectedPath: 'scripts/run.py' });

			expect(view.getByRole('option', { name: 'scripts/run.py' })).toBeInTheDocument();
		});
	});

	it('selects a file from its row and removes a reference without selecting it', async () => {
		const view = renderComponent({
			props: {
				skill: { ...MENTIONING_SKILL, references: [{ path: 'references/steps.md', content: '' }] },
				selectedPath: 'SKILL.md',
			},
		});

		await fireEvent.click(view.getByRole('option', { name: 'references/steps.md' }));
		expect(view.emitted('select')).toEqual([['references/steps.md']]);

		await fireEvent.click(
			byTestId(view.container, 'agent-skill-reference-nav-item-references-steps-md-remove')!,
		);
		expect(view.emitted('remove-reference')).toEqual([['references/steps.md']]);
		expect(view.emitted('select')).toHaveLength(1);
	});

	it('marks changed binary files in the file list without a line count', () => {
		const path = 'assets/logo.png';
		const skill = {
			name: 'Tone',
			description: 'Writing style',
			instructions: 'Be brief.',
			references: [{ path, content: 'AP8=', isBinary: true as const }],
		};
		const previous = { ...skill, references: [{ ...skill.references[0], content: 'AAE=' }] };
		const view = renderComponent({
			props: {
				skill,
				selectedPath: path,
				readOnly: true,
				changeCounts: countsByFile(diffSkills(previous, skill)),
			},
		});

		const item = view.getByRole('option', { name: 'assets/logo.png, Modified file' });
		expect(byTestId(item, 'agent-skill-reference-nav-item-assets-logo-png-modified')).toBeVisible();
		expect(byTestId(item, 'skill-diff-count')).toBeNull();
	});
});
