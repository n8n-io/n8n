import { render } from '@testing-library/vue';

import Form from './Form.vue';
import FormField from './FormField.vue';
import FormSection from './FormSection.vue';

describe('v2/components/Form', () => {
	it('should render sections and fields', () => {
		const { getByRole } = render({
			components: { Form, FormSection, FormField },
			template: `
				<Form>
					<FormSection title="General">
						<FormField label="Name" v-slot="{ controlProps }"><input v-bind="controlProps" /></FormField>
					</FormSection>
					<FormSection title="Advanced">
						<FormField label="Timeout" v-slot="{ controlProps }"><input v-bind="controlProps" /></FormField>
					</FormSection>
				</Form>
			`,
		});

		const general = getByRole('group', { name: 'General' });
		const advanced = getByRole('group', { name: 'Advanced' });
		expect(general).toHaveAttribute('data-form-section');
		expect(advanced).toHaveAttribute('data-form-section');
		expect(general).toContainElement(getByRole('textbox', { name: 'Name' }));
		expect(advanced).toContainElement(getByRole('textbox', { name: 'Timeout' }));
	});

	it('should render fields without sections', () => {
		const { getByRole } = render({
			components: { Form, FormField },
			template: `
				<Form>
					<FormField label="Name" v-slot="{ controlProps }"><input v-bind="controlProps" /></FormField>
				</Form>
			`,
		});
		expect(getByRole('textbox', { name: 'Name' })).toBeInTheDocument();
	});
});
