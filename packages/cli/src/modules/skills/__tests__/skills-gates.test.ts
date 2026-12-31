import { WORKFLOWS_IN_SKILLS_FLAG } from '@n8n/api-types';
import type { ModuleRegistry } from '@n8n/backend-common';
import type { PostHogClient } from '@n8n/backend-services';
import type { ModuleSettings } from '@n8n/decorators';
import { NotFoundError } from '@n8n/errors';
import { mock } from 'vitest-mock-extended';

import type { SkillUsage } from '../services/skill-usage.contracts';
import { SkillSyncGate } from '../services/skill-sync-gate';
import type { SkillSyncSettingsService } from '../services/skill-sync-settings.service';
import { SkillUsageProxy } from '../services/skill-usage-proxy.service';
import { WorkflowsInSkillsFlagGate } from '../services/workflows-in-skills-flag-gate';
import { SkillsGate } from '../services/skills-gate';

describe('skills gates', () => {
	function consumerSettings({ agents = false, assistant = false, mcp = false } = {}) {
		return new Map<string, ModuleSettings>([
			['agents', { enabled: agents }],
			['instance-ai', { enabled: assistant }],
			['mcp', { mcpAccessEnabled: mcp }],
		]);
	}

	function createGates(settings = consumerSettings({ agents: true })) {
		const proxy = new SkillUsageProxy();
		const moduleRegistry = { settings } as unknown as ModuleRegistry;
		const skillsGate = new SkillsGate(proxy, moduleRegistry);
		const postHog = mock<PostHogClient>();
		const skillSyncSettings = mock<SkillSyncSettingsService>();
		skillSyncSettings.isEnabled.mockReturnValue(true);
		const syncGate = new SkillSyncGate(skillsGate, skillSyncSettings);
		const mentionsGate = new WorkflowsInSkillsFlagGate(skillsGate, postHog);
		return { proxy, skillsGate, postHog, syncGate, skillSyncSettings, mentionsGate };
	}

	it('keeps skills off until the agents module registers its SkillUsage', () => {
		const { skillsGate } = createGates();

		expect(skillsGate.isEnabled).toBe(false);
	});

	it.each(['agents', 'assistant', 'mcp'] as const)(
		'turns skills on while only %s is on',
		(consumer) => {
			const { proxy, skillsGate } = createGates(consumerSettings({ [consumer]: true }));
			proxy.register(mock<SkillUsage>());

			expect(skillsGate.isEnabled).toBe(true);
		},
	);

	it('turns skills off while all consumers are off', () => {
		const { proxy, skillsGate } = createGates(consumerSettings());
		proxy.register(mock<SkillUsage>());

		expect(skillsGate.isEnabled).toBe(false);
	});

	it('keeps skills off without the agents module, even with every consumer on', () => {
		const { skillsGate } = createGates(
			consumerSettings({ agents: true, assistant: true, mcp: true }),
		);

		expect(skillsGate.isEnabled).toBe(false);
	});

	it('treats a consumer module without settings as off', () => {
		const { proxy, skillsGate } = createGates(new Map());
		proxy.register(mock<SkillUsage>());

		expect(skillsGate.isEnabled).toBe(false);
	});

	it('keeps workflow mentions off while skills are off, whatever the flag says', async () => {
		const { postHog, mentionsGate } = createGates();
		postHog.getFeatureFlagForInstance.mockResolvedValue('variant');

		expect(await mentionsGate.isEnabled()).toBe(false);
		expect(postHog.getFeatureFlagForInstance).not.toHaveBeenCalled();
	});

	it.each([
		{ flag: 'variant', expected: true },
		{ flag: 'control', expected: false },
		{ flag: true, expected: false },
		{ flag: false, expected: false },
		{ flag: undefined, expected: false },
	])(
		'turns workflow mentions on only for the flag value variant (flag: $flag)',
		async ({ flag, expected }) => {
			const { proxy, postHog, mentionsGate } = createGates();
			postHog.getFeatureFlagForInstance.mockResolvedValue(flag);
			proxy.register(mock<SkillUsage>());

			expect(await mentionsGate.isEnabled()).toBe(expected);
			expect(postHog.getFeatureFlagForInstance).toHaveBeenCalledWith(WORKFLOWS_IN_SKILLS_FLAG);
		},
	);

	it('keeps Skill Sync off while skills are off, even with the switch on', () => {
		const { syncGate } = createGates();

		expect(syncGate.isEnabled).toBe(false);
		expect(() => syncGate.assertEnabled()).toThrow(NotFoundError);
	});

	it.each([
		{ switchOn: true, expected: true },
		{ switchOn: false, expected: false },
	])(
		'turns Skill Sync on only with the switch on (switch: $switchOn)',
		({ switchOn, expected }) => {
			const { proxy, syncGate, skillSyncSettings } = createGates();
			skillSyncSettings.isEnabled.mockReturnValue(switchOn);
			proxy.register(mock<SkillUsage>());

			expect(syncGate.isEnabled).toBe(expected);
		},
	);

	it('answers 404 while the Skill Sync switch is off', () => {
		const { proxy, syncGate, skillSyncSettings } = createGates();
		proxy.register(mock<SkillUsage>());

		skillSyncSettings.isEnabled.mockReturnValue(false);
		expect(() => syncGate.assertEnabled()).toThrow(NotFoundError);

		skillSyncSettings.isEnabled.mockReturnValue(true);
		expect(() => syncGate.assertEnabled()).not.toThrow();
	});

	it('gives empty answers before the agents module registers its SkillUsage', async () => {
		const { proxy } = createGates();

		expect(await proxy.findAgents(['agent-1'])).toEqual(new Map());
		expect(await proxy.findUsage('skill-1')).toEqual({ drafts: [], pins: [], hiddenAgents: 0 });
		expect(await proxy.countUsingAgents(['skill-1'])).toEqual(new Map());
		expect(await proxy.findUsingAgentIds('skill-1')).toEqual([]);
		await expect(
			proxy.assertRenameKeepsNamesApart('skill-1', 'Old', 'New'),
		).resolves.toBeUndefined();
		expect(await proxy.findFollowingAgentIds('skill-1')).toEqual([]);
		await expect(proxy.refreshAgents(['agent-1'])).resolves.toBeUndefined();
	});

	it('skips the registered SkillUsage for an empty list', async () => {
		const { proxy } = createGates();
		const usage = mock<SkillUsage>();
		proxy.register(usage);

		expect(await proxy.findAgents([])).toEqual(new Map());
		expect(await proxy.countUsingAgents([])).toEqual(new Map());
		await proxy.refreshAgents([]);

		expect(usage.findAgents).not.toHaveBeenCalled();
		expect(usage.countUsingAgents).not.toHaveBeenCalled();
		expect(usage.refreshAgents).not.toHaveBeenCalled();
	});

	it('passes each call to the registered SkillUsage', async () => {
		const { proxy } = createGates();
		const usage = mock<SkillUsage>();
		const agents = new Map([['agent-1', { name: 'Agent', projectId: 'project-1' }]]);
		const usedBy = { drafts: [], pins: [], hiddenAgents: 2 };
		const counts = new Map([['skill-1', 3]]);
		usage.findAgents.mockResolvedValue(agents);
		usage.findUsage.mockResolvedValue(usedBy);
		usage.countUsingAgents.mockResolvedValue(counts);
		usage.findUsingAgentIds.mockResolvedValue(['agent-1']);
		usage.findFollowingAgentIds.mockResolvedValue(['agent-2']);
		proxy.register(usage);
		const ctx = { trx: undefined };

		expect(await proxy.findAgents(['agent-1'], ctx)).toBe(agents);
		expect(await proxy.findUsage('skill-1', ['project-1'], ctx)).toBe(usedBy);
		expect(await proxy.findUsage('skill-1')).toBe(usedBy);
		expect(await proxy.countUsingAgents(['skill-1'], ctx)).toBe(counts);
		expect(await proxy.findUsingAgentIds('skill-1', ctx)).toEqual(['agent-1']);
		await proxy.assertRenameKeepsNamesApart('skill-1', 'Old', 'New', ctx);
		expect(await proxy.findFollowingAgentIds('skill-1', ctx)).toEqual(['agent-2']);
		await proxy.refreshAgents(['agent-1'], 'push-ref');

		expect(usage.findAgents).toHaveBeenCalledWith(['agent-1'], ctx);
		expect(usage.findUsage).toHaveBeenCalledWith('skill-1', ['project-1'], ctx);
		expect(usage.findUsage).toHaveBeenCalledWith('skill-1', 'all', {});
		expect(usage.countUsingAgents).toHaveBeenCalledWith(['skill-1'], ctx);
		expect(usage.findUsingAgentIds).toHaveBeenCalledWith('skill-1', ctx);
		expect(usage.assertRenameKeepsNamesApart).toHaveBeenCalledWith(
			'skill-1',
			'Old',
			'New',
			ctx,
			undefined,
		);
		expect(usage.findFollowingAgentIds).toHaveBeenCalledWith('skill-1', ctx);
		expect(usage.refreshAgents).toHaveBeenCalledWith(['agent-1'], 'push-ref');
	});

	it('passes planned names to the registered SkillUsage', async () => {
		const { proxy } = createGates();
		const usage = mock<SkillUsage>();
		proxy.register(usage);
		const ctx = { trx: undefined };
		const plannedNames = new Map([['skill-2', 'Renamed']]);

		await proxy.assertRenameKeepsNamesApart('skill-1', 'Old', 'New', ctx, plannedNames);

		expect(usage.assertRenameKeepsNamesApart).toHaveBeenCalledWith(
			'skill-1',
			'Old',
			'New',
			ctx,
			plannedNames,
		);
	});
});
