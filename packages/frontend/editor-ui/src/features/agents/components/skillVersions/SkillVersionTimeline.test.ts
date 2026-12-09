import { createTestingPinia } from '@pinia/testing';
import { configure, waitFor, within } from '@testing-library/vue';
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
	} as SkillVersionSummary;
}

const versions = [version(3), version(2), version(1)];

function render(props: Partial<InstanceType<typeof SkillVersionTimeline>['$props']> = {}) {
	return renderTimeline({
		props: { versions, shownVersion: 3, canRestore: true, ...props },
		pinia: createTestingPinia(),
	});
}

describe('SkillVersionTimeline', () => {
	it('explains an imported version on hover', async () => {
		const importedVersion = version(2, { system: { type: 'imported' } });
		const { getByText } = render({ versions: [version(3), importedVersion] });
		const label = getByText('Imported');

		await userEvent.hover(label);

		await waitFor(() =>
			expect(label).toHaveAccessibleDescription('This version was added during a package import.'),
		);
	});

	it('explains a preservation copy on keyboard focus after another version becomes latest', async () => {
		const preserved = version(9, {
			user: 'Reviewed the wording.',
			system: { type: 'import-kept-current', previousVersion: 7 },
		});
		const { getByText, getByTestId, queryByText } = render({
			versions: [version(10), preserved],
			shownVersion: 10,
			canRestore: false,
		});
		const label = getByText('Copied from v7 during import');

		await userEvent.tab();

		expect(label).toHaveFocus();
		await waitFor(() =>
			expect(label).toHaveAccessibleDescription(
				'This copy kept the current content in place while the import added older versions.',
			),
		);
		expect(
			within(getByTestId('skill-version-row-9')).queryByText(/Latest/),
		).not.toBeInTheDocument();
		expect(within(getByTestId('skill-version-row-10')).getByText(/Latest/)).toBeVisible();
		expect(queryByText('Reviewed the wording.')).not.toBeInTheDocument();
	});

	it.each<SkillVersionNote | null>([null, {}, { user: 'Imported' }])(
		'shows no automatic explanation for a version with note %j',
		(versionNote) => {
			const { queryByText, getByText } = render({ versions: [version(1, versionNote)] });

			expect(getByText('v1')).toBeVisible();
			expect(queryByText('Imported')).not.toBeInTheDocument();
			expect(queryByText(/Copied from/)).not.toBeInTheDocument();
		},
	);

	it('has no "Open version" item in the menu of a version', () => {
		const { getByTestId } = render({
			agent: { name: 'Support', draft: 3, published: null, pinned: false },
		});

		const menu = getByTestId('skill-version-actions-2');
		expect(menu.querySelector('[data-testid="version-menu-open"]')).toBeNull();
		expect(menu.querySelector('[data-testid="version-menu-use"]')).not.toBeNull();
		expect(menu.querySelector('[data-testid="version-menu-restore"]')).not.toBeNull();
	});

	it.each([
		{ context: 'Settings, latest version', props: {}, row: 3 },
		{
			context: 'the agent builder, the latest version that the draft runs',
			props: { agent: { name: 'Support', draft: 3, published: null, pinned: false } },
			row: 3,
		},
		{ context: 'a user who cannot restore', props: { canRestore: false }, row: 2 },
	])('hides the menu of a version that has no items: $context', ({ props, row }) => {
		const { getByTestId } = render(props);

		const menu = getByTestId(`skill-version-actions-${row}`);
		expect(menu.querySelector('[data-testid^="version-menu-"]')).toBeNull();
		expect(menu).toBeDisabled();
		expect(menu).toHaveAttribute('aria-hidden', 'true');
	});

	it('opens a version on a click of its row', async () => {
		const { getByTestId, emitted } = render();

		await userEvent.click(getByTestId('skill-version-row-2'));

		expect(emitted('open')).toEqual([[2]]);
	});

	it('keeps the compare button in place for the shown version, so the row keeps its size', async () => {
		const { getByTestId, emitted } = render({ shownVersion: 2 });

		const compare = getByTestId('skill-version-compare-2');
		expect(compare).toBeDisabled();
		expect(compare).toHaveAttribute('aria-hidden', 'true');
		await userEvent.click(compare);
		expect(emitted('compare')).toBeUndefined();

		await userEvent.click(getByTestId('skill-version-compare-1'));
		expect(emitted('compare')).toEqual([[1]]);
	});
});
