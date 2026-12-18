import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { ref } from 'vue';

import N8nAnimatedHeight from './AnimatedHeight.vue';

const meta = {
	title: 'Core/AnimatedHeight',
	tags: ['visual'],
	component: N8nAnimatedHeight,
	parameters: {
		docs: {
			description: {
				component:
					'Animates its own height when the content changes size. In a flex column with a limited height, a long content scrolls inside it.',
			},
		},
	},
} satisfies Meta<typeof N8nAnimatedHeight>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
	render: function renderAnimatedHeight() {
		return {
			components: { N8nAnimatedHeight },
			setup: function setup() {
				const lines = ref(2);
				return { lines };
			},
			template: `
				<div style="width: 320px">
					<button @click="lines = lines === 2 ? 12 : 2">Toggle content</button>
					<N8nAnimatedHeight>
						<p v-for="line in lines" :key="line">Line {{ line }}</p>
					</N8nAnimatedHeight>
				</div>
			`,
		};
	},
};

export const LimitedByParent: Story = {
	render: function renderLimited() {
		return {
			components: { N8nAnimatedHeight },
			setup: function setup() {
				const lines = ref(3);
				return { lines };
			},
			template: `
				<div style="display: flex; flex-direction: column; width: 320px; max-height: 200px">
					<button @click="lines = lines === 3 ? 40 : 3">Toggle content</button>
					<N8nAnimatedHeight>
						<p v-for="line in lines" :key="line">Line {{ line }}</p>
					</N8nAnimatedHeight>
				</div>
			`,
		};
	},
};
