import { createComponentRenderer } from '@/__tests__/render';
import { ref } from 'vue';

import N8nChatPageLayout from '../N8nChatPageLayout.vue';

const isStandaloneAgentChat = ref(false);
vi.mock('../../../composables/useStandaloneAgentChat', () => ({
	useStandaloneAgentChat: () => ({ isStandaloneAgentChat }),
}));
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));

const renderComponent = createComponentRenderer(N8nChatPageLayout, {
	slots: { leading: '<span data-testid="leading">history</span>', default: '<div>content</div>' },
});

describe('N8nChatPageLayout', () => {
	beforeEach(() => {
		isStandaloneAgentChat.value = false;
	});

	it('shows the Back link inside the app shell', () => {
		const { container } = renderComponent();
		expect(container.querySelector('[data-testid="n8n-chat-back"]')).toBeInTheDocument();
		expect(container.querySelector('[data-testid="leading"]')).toBeInTheDocument();
	});

	it('drops the Back link on the standalone agent chat page, keeping the history', () => {
		isStandaloneAgentChat.value = true;
		const { container } = renderComponent();
		expect(container.querySelector('[data-testid="n8n-chat-back"]')).not.toBeInTheDocument();
		expect(container.querySelector('[data-testid="leading"]')).toBeInTheDocument();
	});
});
