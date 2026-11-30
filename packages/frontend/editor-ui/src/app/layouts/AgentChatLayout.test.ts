import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { createComponentRenderer } from '@/__tests__/render';
import AgentChatLayout from './AgentChatLayout.vue';

const pushConnect = vi.fn();
const pushDisconnect = vi.fn();
vi.mock('@/app/stores/pushConnection.store', () => ({
	usePushConnectionStore: vi.fn(() => ({ pushConnect, pushDisconnect })),
}));

const renderComponent = createComponentRenderer(AgentChatLayout, {
	global: {
		stubs: {
			RouterView: { template: '<div>Agent chat content</div>' },
		},
	},
});

describe('AgentChatLayout', () => {
	beforeEach(() => {
		createTestingPinia({ stubActions: false });
	});

	it('connects push while mounted', () => {
		const { unmount } = renderComponent();
		expect(pushConnect).toHaveBeenCalled();
		unmount();
		expect(pushDisconnect).toHaveBeenCalled();
	});

	it('renders the routed page', () => {
		const { getByText } = renderComponent();
		expect(getByText('Agent chat content')).toBeInTheDocument();
	});

	it('renders without the app shell: no sidebar, header or banners', () => {
		const { container } = renderComponent();
		expect(container.querySelector('main#content')).toBeInTheDocument();
		expect(container.querySelector('aside#sidebar')).not.toBeInTheDocument();
		expect(container.querySelector('header#header')).not.toBeInTheDocument();
		expect(container.querySelector('#banners')).not.toBeInTheDocument();
	});
});
