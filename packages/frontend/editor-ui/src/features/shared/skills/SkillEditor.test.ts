import { fireEvent } from '@testing-library/vue';
import { defineComponent } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';
import type { AgentSkill } from '@/features/agents/types';

import SkillEditor from './SkillEditor.vue';

const FileNavStub = defineComponent({
	name: 'AgentSkillFileNav',
	props: ['skill', 'selectedPath', 'readOnly', 'changeCounts', 'invalidPaths'],
	emits: ['select', 'add-reference', 'remove-reference', 'add-workflow'],
	template: `<div data-testid="nav" :data-read-only="String(readOnly)">
		<button data-testid="add-reference" @click="$emit('add-reference')" />
		<button data-testid="remove-reference" @click="$emit('remove-reference', 'references/a.md')" />
		<button data-testid="add-workflow" @click="$emit('add-workflow', { workflowId: 'wf1', name: 'Report' })" />
	</div>`,
});

const ViewerStub = defineComponent({
	name: 'AgentSkillViewer',
	methods: { scrollToWorkflowMention: vi.fn() },
	props: ['skill', 'selectedPath', 'readOnly', 'disabled'],
	emits: ['update:skill', 'update:valid', 'select:path'],
	template: `<div data-testid="viewer" :data-read-only="String(readOnly)">
		<slot name="fields-start" />
		<button data-testid="edit-description" @click="$emit('update:skill', { description: 'New text' })" />
	</div>`,
});

const DiffStub = defineComponent({
	name: 'SkillVersionDiff',
	props: ['sections', 'selectedPath'],
	template: '<div data-testid="diff" />',
});

const renderComponent = createComponentRenderer(SkillEditor, {
	global: {
		stubs: {
			AgentSkillFileNav: FileNavStub,
			AgentSkillViewer: ViewerStub,
			SkillVersionDiff: DiffStub,
		},
	},
});

const SKILL: AgentSkill = {
	name: 'Report',
	description: 'Send the report',
	instructions: 'Run it.',
	references: [{ path: 'references/a.md', content: 'A' }],
};

// The editor uses `data-testid`, which the shared test setup does not query.
const byTestId = (root: Element, id: string) => root.querySelector(`[data-testid="${id}"]`);

function lastSkill(emitted: Record<string, unknown[][]>) {
	const events = emitted['update:skill'];
	return events[events.length - 1][0] as AgentSkill;
}

describe('SkillEditor', () => {
	it('adds a reference with a free path and opens it', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md' },
		});

		await fireEvent.click(byTestId(container, 'add-reference')!);

		expect(lastSkill(emitted()).references?.map(({ path }) => path)).toEqual([
			'references/a.md',
			'references/reference.md',
		]);
		expect(emitted()['update:selectedPath']).toEqual([['references/reference.md']]);
	});

	it('opens SKILL.md when the user removes the open reference', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'references/a.md' },
		});

		await fireEvent.click(byTestId(container, 'remove-reference')!);

		expect(lastSkill(emitted()).references).toEqual([]);
		expect(emitted()['update:selectedPath']).toEqual([['SKILL.md']]);
	});

	it('adds a workflow to the open Markdown reference', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'references/a.md' },
		});

		await fireEvent.click(byTestId(container, 'add-workflow')!);

		const skill = lastSkill(emitted());
		expect(skill.references?.[0].content).toBe('A\n\n[Report](n8n://workflow/wf1)');
		expect(skill.instructions).toBe('Run it.');
	});

	it('adds a workflow to the end of SKILL.md when no Markdown reference is open', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md' },
		});

		await fireEvent.click(byTestId(container, 'add-workflow')!);

		expect(lastSkill(emitted()).instructions).toBe('Run it.\n\n[Report](n8n://workflow/wf1)');
	});

	it('adds a workflow to the end of SKILL.md when a binary file is open', async () => {
		const skill: AgentSkill = {
			...SKILL,
			references: [{ path: 'references/notes.md', content: 'AP8=', isBinary: true }],
		};
		const { container, emitted } = renderComponent({
			props: { skill, selectedPath: 'references/notes.md' },
		});

		await fireEvent.click(byTestId(container, 'add-workflow')!);

		const next = lastSkill(emitted());
		expect(next.instructions).toBe('Run it.\n\n[Report](n8n://workflow/wf1)');
		expect(next.references?.[0].content).toBe('AP8=');
		expect(emitted()['update:selectedPath']).toEqual([['SKILL.md']]);
	});

	it('sends the whole skill when the viewer changes a field', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md' },
		});

		await fireEvent.click(byTestId(container, 'edit-description')!);

		expect(lastSkill(emitted())).toMatchObject({ ...SKILL, description: 'New text' });
	});

	it('sends no change and locks the files of a read-only skill', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md', readOnly: true },
		});

		await fireEvent.click(byTestId(container, 'edit-description')!);
		await fireEvent.click(byTestId(container, 'add-reference')!);

		expect(emitted()['update:skill']).toBeUndefined();
		expect(byTestId(container, 'nav')).toHaveAttribute('data-read-only', 'true');
	});

	it('locks the files and the name while the editor is disabled', async () => {
		const { container, emitted } = renderComponent({
			props: { skill: SKILL, selectedPath: 'references/a.md', disabled: true },
		});

		await fireEvent.click(byTestId(container, 'add-reference')!);
		await fireEvent.click(byTestId(container, 'remove-reference')!);

		expect(emitted()['update:skill']).toBeUndefined();
		expect(emitted()['update:selectedPath']).toBeUndefined();
		expect(byTestId(container, 'nav')).toHaveAttribute('data-read-only', 'true');
		expect(byTestId(container, 'agent-skill-name-input')?.querySelector('input')).toBeDisabled();
	});

	it('disables the name of a skill that cannot change, such as an older version', () => {
		const { container } = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md', readOnly: true },
		});

		expect(byTestId(container, 'agent-skill-name-input')?.querySelector('input')).toBeDisabled();
	});

	it('shows the name field in edit mode only', () => {
		const edit = renderComponent({ props: { skill: SKILL, selectedPath: 'SKILL.md' } });
		expect(byTestId(edit.container, 'agent-skill-name-input')).not.toBeNull();
		edit.unmount();

		const view = renderComponent({
			props: { skill: SKILL, selectedPath: 'SKILL.md', mode: 'view' },
		});
		expect(byTestId(view.container, 'agent-skill-name-input')).toBeNull();
		expect(byTestId(view.container, 'viewer')).toHaveAttribute('data-read-only', 'true');
		expect(byTestId(view.container, 'nav')).toHaveAttribute('data-read-only', 'true');
	});

	it('shows the diff in place of the viewer in compare mode', () => {
		const { container } = renderComponent({
			props: {
				skill: SKILL,
				selectedPath: 'SKILL.md',
				mode: 'view',
				diff: { sections: [], counts: {} },
			},
		});

		expect(byTestId(container, 'diff')).not.toBeNull();
		expect(byTestId(container, 'viewer')).toBeNull();
	});
});
