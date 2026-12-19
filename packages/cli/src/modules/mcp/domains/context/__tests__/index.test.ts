import { MCP_SKILLS_EXTENSION_FLAG, type AiPreferenceDto } from '@n8n/api-types';
import { ModuleRegistry } from '@n8n/backend-common';
import { AiPreferenceService, PostHogClient, ProjectScopeService } from '@n8n/backend-services';
import { mockInstance } from '@n8n/backend-test-utils';
import type { User } from '@n8n/db';
import { mock } from 'vitest-mock-extended';

import { McpSettingsService } from '../../../mcp.settings.service';
import type { Call } from '../../../operation';
import { contextActions } from '..';
import { SkillAccessService, SkillService, SkillsGate } from '@/modules/skills';
import { AiPreferenceSettingsService } from '@/services/ai-preference-settings.service';
import { ProjectService } from '@/services/project.service.ee';

const user = mock<User>({ id: 'caller' });

async function invoke(name: string, scopes: Call['scopes'], input: unknown = {}) {
	const action = contextActions().find((entry) => entry.name === name);
	if (!action) throw new Error(`Missing action ${name}`);
	return await action.invoke(
		{ user, scopes, ctx: {}, signal: new AbortController().signal },
		input,
	);
}

describe('Instance context', () => {
	const projects = mockInstance(ProjectService);
	const preferences = mockInstance(AiPreferenceService);
	const settings = mockInstance(McpSettingsService);
	const skills = mockInstance(SkillService);
	const skillAccess = mockInstance(SkillAccessService);
	const projectAccess = mockInstance(ProjectScopeService);
	const flags = mockInstance(PostHogClient);
	const registry = mockInstance(ModuleRegistry);
	mockInstance(SkillsGate, { isEnabled: true });
	mockInstance(AiPreferenceSettingsService, { isEnabled: true });

	beforeEach(() => {
		vi.clearAllMocks();
		registry.isActive.mockReturnValue(true);
		flags.getFeatureFlags.mockResolvedValue({ [MCP_SKILLS_EXTENSION_FLAG]: true });
		settings.getSettings.mockResolvedValue({
			mcpAccessEnabled: true,
			autoExposeNewWorkflows: false,
			preferencesEnabled: true,
			skillsEnabled: true,
		});
	});

	it('returns the caller’s project ID and team projects without loading preferences for a project grant', async () => {
		projects.getMyProjects.mockResolvedValue([
			mock({ id: 'team', name: 'Sales', type: 'team' }),
			mock({ id: 'personal', name: 'Private', type: 'personal' }),
		]);
		projects.getPersonalProject.mockResolvedValue(mock({ id: 'personal' }));

		await expect(invoke('get_instance_context', ['project:list'])).resolves.toEqual({
			defaultProjectId: 'personal',
			projects: [
				{ id: 'team', name: 'Sales', type: 'team' },
				{ id: 'personal', name: 'Personal', type: 'personal' },
			],
		});
		expect(preferences.getApplicableAcrossProjects).not.toHaveBeenCalled();
	});

	it.each([true, false])(
		'returns only a valid workflow target for creators (allowed: %s)',
		async (allowed) => {
			projects.getPersonalProject.mockResolvedValue(mock({ id: 'mine' }));
			projectAccess.hasScopes.mockResolvedValue(allowed);
			await expect(invoke('get_instance_context', ['workflow:create'])).resolves.toEqual(
				allowed ? { defaultProjectId: 'mine' } : {},
			);
			expect(projects.getMyProjects).not.toHaveBeenCalled();
		},
	);

	it('returns applicable text without project details on a preference grant', async () => {
		preferences.getApplicableAcrossProjects.mockResolvedValue({
			instance: [],
			user: [{ id: 'one', content: 'Use English' }],
			projects: [{ id: 'sales', name: 'Sales', items: [{ id: 'two', content: 'Use EUR' }] }],
		});

		await expect(invoke('get_instance_context', ['aiPreference:read'])).resolves.toEqual({
			preferences: {
				instance: [],
				user: [{ id: 'one', content: 'Use English' }],
				projects: [{ projectId: 'sales', items: [{ id: 'two', content: 'Use EUR' }] }],
			},
		});
		expect(projects.getMyProjects).not.toHaveBeenCalled();
	});

	it('hides saved preference content from list grants and returns only target metadata', async () => {
		preferences.list.mockResolvedValue({
			count: 1,
			data: [
				mock<AiPreferenceDto>({
					id: 'one',
					content: 'Use English',
					userId: 'caller',
					projectId: null,
					updatedAt: '2026-01-01',
				}),
			],
		});
		await expect(invoke('list_ai_preferences', ['aiPreference:list'])).resolves.toEqual({
			count: 1,
			data: [{ id: 'one', scope: 'user', userId: 'caller', updatedAt: '2026-01-01' }],
		});
	});

	it('creates a project preference as the caller with the MCP source', async () => {
		preferences.create.mockResolvedValue(mock({ id: 'saved' }));
		await expect(
			invoke('create_ai_preference', ['aiPreference:create'], {
				scope: 'project',
				projectId: 'team',
				content: ' Use EUR ',
			}),
		).resolves.toEqual({ id: 'saved' });
		expect(preferences.create).toHaveBeenCalledWith(
			user,
			{ scope: 'project', projectId: 'team', content: 'Use EUR' },
			'mcp',
		);
	});

	it('returns skill summaries without instructions or reference data for a list grant', async () => {
		skills.listForMcp.mockResolvedValue({
			count: 1,
			skills: [
				{
					id: 's',
					versionId: 'v',
					content: {
						id: 's',
						versionId: 'v',
						projectId: 'p',
						skill: {
							name: 'Sales',
							description: 'Sales data',
							instructions: 'Use filters',
							references: [{ path: 'doc.md', content: 'Text' }],
						},
					},
				},
			],
		});
		await expect(invoke('get_instance_context', ['skill:list'])).resolves.toEqual({
			skills: {
				count: 1,
				data: [{ id: 's', projectId: 'p', name: 'Sales', description: 'Sales data' }],
			},
		});
		expect(preferences.getApplicableAcrossProjects).not.toHaveBeenCalled();
	});

	it('omits disabled extensions even with both grants', async () => {
		settings.getSettings.mockResolvedValue({
			mcpAccessEnabled: true,
			autoExposeNewWorkflows: false,
			preferencesEnabled: false,
			skillsEnabled: false,
		});
		await expect(
			invoke('get_instance_context', ['aiPreference:read', 'skill:list']),
		).resolves.toEqual({});
		expect(preferences.getApplicableAcrossProjects).not.toHaveBeenCalled();
		expect(skills.listForMcp).not.toHaveBeenCalled();
	});

	it('checks the feature flag before validating skill input', async () => {
		flags.getFeatureFlags.mockResolvedValue({});
		await expect(invoke('get_skill', ['skill:read'], {})).rejects.toThrow('not available');
		await expect(invoke('get_instance_context', ['skill:list'])).resolves.toEqual({});
		expect(skills.listForMcp).not.toHaveBeenCalled();
	});

	it('does not return skill contents when the owner has not enabled MCP', async () => {
		skills.get.mockResolvedValue(mock({ availableToMCP: false }));
		await expect(invoke('get_skill', ['skill:read'], { skillId: 's' })).rejects.toThrow(
			'Skill not found',
		);
	});

	it('continues reading a reference without returning other files', async () => {
		skills.readFileForMcp.mockResolvedValue({
			id: 's',
			name: 'Sales',
			projectId: 'p',
			file: { path: 'doc.md', content: 'First second' },
		});
		await expect(
			invoke('get_skill_file', ['skill:read'], { skillId: 's', path: 'doc.md', offset: 6 }),
		).resolves.toEqual({ path: 'doc.md', characterCount: 12, content: 'second' });
	});

	it.each(['update', 'delete'] as const)(
		'keeps skills unavailable to MCP out of %s operations',
		async (verb) => {
			skillAccess.requireAccess.mockResolvedValue(mock({ availableToMCP: false }));
			const input =
				verb === 'update' ? { skillId: 's', baseSkillHash: 'old', name: 'New' } : { skillId: 's' };
			await expect(invoke(`${verb}_skill`, [`skill:${verb}`], input)).rejects.toThrow(
				'Skill not found',
			);
			expect(skills[verb]).not.toHaveBeenCalled();
		},
	);
});
