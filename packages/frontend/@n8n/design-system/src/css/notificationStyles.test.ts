import { render } from '@testing-library/vue';
import { defineComponent } from 'vue';

import { getPseudoElementProperty, mountDesignSystemThemeStyle } from '../__tests__/themeStyles';

const FIRST_LETTER = ['::first-letter', ':first-letter'];

describe('Notification styles', () => {
	let themeStyle: HTMLStyleElement | null = null;

	beforeAll(async () => {
		themeStyle = await mountDesignSystemThemeStyle();
	}, 60_000);

	afterAll(() => {
		themeStyle?.remove();
		themeStyle = null;
	});

	function renderNotification(className: string) {
		const host = defineComponent({
			template: `<div class="${className}"><h2 class="el-notification__title">iOS team policy added</h2></div>`,
		});
		const { container } = render(host);
		return container.querySelector<HTMLElement>('.el-notification__title')!;
	}

	it.each([
		['el-notification content-toast', 'uppercase'],
		['el-notification content-toast el-notification--keep-title-case', 'none'],
	])('sets text-transform of the first title letter with "%s" to %s', (className, expected) => {
		const title = renderNotification(className);

		expect(
			getPseudoElementProperty(title, themeStyle!.sheet!, FIRST_LETTER, 'text-transform'),
		).toBe(expected);
	});
});
