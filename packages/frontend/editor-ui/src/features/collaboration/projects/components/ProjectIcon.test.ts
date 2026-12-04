import { createComponentRenderer } from '@/__tests__/render';
import ProjectIcon from './ProjectIcon.vue';

const renderComponent = createComponentRenderer(ProjectIcon, {
	global: {
		stubs: {
			N8nIcon: {
				props: ['icon', 'color'],
				template: '<span data-test-id="project-icon" :data-color="color" />',
			},
		},
	},
});

describe('ProjectIcon', () => {
	it('draws a colored icon in its color', () => {
		const { getByTestId } = renderComponent({
			props: { icon: { type: 'icon', value: 'layers', color: '--node--icon--color--blue' } },
		});

		expect(getByTestId('project-icon')).toHaveAttribute('data-color', '--node--icon--color--blue');
	});

	it.each([
		{ case: 'no color', color: undefined },
		{ case: 'the old default gray', color: '--node--icon--color--neutral' },
	])('draws an icon with $case in the default color', ({ color }) => {
		const { getByTestId } = renderComponent({
			props: { icon: { type: 'icon', value: 'layers', color }, color: 'text-dark' },
		});

		expect(getByTestId('project-icon')).toHaveAttribute('data-color', 'text-dark');
	});
});
