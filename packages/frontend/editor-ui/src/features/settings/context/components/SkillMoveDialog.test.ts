import type { SkillUsedBy } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/vue';

import { createComponentRenderer } from '@/__tests__/render';
import { clickDropdownItem, getDropdownItems } from '@/__tests__/utils';

import SkillMoveDialog from './SkillMoveDialog.vue';

vi.mock('@n8n/design-system', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@n8n/design-system')>();
	return {
		...actual,
		N8nDialog: { props: ['open'], template: '<div v-if="open" role="dialog"><slot /></div>' },
		N8nDialogHeader: { template: '<div><slot /></div>' },
		N8nDialogTitle: { template: '<div><slot /></div>' },
		N8nDialogDescription: { template: '<div><slot /></div>' },
	};
});

const scopeOptions = [
	{ value: 'project:p1', label: 'Marketing', icon: 'layers' as const, target: { projectId: 'p1' } },
	{
		value: 'project:p2',
		label: 'Personal project',
		icon: 'user' as const,
		target: { projectId: 'p2' },
	},
	{ value: 'instance', label: 'Global', icon: 'globe' as const, target: { projectId: null } },
];

const usedBy: SkillUsedBy = {
	drafts: [
		{ agentId: 'a1', agentName: 'FirstClassDarwin', projectId: 'p1', version: 1, pinned: false },
	],
	pins: [],
	hiddenAgents: 0,
};

const render = createComponentRenderer(SkillMoveDialog, {
	props: { open: true, name: 'Support tone', currentScope: 'Marketing', scopeOptions },
});

function setup(overrides: Record<string, unknown> = {}) {
	const pinia = createTestingPinia();
	return render({ pinia, props: { ...overrides } });
}

async function select(view: ReturnType<typeof setup>, label: string) {
	const picker = view.getByTestId('project-sharing-select');
	await userEvent.click(picker);
	const items = await getDropdownItems(picker);
	const item = [...items].find((el) => el.querySelector('p')?.textContent?.trim() === label);
	expect(item).toBeDefined();
	await clickDropdownItem(item as Element);
}

it('names the skill and its current scope in the message', () => {
	const view = setup();
	expect(view.getByTestId('skill-move-dialog')).toHaveTextContent(
		'"Support tone" is currently in Marketing.',
	);
});

it('asks for a destination before Move and emits the picked scope', async () => {
	const view = setup();
	const submit = view.getByTestId('skill-move-submit');
	expect(submit).toBeDisabled();
	await select(view, 'Global');
	expect(submit).toBeEnabled();
	await userEvent.click(submit);
	expect(view.emitted('confirm')).toEqual([['instance']]);
});

it('blocks a move that drops an agent and allows a move to Global', async () => {
	const view = setup({ usedBy });
	await select(view, 'Personal project');
	// The agent that uses the skill sits in Marketing, so the move would drop it.
	expect(view.getByTestId('skill-move-warning')).toBeVisible();
	expect(view.getByTestId('skill-move-submit')).toBeDisabled();
	await select(view, 'Global');
	expect(view.queryByTestId('skill-move-warning')).not.toBeInTheDocument();
	expect(view.getByTestId('skill-move-submit')).toBeEnabled();
});

it('lets the agent that asks for the move keep the skill', async () => {
	const view = setup({ usedBy, keepAgentId: 'a1' });
	await select(view, 'Personal project');
	expect(view.queryByTestId('skill-move-warning')).not.toBeInTheDocument();
	expect(view.getByTestId('skill-move-submit')).toBeEnabled();
});

it('blocks a destination that the caller blocks and shows why', async () => {
	const view = setup({
		blockedReasons: new Map([['instance', 'This skill mentions a workflow.']]),
	});
	await select(view, 'Global');
	expect(view.getByTestId('skill-move-blocked')).toHaveTextContent(
		'This skill mentions a workflow.',
	);
	expect(view.getByTestId('skill-move-submit')).toBeDisabled();
});

it('offers no Move and explains when there is no destination', () => {
	const view = setup({ scopeOptions: [] });
	expect(
		view.getByText(
			'No other destinations are available. Ask an administrator for permission to create skills in another scope.',
		),
	).toBeVisible();
	expect(view.getByTestId('skill-move-submit')).toBeDisabled();
});

it('closes on Cancel without moving', async () => {
	const view = setup();
	await fireEvent.click(view.getByText('Cancel'));
	expect(view.emitted('update:open')).toEqual([[false]]);
	expect(view.emitted('confirm')).toBeUndefined();
});
