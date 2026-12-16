import { createTestingPinia } from '@pinia/testing';
import { configure, within } from '@testing-library/vue';
import userEvent from '@testing-library/user-event';
import type { SkillVersionNote, SkillVersionSummary } from '@n8n/api-types';

import { createComponentRenderer } from '@/__tests__/render';

import SkillVersionTimeline from './SkillVersionTimeline.vue';

/** Lists the menu items as buttons, so a test can read and pick them. */
const actionDropdownStub = {
	props: ['items'],
	emits: ['select'],
	template: `<span data-testid="version-menu">
		<button v-for="item in items" :key="item.id" :data-testid="'version-menu-' + item.id" @click="$emit('select', item.id)">{{ item.label }}</button>
	</span>`,
};

configure({ testIdAttribute: 'data-testid' });

const renderTimeline = createComponentRenderer(SkillVersionTimeline, {
	global: { stubs: { N8nActionDropdown: actionDropdownStub, ActionDropdown: actionDropdownStub } },
});

function version(n: number, versionNote: SkillVersionNote | null = null): SkillVersionSummary {
	return {
		id: `v${n}`,
		version: n,
		createdAt: '2026-11-01T10:00:00.000Z',
		createdBy: null,
		versionNote,
	};
}

const versions = [version(3), version(2), version(1)];

function render(props: Partial<InstanceType<typeof SkillVersionTimeline>['$props']> = {}) {
	return renderTimeline({
		props: { versions, shownVersion: 3, canRestore: true, ...props },
		pinia: createTestingPinia(),
	});
}

/** The row of a version in the design-system list. Its id is the version number. */
function row(container: Element, n: number): HTMLElement {
	const element = container.querySelector<HTMLElement>(
		`[data-test-id="version-history-item"][data-version-id="${n}"]`,
	);
	if (!element) throw new Error(`No row for version ${n}`);
	return element;
}

const compareOf = (element: HTMLElement) =>
	element.querySelector<HTMLElement>('[data-test-id="version-history-compare"]');
const statusOf = (element: HTMLElement) =>
	element.querySelector('[data-test-id="version-history-status"]')?.getAttribute('data-status');

describe('SkillVersionTimeline', () => {
	it('marks the latest version and names the author and the time of each version', () => {
		const { container } = render();

		expect(row(container, 3)).toHaveTextContent('v3');
		expect(row(container, 3)).toHaveTextContent('Latest');
		expect(row(container, 3)).toHaveTextContent('Unknown user');
		expect(statusOf(row(container, 3))).toBe('latest');
		expect(row(container, 2)).not.toHaveTextContent('Latest');
		expect(statusOf(row(container, 2))).toBe('default');
	});

	it('notes an imported version in its row', () => {
		const importedVersion = version(2, { system: { type: 'imported' } });
		const { container } = render({ versions: [version(3), importedVersion] });

		expect(row(container, 2)).toHaveTextContent('Imported');
		expect(row(container, 3)).not.toHaveTextContent('Imported');
	});

	it('notes a preservation copy after another version becomes latest', () => {
		const preserved = version(9, {
			user: 'Reviewed the wording.',
			system: { type: 'import-kept-current', previousVersion: 7 },
		});
		const { container, queryByText } = render({
			versions: [version(10), preserved],
			shownVersion: 10,
			canRestore: false,
		});

		expect(row(container, 9)).toHaveTextContent('Copied from v7 during import');
		expect(row(container, 9)).not.toHaveTextContent('Latest');
		expect(row(container, 10)).toHaveTextContent('Latest');
		expect(queryByText('Reviewed the wording.')).not.toBeInTheDocument();
	});

	it.each<SkillVersionNote | null>([null, {}, { user: 'Imported' }])(
		'shows no automatic explanation for a version with note %j',
		(versionNote) => {
			const { container, queryByText } = render({ versions: [version(1, versionNote)] });

			expect(row(container, 1)).toHaveTextContent('v1');
			expect(queryByText(/Imported/)).not.toBeInTheDocument();
			expect(queryByText(/Copied from/)).not.toBeInTheDocument();
		},
	);

	it('marks the version of the published agent and the version a pinned draft uses', () => {
		const { container } = render({
			agent: { name: 'Support', draft: 1, published: 2, pinned: true },
			shownVersion: 1,
		});

		expect(row(container, 2)).toHaveTextContent('In published agent');
		expect(statusOf(row(container, 2))).toBe('published');
		expect(row(container, 1)).toHaveTextContent('In agent draft');
		expect(row(container, 3)).not.toHaveTextContent('In agent draft');
	});

	it('marks the draft of a pinned agent also when the draft is the latest version', () => {
		const { container } = render({
			agent: { name: 'Support', draft: 3, published: null, pinned: true },
		});

		expect(row(container, 3)).toHaveTextContent('Latest');
		expect(row(container, 3)).toHaveTextContent('In agent draft');
		expect(statusOf(row(container, 3))).toBe('latest');
	});

	it('does not mark the draft of an agent that follows the latest version', () => {
		const { container } = render({
			agent: { name: 'Support', draft: 3, published: null, pinned: false },
		});

		expect(row(container, 3)).not.toHaveTextContent('In agent draft');
		expect(container).not.toHaveTextContent('In published agent');
	});

	it('has no "Open version" item in the menu of a version', () => {
		const { container } = render({
			agent: { name: 'Support', draft: 3, published: null, pinned: false },
		});

		const menu = within(row(container, 2));
		expect(menu.queryByTestId('version-menu-open')).not.toBeInTheDocument();
		expect(menu.getByTestId('version-menu-use')).toBeInTheDocument();
		expect(menu.getByTestId('version-menu-restore')).toBeInTheDocument();
	});

	it.each([
		{ context: 'Settings, latest version', props: {}, version: 3 },
		{
			context: 'the agent builder, the latest version that the draft runs',
			props: { agent: { name: 'Support', draft: 3, published: null, pinned: false } },
			version: 3,
		},
		{ context: 'a user who cannot restore', props: { canRestore: false }, version: 2 },
	])('shows no menu for a version that has no items: $context', ({ props, version: n }) => {
		const { container } = render(props);

		expect(within(row(container, n)).queryByTestId('version-menu')).not.toBeInTheDocument();
	});

	it('uses or restores a version from its menu', async () => {
		const { container, emitted } = render({
			agent: { name: 'Support', draft: 3, published: null, pinned: false },
		});

		await userEvent.click(within(row(container, 2)).getByTestId('version-menu-use'));
		await userEvent.click(within(row(container, 1)).getByTestId('version-menu-restore'));

		expect(emitted('use')).toEqual([[2]]);
		expect(emitted('restore')).toEqual([[1]]);
		// A choice in the menu does not open the version.
		expect(emitted('open')).toBeUndefined();
	});

	it('opens a version on a click of its row', async () => {
		const { container, emitted } = render();

		await userEvent.click(row(container, 2));

		expect(emitted('open')).toEqual([[2]]);
	});

	it('offers no compare for the shown version, and compares another version with it', async () => {
		const { container, emitted } = render({ shownVersion: 2 });

		expect(compareOf(row(container, 2))).toBeNull();

		await userEvent.click(compareOf(row(container, 1))!);

		expect(emitted('compare')).toEqual([[1]]);
		expect(emitted('open')).toBeUndefined();
	});

	it('lets the agent follow the latest version or pin its draft with the switch', async () => {
		const { getByTestId, emitted, rerender } = render({
			agent: { name: 'Support', draft: 2, published: null, pinned: true },
			shownVersion: 2,
		});

		await userEvent.click(getByTestId('skill-version-use-latest'));
		expect(emitted('useLatest')).toHaveLength(1);

		await rerender({ agent: { name: 'Support', draft: 3, published: null, pinned: false } });
		await userEvent.click(getByTestId('skill-version-use-latest'));
		expect(emitted('use')).toEqual([[3]]);
	});
});
