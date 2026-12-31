import type { GuardrailCheckFailure } from '@n8n/api-types';
import { i18nInstance } from '@n8n/i18n';
import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import AgentChatGuardrailStopCallout from '@/features/agents/components/AgentChatGuardrailStopCallout.vue';

function renderFailure(checkFailure: GuardrailCheckFailure) {
	const wrapper = mount(AgentChatGuardrailStopCallout, {
		props: { checkFailure },
		global: { plugins: [i18nInstance] },
	});
	const callout = wrapper.get('[data-test-id="agent-chat-guardrail-stop-callout"]');
	return {
		text: callout.text().replace(/\s+/g, ' '),
		isolated: callout.findAll('bdi').map((name) => name.text()),
	};
}

describe('AgentChatGuardrailStopCallout', () => {
	it('isolates the direction of the guardrail and tool names', () => {
		const { text, isolated } = renderFailure({
			guardrailName: 'سياسة (1)',
			stage: 'before',
			toolName: 'post_message',
			toolCallId: 'tc-1',
			cause: 'This node pauses the workflow.',
		});

		expect(isolated).toEqual(['سياسة (1)', 'Post message']);
		expect(text).toBe(
			'The guardrail "سياسة (1)" couldn\'t run in this test chat, so Post message didn\'t run. This node pauses the workflow.',
		);
	});

	it('isolates the guardrail name of a stopped message', () => {
		const { isolated } = renderFailure({ guardrailName: '<b>Policy</b>', stage: 'before' });

		expect(isolated).toEqual(['<b>Policy</b>']);
	});
});
