import { describe, it, expect, vi } from 'vitest';
import { defineComponent, h, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useAgentActivityItems } from './useAgentActivityItems';

vi.mock('./useSubAgentNames', () => ({
	useSubAgentNames: () => ({ subAgentNameById: ref(new Map()) }),
}));

vi.mock('./useSkillWorkflowToolNames', () => ({
	useSkillWorkflowToolNames: () => ({ skillWorkflowName: () => undefined }),
}));

vi.mock('@n8n/i18n', () => ({
	useI18n: () => ({ baseText: (key: string) => key }),
}));

function setup() {
	let api: ReturnType<typeof useAgentActivityItems> | undefined;
	mount(
		defineComponent({
			setup() {
				api = useAgentActivityItems({ projectId: () => 'project-1', toolCalls: () => [] });
				return () => h('div');
			},
		}),
	);
	if (!api) throw new Error('composable did not run');
	return api;
}

describe('useAgentActivityItems', () => {
	it('gives unique item ids to reasoning groups that share a segment id', () => {
		const { activityItems } = setup();

		const items = activityItems({
			toolCalls: [],
			thinking: { segments: [], active: false },
			parts: [
				{ type: 'reasoning', segment: { id: 'r1', content: 'First.', endTime: 2 } },
				{ type: 'text', key: 'narration', text: 'Checking.', messageId: 'a1' },
				{ type: 'reasoning', segment: { id: 'r1', content: 'Second.', endTime: 4 } },
			],
		});

		const thinkingIds = items.filter((item) => item.kind === 'thinking').map((item) => item.id);
		expect(thinkingIds).toHaveLength(2);
		expect(new Set(thinkingIds).size).toBe(2);
	});
});
