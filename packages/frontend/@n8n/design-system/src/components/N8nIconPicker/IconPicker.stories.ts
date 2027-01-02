import type { StoryFn } from '@storybook/vue3-vite';
import { action } from 'storybook/actions';
import { expect, userEvent, waitFor, within } from 'storybook/test';

import type { IconOrEmoji } from '../../utils/iconOrEmoji';
import N8nIconPicker from './IconPicker.vue';

export default {
	title: 'Core/IconPicker',
	tags: ['visual'],
	component: N8nIconPicker,
	argTypes: {
		buttonTooltip: {
			control: 'text',
		},
		buttonSize: {
			control: 'select',
			options: ['small', 'large', 'xlarge'],
		},
		buttonVariant: {
			control: 'select',
			options: ['solid', 'brand', 'ghost', 'outline', 'destructive', 'success'],
		},
		isReadOnly: {
			control: 'boolean',
		},
		iconsOnly: {
			control: 'boolean',
		},
		showColorPicker: {
			control: 'boolean',
		},
		containerClass: {
			control: 'text',
		},
		buttonClass: {
			control: 'text',
		},
		defaultTab: {
			control: 'select',
			options: ['icons', 'emojis'],
		},
	},
	parameters: {
		docs: {
			description: { component: 'A searchable selector for browsing and choosing icons.' },
		},
	},
};

function createTemplate(icon: IconOrEmoji): StoryFn {
	return function renderStory(args, { argTypes }) {
		return {
			components: { N8nIconPicker },
			props: Object.keys(argTypes),
			setup() {
				return { args };
			},
			data() {
				return { icon };
			},
			template:
				'<div style="height: 240px"><n8n-icon-picker v-model="icon" v-bind="args" @update:model-value="onIconSelected" /></div>',
			methods: {
				onIconSelected: action('iconSelected'),
			},
		};
	};
}

const DefaultTemplate = createTemplate({ type: 'icon', value: 'smile' });
export const Default = DefaultTemplate.bind({});
Default.args = {
	buttonTooltip: 'Select an icon',
};

const CustomTooltipTemplate = createTemplate({ type: 'icon', value: 'layers' });
export const WithCustomIconAndTooltip = CustomTooltipTemplate.bind({});
WithCustomIconAndTooltip.args = {
	buttonTooltip: 'Select something...',
};

const EmojiTemplate = createTemplate({ type: 'emoji', value: '🔥' });
export const WithEmoji = EmojiTemplate.bind({});
WithEmoji.args = {
	buttonTooltip: 'Select an emoji',
};

const IconsOnlyTemplate = createTemplate({ type: 'icon', value: 'smile' });
export const IconsOnly = IconsOnlyTemplate.bind({});
IconsOnly.args = {
	buttonTooltip: 'Select an icon',
	iconsOnly: true,
};

const ColorPickerTemplate = createTemplate({ type: 'icon', value: 'palette' });
export const WithColorPicker = ColorPickerTemplate.bind({});
WithColorPicker.args = {
	buttonTooltip: 'Select an icon color',
	showColorPicker: true,
};

/*
 * Open state for the visual tests. The story clicks the button and waits until
 * the picker shows its icons. The picker loads the icon list and each icon's SVG
 * after it opens, so the story waits until the loading text is gone and each
 * rendered icon has its SVG. Otherwise a slow run can save a half-loaded
 * picker. The picker teleports to `body`, so the screenshot is of the full
 * viewport.
 */
const ICON_LOAD_TIMEOUT_MS = 5000;

export const DefaultOpen = DefaultTemplate.bind({});
DefaultOpen.args = Default.args;
DefaultOpen.parameters = { visual: { target: 'viewport' } };
DefaultOpen.play = async ({ canvasElement }) => {
	await userEvent.click(within(canvasElement).getByRole('button'));
	const picker = within(document.body).getByRole('dialog');
	await waitFor(
		async () => {
			await expect(picker).toBeVisible();
			await expect(picker.querySelector('[data-test-id="icon-picker-loading"]')).toBeNull();
			const icons = picker.querySelectorAll('[data-test-id="icon-picker-icon"]');
			await expect(icons.length).toBeGreaterThan(0);
			// One assertion for all icons: an assertion for each icon is too slow for the wait time.
			const iconsWithoutSvg = [...icons].filter((icon) => !icon.querySelector('svg'));
			await expect(iconsWithoutSvg.map((icon) => icon.getAttribute('aria-label'))).toEqual([]);
		},
		{ timeout: ICON_LOAD_TIMEOUT_MS },
	);
};
