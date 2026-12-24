import userEvent from '@testing-library/user-event';
import { configure, fireEvent } from '@testing-library/vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestingPinia } from '@pinia/testing';
import { nextTick } from 'vue';

import { createComponentRenderer } from '@/__tests__/render';

import N8nChatHintPopover from '../components/N8nChatHintPopover.vue';
import { N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS } from '../constants';

configure({ testIdAttribute: 'data-test-id' });

vi.mock('@n8n/i18n', () => {
	const i18n = { baseText: (key: string) => key };
	return { useI18n: () => i18n, i18n, i18nInstance: { install: vi.fn() } };
});

const trackViewedN8nChatHint = vi.fn();
const trackDismissedN8nChatHint = vi.fn();
vi.mock('../composables/useAgentTelemetry', () => ({
	useAgentTelemetry: () => ({ trackViewedN8nChatHint, trackDismissedN8nChatHint }),
}));

const stubs = {
	N8nPopover: {
		props: ['open', 'sideOffset'],
		template:
			'<div data-test-id="popover-stub" :data-side-offset="sideOffset"><slot name="trigger" /><div v-if="open"><slot name="content" /></div></div>',
	},
	N8nText: { template: '<span><slot /></span>' },
	N8nButton: {
		props: ['label'],
		template: '<button v-bind="$attrs" @click="$emit(\'click\')">{{ label }}</button>',
	},
};

const renderComponent = createComponentRenderer(N8nChatHintPopover, {
	global: { stubs },
	slots: { default: '<button data-test-id="target" />' },
});

// jsdom has no `scrollIntoView`.
const scrollIntoView = vi.fn();

const baseProps = {
	hint: 'channel_chip' as const,
	title: 'Title',
	body: 'Body',
	agentId: 'a1',
};

describe('N8nChatHintPopover', () => {
	beforeEach(() => {
		createTestingPinia();
		localStorage.removeItem(N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS.channel_chip);
		trackViewedN8nChatHint.mockClear();
		trackDismissedN8nChatHint.mockClear();
		scrollIntoView.mockClear();
		Element.prototype.scrollIntoView = scrollIntoView;
	});

	afterEach(() => {
		Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
	});

	it('shows the hint and tracks the view when active', () => {
		const { getByTestId } = renderComponent({ props: { ...baseProps, active: true } });

		expect(getByTestId('n8n-chat-hint-channel_chip')).toBeInTheDocument();
		expect(trackViewedN8nChatHint).toHaveBeenCalledExactlyOnceWith({
			hint: 'channel_chip',
			agentId: 'a1',
		});
	});

	it('tracks the view once when the hint opens again', async () => {
		const { rerender } = renderComponent({ props: { ...baseProps, active: true } });

		await rerender({ ...baseProps, active: false });
		await rerender({ ...baseProps, active: true });

		expect(trackViewedN8nChatHint).toHaveBeenCalledTimes(1);
	});

	it('scrolls the target into view when the hint opens', async () => {
		const { getByTestId, rerender } = renderComponent({ props: { ...baseProps, active: false } });
		expect(scrollIntoView).not.toHaveBeenCalled();

		await rerender({ ...baseProps, active: true });

		expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
		expect(scrollIntoView.mock.contexts[0]).toBe(getByTestId('target'));
	});

	it('scrolls the target into view when the hint is open at mount', async () => {
		const { getByTestId } = renderComponent({ props: { ...baseProps, active: true } });

		await nextTick();

		expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' });
		expect(scrollIntoView.mock.contexts[0]).toBe(getByTestId('target'));
	});

	it('stays closed and tracks nothing when inactive', () => {
		const { queryByTestId } = renderComponent({ props: { ...baseProps, active: false } });

		expect(queryByTestId('n8n-chat-hint-channel_chip')).toBeNull();
		expect(trackViewedN8nChatHint).not.toHaveBeenCalled();
	});

	it('remembers "Got it" and tracks the dismissal', async () => {
		const { getByTestId, queryByTestId } = renderComponent({
			props: { ...baseProps, active: true },
		});

		await fireEvent.click(getByTestId('n8n-chat-hint-channel_chip-got-it'));

		expect(localStorage.getItem(N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS.channel_chip)).toBe('true');
		expect(trackDismissedN8nChatHint).toHaveBeenCalledExactlyOnceWith({
			hint: 'channel_chip',
			agentId: 'a1',
		});
		expect(queryByTestId('n8n-chat-hint-channel_chip')).toBeNull();
	});

	it('dismisses the hint on an outside click but not on focus or a click inside', async () => {
		const { getByTestId, findByText, queryByTestId } = renderComponent({
			props: { ...baseProps, active: true },
			global: { stubs: { N8nPopover: false } },
		});

		const body = await findByText('Body');
		getByTestId('target').focus();
		await userEvent.click(body);
		expect(getByTestId('n8n-chat-hint-channel_chip')).toBeInTheDocument();

		await userEvent.click(document.body);

		expect(queryByTestId('n8n-chat-hint-channel_chip')).not.toBeInTheDocument();
		expect(localStorage.getItem(N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS.channel_chip)).toBe('true');
		expect(trackDismissedN8nChatHint).toHaveBeenCalledExactlyOnceWith({
			hint: 'channel_chip',
			agentId: 'a1',
		});
	});

	it('never shows a hint the user already dismissed', () => {
		localStorage.setItem(N8N_CHAT_HINT_DISMISSED_STORAGE_KEYS.channel_chip, 'true');

		const { queryByTestId } = renderComponent({ props: { ...baseProps, active: true } });

		expect(queryByTestId('n8n-chat-hint-channel_chip')).toBeNull();
		expect(trackViewedN8nChatHint).not.toHaveBeenCalled();
	});

	it('forwards sideOffset to N8nPopover when provided', () => {
		const { getByTestId } = renderComponent({
			props: { ...baseProps, active: true, sideOffset: 13 },
		});

		expect(getByTestId('popover-stub')).toHaveAttribute('data-side-offset', '13');
	});
});
