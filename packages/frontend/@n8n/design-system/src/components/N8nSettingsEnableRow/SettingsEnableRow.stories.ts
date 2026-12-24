import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import N8nSettingsEnableRow from './SettingsEnableRow.vue';
import N8nSettingsRowGroup from '../N8nSettingsRowGroup';

const meta = {
	title: 'Areas/Settings/SettingsEnableRow',
	tags: ['visual'],
	component: N8nSettingsEnableRow,
	parameters: {
		docs: {
			description: {
				component:
					'A settings row with a small switch. The switch matches the other switches on settings screens. Use it for a setting that turns one feature on or off, anywhere on a settings screen. Place it in an `N8nSettingsRowGroup`, alone or with other rows. Bind `:enabled` and `@update:enabled`. The parent owns the value. Set `showPreviewBadge` and `showEnterpriseReadinessBadge` to show the Preview badge and the Limited enterprise support badge beside the title.',
			},
		},
	},
} satisfies Meta<typeof N8nSettingsEnableRow>;

export default meta;
type Story = StoryObj<typeof meta>;

const frame = (inner: string) => `<div style="max-width: 45rem;">${inner}</div>`;

export const Default: Story = {
	parameters: {
		visual: { states: [{ name: 'focus', action: 'focus', selector: '[role="switch"]' }] },
	},
	args: {
		title: 'Enable Agents',
		description: 'Allow users to build and run agents on this instance.',
	},
	render: (args) => ({
		components: { N8nSettingsEnableRow, N8nSettingsRowGroup },
		setup() {
			const enabled = ref(true);
			return { args, enabled };
		},
		template: frame(
			'<N8nSettingsRowGroup><N8nSettingsEnableRow v-bind="args" :enabled="enabled" @update:enabled="enabled = $event" /></N8nSettingsRowGroup>',
		),
	}),
};

export const WithBadges: Story = {
	name: 'With Badges',
	args: {
		title: 'With Preview',
		description: 'Allow users to build and run agents on this instance.',
	},
	render: () => ({
		components: { N8nSettingsEnableRow, N8nSettingsRowGroup },
		setup() {
			const preview = ref(true);
			const enterprise = ref(true);
			const both = ref(true);
			return { preview, enterprise, both };
		},
		template: `
			<div style="display: flex; flex-direction: column; gap: var(--spacing--lg); max-width: 45rem;">
				<N8nSettingsRowGroup>
					<N8nSettingsEnableRow
						:enabled="preview"
						title="With Preview"
						description="Allow users to build and run agents on this instance."
						show-preview-badge
						@update:enabled="preview = $event"
					/>
				</N8nSettingsRowGroup>
				<N8nSettingsRowGroup>
					<N8nSettingsEnableRow
						:enabled="enterprise"
						title="With Enterprise"
						description="Allow users to build and run agents on this instance."
						show-enterprise-readiness-badge
						@update:enabled="enterprise = $event"
					/>
				</N8nSettingsRowGroup>
				<N8nSettingsRowGroup>
					<N8nSettingsEnableRow
						:enabled="both"
						title="With Both"
						description="Allow users to build and run agents on this instance."
						show-preview-badge
						show-enterprise-readiness-badge
						@update:enabled="both = $event"
					/>
				</N8nSettingsRowGroup>
			</div>
		`,
	}),
};

export const LongDescription: Story = {
	args: {
		title: 'Enable Agents',
		description:
			'Allow users to build and run agents on this instance. Agents can call tools, read workflow data, and reply in chat. Turn this on for the whole instance.',
	},
	render: (args) => ({
		components: { N8nSettingsEnableRow, N8nSettingsRowGroup },
		setup() {
			const enabled = ref(true);
			return { args, enabled };
		},
		template: frame(
			'<N8nSettingsRowGroup><N8nSettingsEnableRow v-bind="args" :enabled="enabled" @update:enabled="enabled = $event" /></N8nSettingsRowGroup>',
		),
	}),
};

export const Disabled: Story = {
	args: {
		title: 'Enable Chat',
		description: 'Chat is turned off for this instance.',
		enabled: false,
		disabled: true,
	},
	render: (args) => ({
		components: { N8nSettingsEnableRow, N8nSettingsRowGroup },
		setup: () => ({ args }),
		template: frame(
			'<N8nSettingsRowGroup><N8nSettingsEnableRow v-bind="args" /></N8nSettingsRowGroup>',
		),
	}),
};

export const DisabledWithReason: Story = {
	args: {
		title: 'Enable Chat',
		description: 'Allow users to chat with agents.',
		enabled: true,
		disabled: true,
		disabledReason: 'Set by the N8N_CHAT_ENABLED environment variable.',
	},
	render: (args) => ({
		components: { N8nSettingsEnableRow, N8nSettingsRowGroup },
		setup: () => ({ args }),
		template: frame(
			'<N8nSettingsRowGroup><N8nSettingsEnableRow v-bind="args" /></N8nSettingsRowGroup>',
		),
	}),
};
