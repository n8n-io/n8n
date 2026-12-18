import type { StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import Form from './Form.vue';
import FormField from './FormField.vue';
import FormFieldGroup from './FormFieldGroup.vue';
import FormSection from './FormSection.vue';
import N8nCard from '../../../components/N8nCard';
import N8nInput from '../../../components/N8nInput';
import { N8nRadioGroup, N8nRadioGroupItem } from '../../../components/N8nRadioGroup';
import N8nSwitch from '../../../components/N8nSwitch';

const meta = {
	title: 'Core/Form/Form',
	tags: ['visual'],
	component: Form,
	parameters: {
		docs: {
			source: { type: 'dynamic' },
		},
	},
};
export default meta;

type Story = StoryObj<typeof meta>;

export const Default = {
	render: () => ({
		components: {
			Form,
			FormSection,
			FormField,
			FormFieldGroup,
			N8nInput,
			N8nSwitch,
			N8nRadioGroup,
			N8nRadioGroupItem,
			N8nCard,
		},
		setup() {
			const firstName = ref('');
			const lastName = ref('');
			const timeout = ref('30');
			const retryOn = ref('error');
			const blockExecution = ref(false);
			return { firstName, lastName, timeout, retryOn, blockExecution };
		},
		template: `
			<N8nCard style="--card--padding: 0">
				<Form style="--n8n-form--gap: 0">
					<FormSection title="General" description="Basic details" layout="column" style="--n8n-form-section--padding-inline: var(--spacing--lg)">
						<FormField label="First name" required v-slot="{ controlProps }">
							<N8nInput v-model="firstName" v-bind="controlProps" />
						</FormField>
						<FormField label="Last name" required v-slot="{ controlProps }">
							<N8nInput v-model="lastName" v-bind="controlProps" />
						</FormField>
					</FormSection>
					<FormSection title="Advanced" description="Change these only if needed" style="--n8n-form-section--padding-inline: var(--spacing--lg)">
						<FormField label="Timeout" hint="In seconds" v-slot="{ controlProps }">
							<N8nInput v-model="timeout" type="number" v-bind="controlProps" />
						</FormField>
						<FormFieldGroup label="Retry on" v-slot="{ controlProps }">
							<N8nRadioGroup v-model="retryOn" v-bind="controlProps" orientation="horizontal">
								<N8nRadioGroupItem value="error" label="Error" />
								<N8nRadioGroupItem value="timeout" label="Timeout" />
							</N8nRadioGroup>
						</FormFieldGroup>
						<FormField
							label="Block execution"
							hint="Stop the workflow when a guardrail fails"
							orientation="horizontal"
							v-slot="{ controlProps }"
						>
							<N8nSwitch v-model="blockExecution" v-bind="controlProps" />
						</FormField>
					</FormSection>
				</Form>
			</N8nCard>
		`,
	}),
} satisfies Story;

export const WithoutSections = {
	render: () => ({
		components: { Form, FormField, N8nInput },
		setup() {
			const email = ref('');
			const password = ref('');
			return { email, password };
		},
		template: `
			<Form>
				<FormField label="Email" required v-slot="{ controlProps }">
					<N8nInput v-model="email" type="email" v-bind="controlProps" />
				</FormField>
				<FormField label="Password" required v-slot="{ controlProps }">
					<N8nInput v-model="password" type="password" v-bind="controlProps" />
				</FormField>
			</Form>
		`,
	}),
} satisfies Story;
