import { describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { useScrollButtonBesideHeader } from './useScrollButtonBesideHeader';

const resize = vi.hoisted(() => ({ callback: (() => {}) as () => void }));

vi.mock('@vueuse/core', async (importOriginal) => ({
	...(await importOriginal<typeof import('@vueuse/core')>()),
	useResizeObserver: (_target: unknown, callback: () => void) => {
		resize.callback = callback;
	},
}));

function element(rect: Partial<DOMRect>) {
	const el = document.createElement('div');
	el.getBoundingClientRect = () =>
		({ top: 0, bottom: 0, left: 0, right: 0, height: 0, ...rect }) as DOMRect;
	return el;
}

describe('useScrollButtonBesideHeader', () => {
	it('gives no style without a header', () => {
		const style = useScrollButtonBesideHeader(ref(element({ bottom: 600 })), ref(null));
		resize.callback();

		expect(style.value).toBeUndefined();
	});

	it('centers the button on the header and keeps it clear of the header end', () => {
		const area = element({ left: 100, bottom: 600 });
		area.style.setProperty('--n8n-chat-scroll-area--x-offset--end', '40px');
		const header = element({ top: 400, bottom: 432, height: 32, right: 260 });

		const style = useScrollButtonBesideHeader(ref(area), ref(header));
		resize.callback();

		expect(style.value).toEqual({
			'--n8n-chat-scroll-area--y-offset':
				'calc(184px - var(--height--md) / 2 - var(--spacing--xs))',
			'--n8n-chat-scroll-area--x-offset--start':
				'max(0px, calc(2 * (160px + var(--spacing--xs) + var(--height--md) / 2) - 100% + 40px))',
			'--n8n-chat-scroll-area--fade-end': '168px',
		});
	});

	it('keeps the default fade when an item shows above the header', () => {
		const area = element({ bottom: 600 });
		const header = element({ top: 400, bottom: 432, height: 32 });
		const parent = document.createElement('div');
		parent.append(element({ top: 300, bottom: 390, height: 90 }), header);

		const style = useScrollButtonBesideHeader(ref(area), ref(header));
		resize.callback();

		expect(style.value).not.toHaveProperty('--n8n-chat-scroll-area--fade-end');
		expect(style.value).toHaveProperty('--n8n-chat-scroll-area--y-offset');
	});
});
