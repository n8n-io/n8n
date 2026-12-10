import { mount } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';
import { GUARDRAIL_ROUTE_FAILURE_REASONS } from '@n8n/api-types';

import AgentChatGuardrailReviewFailedCallout from '../components/AgentChatGuardrailReviewFailedCallout.vue';

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({
		baseText: (key: string, options?: { interpolate?: Record<string, string> }) =>
			key === 'agents.chat.guardrailReviewFailed.label'
				? `Review request failed: ${options?.interpolate?.reason}`
				: key,
	}),
}));

describe('AgentChatGuardrailReviewFailedCallout', () => {
	it.each(GUARDRAIL_ROUTE_FAILURE_REASONS)('shows the copy of the %s reason', (reason) => {
		const wrapper = mount(AgentChatGuardrailReviewFailedCallout, { props: { reason } });

		const callout = wrapper.get('[data-testid="agent-chat-guardrail-review-failed"]');
		expect(callout.attributes('data-reason')).toBe(reason);
		expect(callout.text()).toContain(
			`Review request failed: agents.chat.guardrailReviewFailed.reason.${reason}`,
		);
	});
});
