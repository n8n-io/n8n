import { render } from '@testing-library/vue';

import IconOrEmojiGlyph from './IconOrEmojiGlyph.vue';
import type { IconSize } from '../../types/icon';

const emoji = { type: 'emoji' as const, value: '🚀' };

describe('IconOrEmojiGlyph', () => {
	it.each<[IconSize | number, string]>([
		['xsmall', '10px'],
		['small', '12px'],
		['medium', '14px'],
		['large', '16px'],
		['xlarge', '20px'],
		['xxlarge', '40px'],
		[24, '24px'],
	])('sizes an emoji at %s (%s), matching Icon', (size, pixels) => {
		const { getByText } = render(IconOrEmojiGlyph, {
			props: { icon: emoji, size },
		});

		expect(getByText('🚀')).toHaveStyle({
			fontSize: pixels,
			width: pixels,
			height: pixels,
			minWidth: pixels,
			maxWidth: pixels,
		});
	});

	it('uses 1em when size is omitted, matching an unsized icon', () => {
		const { getByText } = render(IconOrEmojiGlyph, {
			props: { icon: emoji },
		});

		expect(getByText('🚀')).toHaveStyle({
			fontSize: '1em',
			width: '1em',
			height: '1em',
			minWidth: '1em',
			maxWidth: '1em',
		});
	});

	it('sizes an icon with the same map', () => {
		const { container } = render(IconOrEmojiGlyph, {
			props: { icon: { type: 'icon', value: 'search' }, size: 'large' },
		});

		const svg = container.querySelector('[data-icon="search"]');
		expect(svg).toHaveAttribute('height', '16px');
		expect(svg).toHaveAttribute('width', '16px');
	});
});
