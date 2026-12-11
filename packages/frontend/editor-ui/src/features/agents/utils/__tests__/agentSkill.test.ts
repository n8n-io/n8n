import type { SkillUsedBy } from '@n8n/api-types';
import { i18n } from '@n8n/i18n';
import { describe, expect, it } from 'vitest';

import { agentsLosingSkill, moveBlockedMessage } from '../agentSkill';

const usage: SkillUsedBy = {
	drafts: [
		{ agentId: 'a1', agentName: 'Support bot', projectId: 'p1', version: 1, pinned: false },
		{ agentId: 'a2', agentName: 'Ops bot', projectId: 'p2', version: 1, pinned: false },
	],
	pins: [{ agentId: 'a2', agentName: 'Ops bot', projectId: 'p2', version: 1 }],
	hiddenAgents: 1,
};

describe('agentsLosingSkill', () => {
	it('drops no agent when the skill moves to the instance', () => {
		expect(agentsLosingSkill(usage, { projectId: null })).toEqual({
			names: [],
			hidden: 0,
		});
	});

	it('names each agent outside the target project once, and counts the hidden ones', () => {
		expect(agentsLosingSkill(usage, { projectId: 'p1' })).toEqual({
			names: ['Ops bot'],
			hidden: 1,
		});
	});

	it('keeps the agent that asks for the move', () => {
		expect(agentsLosingSkill(usage, { projectId: 'p1' }, 'a2')).toEqual({
			names: [],
			hidden: 1,
		});
	});
});

describe('moveBlockedMessage', () => {
	it('is empty when no agent loses the skill', () => {
		expect(moveBlockedMessage(i18n, usage, { projectId: null }, 'Global')).toBe('');
	});

	it('names the agent, counts hidden agents and says what to do', () => {
		expect(moveBlockedMessage(i18n, usage, { projectId: 'p1' }, 'Feedback')).toBe(
			"You can't move this skill to Feedback. Ops bot uses it and is not in that project. " +
				"1 agent in a project you can't open uses it. Remove the skill from those agents first.",
		);
	});

	it('speaks of one agent when only one agent blocks the move', () => {
		const one: SkillUsedBy = { drafts: [usage.drafts[0]], pins: [], hiddenAgents: 0 };
		expect(moveBlockedMessage(i18n, one, { projectId: 'p2' }, 'Feedback')).toBe(
			"You can't move this skill to Feedback. Support bot uses it and is not in that project. " +
				'Remove the skill from that agent first.',
		);
	});
});
