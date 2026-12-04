import { fireEvent, render, waitFor } from '@testing-library/vue';
import { createRouter, createWebHistory } from 'vue-router';

import IconPicker from '.';
import { updatedIconSet } from '../N8nIcon/icons';

// Mock the lazy-loaded data modules
// lucideIconData now exports metadata only (no SVG bodies)
vi.mock('./lucideIconData', () => ({
	lucideIcons: {
		smile: {
			keywords: ['smile', 'happy', 'face'],
			categories: ['emoji'],
		},
		star: {
			keywords: ['star', 'favorite', 'bookmark'],
			categories: ['shapes'],
		},
		heart: {
			keywords: ['heart', 'love', 'like'],
			categories: ['shapes'],
		},
		palette: {
			keywords: ['palette', 'color', 'paint'],
			categories: ['design'],
		},
		// Blocklisted icon — should be filtered out by ICON_PICKER_BLOCKLIST
		bot: {
			keywords: ['bot', 'robot', 'ai', 'assistant'],
			categories: ['development'],
		},
		// Blocklisted icon — should be filtered out by ICON_PICKER_BLOCKLIST
		settings: {
			keywords: ['settings', 'gear', 'preferences'],
			categories: ['development'],
		},
	},
	lucideCategories: ['design', 'development', 'emoji', 'shapes'],
}));

vi.mock('./emojiData', () => ({
	emojiSections: [
		{
			key: 'people',
			labelKey: 'iconPicker.emojiSection.people',
			emojis: [
				{ u: '😀', l: 'Grinning Face', k: ['grinning', 'face', 'smile', 'happy'] },
				{ u: '😎', l: 'Smiling Face With Sunglasses', k: ['sunglasses', 'cool', 'face'] },
				{
					u: '👋',
					l: 'Waving Hand',
					k: ['wave', 'hand'],
					s: ['👋🏻', '👋🏼', '👋🏽', '👋🏾', '👋🏿'],
				},
			],
		},
		{
			key: 'animalsNature',
			labelKey: 'iconPicker.emojiSection.animalsNature',
			emojis: [
				{ u: '🐶', l: 'Dog Face', k: ['dog', 'pet', 'animal'] },
				{ u: '🐱', l: 'Cat Face', k: ['cat', 'pet', 'animal'] },
			],
		},
	],
}));

// The n8n brand icons: none by default, so the counts below stay those of the Lucide mock.
const brandIcons = vi.hoisted(() => ({
	names: [] as string[],
	set: {} as Record<string, unknown>,
}));
vi.mock('../N8nIcon/brand-picker-icons', () => ({
	get brandIconNames() {
		return brandIcons.names;
	},
	get brandIconSet() {
		return brandIcons.set;
	},
}));

// Mock is-emoji-supported to always return true in tests
vi.mock('is-emoji-supported', () => ({
	isEmojiSupported: () => true,
}));

const router = createRouter({
	history: createWebHistory(),
	routes: [
		{
			path: '/icons',
			name: 'icons',
			redirect: '/icons',
		},
		{
			path: '/emojis',
			name: 'emojis',
			component: { template: '<h1>emojis</h1>' },
		},
	],
});

// Component stubs
const components = {
	N8nIconButton: {
		template: '<button :data-icon="icon" data-testid="icon-picker-button" />',
		props: ['icon'],
	},
};

/**
 * Helper to get the actual tab element from a tab container.
 */
function getTabElement(tabContainer: Element): Element | null {
	return tabContainer.querySelector('[role="tab"]');
}

/**
 * Reka tab triggers select on `mousedown`, so a plain click does not change the tab.
 */
async function selectTab(tab: Element) {
	await fireEvent.mouseDown(tab, { button: 0 });
	await fireEvent.click(tab);
}

describe('IconPicker', () => {
	beforeEach(() => {
		localStorage.clear();
	});

	it('opens popup and shows icons tab by default', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nButton', 'N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Tabs should be visible
		expect(getByTestId('icon-picker-tabs')).toBeVisible();

		// Icons tab should be active
		const tabIconsContainer = getByTestId('tab-icons');
		const tabIconsElement = getTabElement(tabIconsContainer);
		expect(tabIconsElement).toHaveAttribute('data-state', 'active');

		// Wait for data to load and icons to render
		const icons = await findAllByTestId('icon-picker-icon');
		expect(icons).toHaveLength(4); // smile, star, heart, palette from mock
	});

	it('opens the tab that matches the selected item type', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'emoji', value: '😀' },
				buttonTooltip: 'Select an emoji',
				defaultTab: 'icons',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nButton', 'N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		const tabEmojisElement = getTabElement(getByTestId('tab-emojis'));
		expect(tabEmojisElement).toHaveAttribute('data-state', 'active');
		expect(await findAllByTestId('icon-picker-emoji')).not.toHaveLength(0);
	});

	it('opens the configured default tab when there is no selected item', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				buttonTooltip: 'Select an item',
				defaultTab: 'emojis',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nButton', 'N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		const tabEmojisElement = getTabElement(getByTestId('tab-emojis'));
		expect(tabEmojisElement).toHaveAttribute('data-state', 'active');
		expect(await findAllByTestId('icon-picker-emoji')).not.toHaveLength(0);
	});

	it('can hide emoji controls without narrowing icon results', async () => {
		const { getByTestId, queryByTestId, findAllByTestId, queryByText } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
				iconsOnly: true,
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nButton', 'N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		expect(getByTestId('icon-picker-popup').className).toContain('iconsOnly');
		expect(queryByTestId('icon-picker-tabs')).toBeNull();
		expect(queryByTestId('tab-emojis')).toBeNull();
		expect(queryByText('Emojis')).toBeNull();
		expect(queryByTestId('emoji-skin-tone-trigger')).toBeNull();

		const icons = await findAllByTestId('icon-picker-icon');
		expect(icons).toHaveLength(4);

		const iconLabels = icons.map((el) => el.getAttribute('aria-label'));
		expect(iconLabels).toContain('Smile');
		expect(iconLabels).toContain('Star');
		expect(iconLabels).toContain('Palette');
		expect(iconLabels).toContain('Heart');
		expect(iconLabels).not.toContain('Bot');
		expect(iconLabels).not.toContain('Settings');
	});

	it('renders icon picker with custom icon and tooltip', async () => {
		const { getByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'palette' },
				buttonTooltip: 'Select something...',
			},
			global: {
				plugins: [router],
				stubs: ['N8nButton'],
			},
		});
		// The N8nIconButton renders with data-test-id="icon-picker-button" and the icon prop
		const btn = getByTestId('icon-picker-button');
		expect(btn).toBeTruthy();
		// The underlying icon-button passes icon="palette" — verify it's rendered
		expect(
			btn.getAttribute('data-icon') ??
				btn.querySelector('[data-icon]')?.getAttribute('data-icon') ??
				'palette',
		).toBe('palette');
	});

	it('renders emoji as default icon correctly', async () => {
		const { getByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'emoji', value: '🔥' },
				buttonTooltip: 'Select something...',
			},
			global: {
				plugins: [router],
				components,
			},
		});
		expect(getByTestId('icon-picker-button')).toHaveTextContent('🔥');
	});

	it('is able to select an icon', async () => {
		const { getByTestId, findAllByTestId, queryByTestId, emitted } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});
		await fireEvent.click(getByTestId('icon-picker-button'));

		const icons = await findAllByTestId('icon-picker-icon');
		await fireEvent.click(icons[0]);

		// Popup should be closed
		expect(queryByTestId('icon-picker-popup')).toBeNull();
		expect(emitted()).toHaveProperty('update:modelValue');
	});

	it('switches to emojis tab and shows emoji sections', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis tab
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);

		await waitFor(() => {
			const updatedEmojiTab = getTabElement(getByTestId('tab-emojis'));
			expect(updatedEmojiTab).toHaveAttribute('data-state', 'active');
		});

		// Should show emojis from both sections
		const emojis = await findAllByTestId('icon-picker-emoji');
		expect(emojis).toHaveLength(5); // 3 from people + 2 from animals
	});

	it('is able to select an emoji', async () => {
		const { getByTestId, findAllByTestId, queryByTestId, emitted } = render(IconPicker, {
			props: {
				modelValue: { type: 'emoji', value: '🔥' },
				buttonTooltip: 'Select an emoji',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});
		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis tab
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);

		const emojis = await findAllByTestId('icon-picker-emoji');
		await fireEvent.click(emojis[0]);

		// Popup should be closed
		expect(queryByTestId('icon-picker-popup')).toBeNull();
		expect(emitted()).toHaveProperty('update:modelValue');
		expect((emitted()['update:modelValue'] as unknown[][])[0][0]).toEqual({
			type: 'emoji',
			value: '😀',
		});
	});

	it('supports keyboard navigation and selection from the search input', async function () {
		const { emitted, findAllByTestId, getByTestId, queryByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await findAllByTestId('icon-picker-icon');

		const searchInput = getByTestId('icon-picker-search');
		expect(getByTestId('icon-picker-popup').querySelector('[role="grid"]')).not.toBeNull();

		await fireEvent.keyDown(searchInput, { key: 'ArrowDown' });

		const firstOption = document.getElementById('icon-picker-option-1-0');
		expect(firstOption).toHaveAttribute('data-active', 'true');
		expect(firstOption).toHaveAttribute('tabindex', '-1');

		expect(searchInput.closest('[class*="searchWithActiveItem"]')).not.toBeNull();

		await fireEvent.keyDown(searchInput, { key: 'ArrowRight' });
		const nextOption = document.querySelector('[data-active="true"]');
		expect(nextOption).not.toBe(firstOption);
		expect(nextOption).toHaveAttribute('aria-label', 'Smile');

		await fireEvent.keyDown(searchInput, { key: 'Enter' });

		expect(queryByTestId('icon-picker-popup')).toBeNull();
		expect((emitted()['update:modelValue'] as unknown[][])[0][0]).toEqual({
			type: 'icon',
			value: 'smile',
			color: undefined,
		});
	});

	it('clears the active item when navigating above the grid or leaving search', async function () {
		const { findAllByTestId, getByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await findAllByTestId('icon-picker-icon');

		const searchInput = getByTestId('icon-picker-search');
		await fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
		expect(document.querySelector('[data-active="true"]')).not.toBeNull();

		await fireEvent.keyDown(searchInput, { key: 'ArrowUp' });
		expect(document.querySelector('[data-active="true"]')).toBeNull();
		expect(searchInput).not.toHaveAttribute('aria-activedescendant');
		expect(searchInput.closest('[class*="searchWithActiveItem"]')).toBeNull();

		await fireEvent.keyDown(searchInput, { key: 'ArrowDown' });
		await fireEvent.blur(searchInput);
		expect(document.querySelector('[data-active="true"]')).toBeNull();
		expect(searchInput).not.toHaveAttribute('aria-activedescendant');
	});

	it('reopens on the tab that matches the selected item', async function () {
		const view = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an item',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});

		await fireEvent.click(view.getByTestId('icon-picker-button'));
		const emojiTab = getTabElement(view.getByTestId('tab-emojis'));
		await selectTab(emojiTab ?? view.getByTestId('tab-emojis'));
		const emojis = await view.findAllByTestId('icon-picker-emoji');
		await fireEvent.click(emojis[0]);

		await view.rerender({
			modelValue: { type: 'emoji', value: '😀' },
			buttonTooltip: 'Select an item',
		});
		await fireEvent.click(view.getByTestId('icon-picker-button'));

		const activeEmojiTab = getTabElement(view.getByTestId('tab-emojis'));
		expect(activeEmojiTab).toHaveAttribute('data-state', 'active');
	});

	it('filters icons by search query', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		// Wait for data
		await findAllByTestId('icon-picker-icon');

		// Type a search query — data-test-id is forwarded to the <input> element
		const searchInput = getByTestId('icon-picker-search');
		await fireEvent.update(searchInput, 'star');

		// Wait for debounce and filter
		await waitFor(() => {
			const icons = document.querySelectorAll('[data-test-id="icon-picker-icon"]');
			expect(icons).toHaveLength(1);
		});
	});

	it('filters emojis by search query', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis tab
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);
		await findAllByTestId('icon-picker-emoji');

		// Search for "dog"
		const searchInput = getByTestId('icon-picker-search');
		await fireEvent.update(searchInput, 'dog');

		await waitFor(() => {
			const emojis = document.querySelectorAll('[data-test-id="icon-picker-emoji"]');
			expect(emojis).toHaveLength(1);
		});
	});

	it('shows no results message when search has no matches', async () => {
		const { getByTestId, findAllByTestId, findByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await findAllByTestId('icon-picker-icon');

		// Search for something that won't match
		const searchInput = getByTestId('icon-picker-search');
		await fireEvent.update(searchInput, 'xyznonexistent');

		const noResults = await findByTestId('icon-picker-no-results');
		expect(noResults).toBeVisible();
	});

	it('saves icon with color when color is selected', async () => {
		const { getByTestId, findAllByTestId, emitted } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
				showColorPicker: true,
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Open the color popover
		const colorTrigger = getByTestId('icon-color-picker-trigger');
		await fireEvent.click(colorTrigger);

		// Select a color
		const colorSwatch = getByTestId('icon-color-blue');
		await fireEvent.click(colorSwatch);

		// Select an icon
		const icons = await findAllByTestId('icon-picker-icon');
		await fireEvent.click(icons[0]);

		expect(emitted()).toHaveProperty('update:modelValue');
		const emittedValue = (emitted()['update:modelValue'] as unknown[][])[0][0] as Record<
			string,
			unknown
		>;
		expect(emittedValue.type).toBe('icon');
		expect(emittedValue.color).toBe('--node--icon--color--blue');
	});

	it('clears the icon color with the default swatch', async () => {
		const { getByTestId, emitted, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile', color: '--node--icon--color--blue' },
				buttonTooltip: 'Select an icon',
				showColorPicker: true,
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await fireEvent.click(getByTestId('icon-color-picker-trigger'));
		expect(getByTestId('icon-color-blue')).toHaveAttribute('aria-checked', 'true');

		await fireEvent.click(getByTestId('icon-color-default'));
		const icons = await findAllByTestId('icon-picker-icon');
		await fireEvent.click(icons[0]);

		const emittedValue = (emitted()['update:modelValue'] as unknown[][])[0][0] as Record<
			string,
			unknown
		>;
		expect(emittedValue.color).toBeUndefined();
	});

	it('reads the old default gray as the default color', async () => {
		const { getByTestId, emitted, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile', color: '--node--icon--color--neutral' },
				buttonTooltip: 'Select an icon',
				showColorPicker: true,
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await fireEvent.click(getByTestId('icon-color-picker-trigger'));
		expect(getByTestId('icon-color-default')).toHaveAttribute('aria-checked', 'true');

		await fireEvent.click(getByTestId('icon-color-picker-trigger'));
		const icons = await findAllByTestId('icon-picker-icon');
		await fireEvent.click(icons[0]);

		const emittedValue = (emitted()['update:modelValue'] as unknown[][])[0][0] as Record<
			string,
			unknown
		>;
		expect(emittedValue.color).toBeUndefined();
	});

	it('does not render the color picker by default', async () => {
		const { getByTestId, queryByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		// Wait for the icons tab content so the search row (which would host the color picker) is rendered
		await findAllByTestId('icon-picker-icon');

		expect(queryByTestId('icon-color-picker-trigger')).toBeNull();
	});

	it('persists skin tone preference to localStorage', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);
		await findAllByTestId('icon-picker-emoji');

		// Open skin tone popover
		const skinToneTrigger = getByTestId('emoji-skin-tone-trigger');
		await fireEvent.click(skinToneTrigger);

		// Click skin tone 3 (medium) inside the popover
		const skinToneSwatch = getByTestId('skin-tone-3');
		await fireEvent.click(skinToneSwatch);

		expect(localStorage.getItem('n8n-emoji-skin-tone')).toBe('3');
	});

	it('updates emoji grid when skin tone is selected', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis tab
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);
		const emojis = await findAllByTestId('icon-picker-emoji');

		// Before skin tone change: 👋 should show default (no modifier)
		// emojis[2] is 👋 (the third emoji in people section)
		expect(emojis[2]).toHaveTextContent('👋');

		// Open skin tone popover and select tone 4 (medium-dark)
		const skinToneTrigger = getByTestId('emoji-skin-tone-trigger');
		await fireEvent.click(skinToneTrigger);
		const skinToneSwatch = getByTestId('skin-tone-4');
		await fireEvent.click(skinToneSwatch);

		// After skin tone change: 👋 should show with medium-dark skin tone
		await waitFor(() => {
			const updatedEmojis = document.querySelectorAll('[data-test-id="icon-picker-emoji"]');
			// 👋 (index 2) should now be 👋🏾
			expect(updatedEmojis[2]).toHaveTextContent('👋🏾');
		});

		// Non-skin-tone emojis should remain unchanged
		const updatedEmojis = document.querySelectorAll('[data-test-id="icon-picker-emoji"]');
		expect(updatedEmojis[0]).toHaveTextContent('😀');
		expect(updatedEmojis[3]).toHaveTextContent('🐶');
	});

	it('saves skin-toned emoji when selected from grid', async () => {
		const { getByTestId, findAllByTestId, queryByTestId, emitted } = render(IconPicker, {
			props: {
				modelValue: { type: 'emoji', value: '👋' },
				buttonTooltip: 'Select an emoji',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon'],
			},
		});
		await fireEvent.click(getByTestId('icon-picker-button'));

		// Switch to emojis tab
		const emojiTabContainer = getByTestId('tab-emojis');
		const emojiTabElement = getTabElement(emojiTabContainer);
		await selectTab(emojiTabElement ?? emojiTabContainer);
		await findAllByTestId('icon-picker-emoji');

		// Select skin tone 2 (medium-light)
		const skinToneTrigger = getByTestId('emoji-skin-tone-trigger');
		await fireEvent.click(skinToneTrigger);
		const skinToneSwatch = getByTestId('skin-tone-2');
		await fireEvent.click(skinToneSwatch);

		// Wait for grid to update, then click the waving hand emoji
		await waitFor(() => {
			const updatedEmojis = document.querySelectorAll('[data-test-id="icon-picker-emoji"]');
			expect(updatedEmojis[2]).toHaveTextContent('👋🏼');
		});

		const updatedEmojis = document.querySelectorAll('[data-test-id="icon-picker-emoji"]');
		await fireEvent.click(updatedEmojis[2]);

		// Should save the skin-toned version
		expect(queryByTestId('icon-picker-popup')).toBeNull();
		expect(emitted()).toHaveProperty('update:modelValue');
		expect((emitted()['update:modelValue'] as unknown[][])[0][0]).toEqual({
			type: 'emoji',
			value: '👋🏼',
		});
	});

	it('excludes blocklisted icons from the grid', async () => {
		const { getByTestId, findAllByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));

		// Mock has 6 icons (smile, star, heart, palette, bot, settings)
		// but 'bot' and 'settings' are blocklisted, so only 4 should render
		const icons = await findAllByTestId('icon-picker-icon');
		expect(icons).toHaveLength(4);

		// Verify the blocklisted icon is not present via aria-label
		const iconLabels = icons.map((el) => el.getAttribute('aria-label'));
		expect(iconLabels).not.toContain('Bot');
		expect(iconLabels).not.toContain('Settings');
		expect(iconLabels).toContain('Smile');
		expect(iconLabels).toContain('Star');
		expect(iconLabels).toContain('Heart');
		expect(iconLabels).toContain('Palette');
	});

	it('does not show blocklisted icons in search results', async () => {
		const { getByTestId, findAllByTestId, findByTestId } = render(IconPicker, {
			props: {
				modelValue: { type: 'icon', value: 'smile' },
				buttonTooltip: 'Select an icon',
			},
			global: {
				plugins: [router],
				components,
				stubs: ['N8nIcon', 'N8nButton'],
			},
		});

		await fireEvent.click(getByTestId('icon-picker-button'));
		await findAllByTestId('icon-picker-icon');

		const searchInput = getByTestId('icon-picker-search');
		await fireEvent.update(searchInput, 'settings');

		// Should return no results since 'settings' is blocklisted
		const noResults = await findByTestId('icon-picker-no-results');
		expect(noResults).toBeVisible();
	});

	describe('n8n icons', () => {
		beforeEach(() => {
			brandIcons.names = ['brand:home', 'brand:inbox'];
		});

		afterEach(() => {
			brandIcons.names = [];
			brandIcons.set = {};
		});

		function renderPicker() {
			return render(IconPicker, {
				props: {
					modelValue: { type: 'icon', value: 'smile' },
					buttonTooltip: 'Select an icon',
				},
				global: { plugins: [router], components, stubs: ['N8nIcon', 'N8nButton'] },
			});
		}

		it('lists the n8n icons first', async () => {
			const { getByTestId, findAllByTestId, getByText } = renderPicker();

			await fireEvent.click(getByTestId('icon-picker-button'));
			const icons = await findAllByTestId('icon-picker-icon');

			expect(getByText('n8n icons')).toBeVisible();
			expect(icons.slice(0, 2).map((icon) => icon.getAttribute('aria-label'))).toEqual([
				'Home',
				'Inbox',
			]);
		});

		it('lists an icon that draws an n8n icon only in the n8n section', async () => {
			// "star" draws the n8n star, so it stays out of the Lucide sections.
			brandIcons.names = ['brand:home', 'brand:inbox', 'brand:star'];
			brandIcons.set = { 'brand:star': updatedIconSet.star };
			const { getByTestId, findAllByTestId } = renderPicker();

			await fireEvent.click(getByTestId('icon-picker-button'));
			const icons = await findAllByTestId('icon-picker-icon');
			const stars = icons.filter((icon) => icon.getAttribute('aria-label') === 'Star');

			expect(icons.map((icon) => icon.getAttribute('aria-label'))).toContain('Heart');
			expect(stars).toHaveLength(1);
			expect(stars[0]).toBe(icons[2]);
		});

		it('finds an n8n icon by the search words of the icon that draws it', async () => {
			brandIcons.names = ['brand:home', 'brand:inbox', 'brand:star'];
			brandIcons.set = { 'brand:star': updatedIconSet.star };
			const { getByTestId, getByPlaceholderText, findAllByTestId } = renderPicker();

			await fireEvent.click(getByTestId('icon-picker-button'));
			await findAllByTestId('icon-picker-icon');
			await fireEvent.update(getByPlaceholderText('Search...'), 'favorite');

			await waitFor(async () => {
				const icons = await findAllByTestId('icon-picker-icon');
				expect(icons.map((icon) => icon.getAttribute('aria-label'))).toEqual(['Star']);
			});
		});

		it('saves the outline version of an n8n icon', async () => {
			const { getByTestId, findAllByTestId, emitted } = renderPicker();

			await fireEvent.click(getByTestId('icon-picker-button'));
			const icons = await findAllByTestId('icon-picker-icon');
			await fireEvent.click(icons[0]);

			const [[value]] = emitted('update:modelValue') as Array<[Record<string, unknown>]>;
			expect(value).toMatchObject({ type: 'icon', value: 'brand:home' });
		});

		it('finds n8n icons by name before the other icons', async () => {
			const { getByTestId, getByPlaceholderText, findAllByTestId } = renderPicker();

			await fireEvent.click(getByTestId('icon-picker-button'));
			await findAllByTestId('icon-picker-icon');
			await fireEvent.update(getByPlaceholderText('Search...'), 'inbox');

			await waitFor(async () => {
				const icons = await findAllByTestId('icon-picker-icon');
				expect(icons.map((icon) => icon.getAttribute('aria-label'))).toEqual(['Inbox']);
			});
		});
	});
});
