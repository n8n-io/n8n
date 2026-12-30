import { defineComponent, h, nextTick } from 'vue';
import { render } from '@testing-library/vue';
import { useIdleMount } from './useIdleMount';

describe('useIdleMount', () => {
	let idleCallbacks: IdleRequestCallback[];

	beforeEach(() => {
		idleCallbacks = [];
		vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) =>
			idleCallbacks.push(callback),
		);
	});

	afterEach(async () => {
		while (idleCallbacks.length > 0) await runIdle();
		vi.unstubAllGlobals();
	});

	async function runIdle() {
		idleCallbacks.shift()?.({ didTimeout: false, timeRemaining: () => 50 });
		await nextTick();
	}

	const Part = defineComponent({
		setup() {
			const { isMounted, mountNow } = useIdleMount();
			return () => h('div', { onClick: mountNow }, isMounted.value ? 'mounted' : 'waiting');
		},
	});

	const renderParts = (count: number) =>
		render(defineComponent({ render: () => Array.from({ length: count }, () => h(Part)) }));

	it('mounts the parts in batches while the browser is idle', async () => {
		const { queryAllByText } = renderParts(6);
		expect(queryAllByText('mounted')).toHaveLength(0);

		await runIdle();
		expect(queryAllByText('mounted')).toHaveLength(4);

		await runIdle();
		expect(queryAllByText('mounted')).toHaveLength(6);
		expect(idleCallbacks).toHaveLength(0);
	});

	it('mounts a part before its turn', async () => {
		const { getAllByText, queryAllByText } = renderParts(2);

		getAllByText('waiting')[1].click();
		await nextTick();

		expect(queryAllByText('mounted')).toHaveLength(1);
	});

	it('forgets the parts that unmount', async () => {
		const { unmount } = renderParts(6);
		unmount();

		await runIdle();

		expect(idleCallbacks).toHaveLength(0);
	});

	it('mounts the parts in browsers without idle callbacks', async () => {
		vi.stubGlobal('requestIdleCallback', undefined);
		const { queryAllByText } = renderParts(6);

		await vi.waitFor(() => expect(queryAllByText('mounted')).toHaveLength(6));
	});
});
