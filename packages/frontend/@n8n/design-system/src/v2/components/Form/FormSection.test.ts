import { render } from '@testing-library/vue';

import FormSection from './FormSection.vue';

describe('v2/components/FormSection', () => {
	it('should render a group named by the title', () => {
		const { getByRole } = render(FormSection, { props: { title: 'General' } });
		const section = getByRole('group', { name: 'General' });
		expect(section.tagName).toBe('SECTION');
		expect(getByRole('heading', { level: 3, name: 'General' })).toBeInTheDocument();
	});

	it('should describe the group with the description', () => {
		const { getByRole } = render(FormSection, {
			props: { title: 'General', description: 'Basic details' },
		});
		expect(getByRole('group')).toHaveAccessibleDescription('Basic details');
	});

	it('should not render a description when it is not set', () => {
		const { getByRole } = render(FormSection, { props: { title: 'General' } });
		expect(getByRole('group')).not.toHaveAttribute('aria-describedby');
	});

	it('should keep the name and description when the header is visually hidden', () => {
		const { getByRole, getByText } = render(FormSection, {
			props: {
				title: 'General',
				description: 'Basic details',
				headerVisibility: 'visually-hidden',
			},
		});
		const section = getByRole('group', { name: 'General' });
		expect(section).toHaveAccessibleDescription('Basic details');
		expect(section.querySelector('span h3, span p')).toBeNull();
		const heading = getByRole('heading', { level: 3, name: 'General' });
		expect(heading.closest('[aria-hidden="true"]')).toBeNull();
		expect(getByText('Basic details').closest('[aria-hidden="true"]')).toBeNull();
	});

	it('should render the fields', () => {
		const { getByRole } = render(FormSection, {
			props: { title: 'General' },
			slots: { default: '<input aria-label="Name" />' },
		});
		expect(getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
	});
});
