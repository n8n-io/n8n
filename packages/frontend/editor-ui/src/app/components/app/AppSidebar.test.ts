import { defineComponent, h, nextTick, ref, Teleport } from 'vue';
import { render } from '@testing-library/vue';
import AppSidebar from './AppSidebar.vue';
import { appSidebarTarget } from './appSidebarTarget';

let mounts = 0;
const Navigation = defineComponent({
	setup() {
		mounts++;
		return () => h('nav', { 'data-test-id': 'navigation' });
	},
});

// Two layouts that each hold a slot for the navigation, like the default and Assistant layouts.
const FirstLayout = defineComponent(() => () => h('aside', { id: 'first' }, [h(AppSidebar)]));
const SecondLayout = defineComponent(() => () => h('aside', { id: 'second' }, [h(AppSidebar)]));
const NoSidebarLayout = defineComponent(() => () => h('div'));

const layout = ref<'first' | 'second' | 'none'>('first');
const App = defineComponent(() => () => [
	h({ first: FirstLayout, second: SecondLayout, none: NoSidebarLayout }[layout.value]),
	appSidebarTarget.value ? h(Teleport, { to: appSidebarTarget.value }, [h(Navigation)]) : null,
]);

describe('AppSidebar', () => {
	beforeEach(() => {
		mounts = 0;
		layout.value = 'first';
		appSidebarTarget.value = null;
	});

	it('moves the navigation to the next layout without mounting it again', async () => {
		const { container } = render(App);
		await nextTick();
		expect(container.querySelector('#first [data-test-id="navigation"]')).not.toBeNull();

		layout.value = 'second';
		await nextTick();
		await nextTick();

		expect(container.querySelector('#second [data-test-id="navigation"]')).not.toBeNull();
		expect(mounts).toBe(1);
	});

	it('removes the navigation in a layout without a sidebar', async () => {
		const { container } = render(App);
		await nextTick();

		layout.value = 'none';
		await nextTick();
		await nextTick();

		expect(appSidebarTarget.value).toBeNull();
		expect(container.querySelector('[data-test-id="navigation"]')).toBeNull();
	});
});
