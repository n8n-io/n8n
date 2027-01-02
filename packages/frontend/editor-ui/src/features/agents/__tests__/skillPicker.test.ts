import { SKILL_NAME_TAKEN_MESSAGE } from '@n8n/api-types';
import type { SkillPickerOptions } from '@n8n/frontend-module-sdk';
import { ResponseError } from '@n8n/rest-api-client';
import { useRBACStore } from '@n8n/stores/rbac.store';
import { createTestingPinia } from '@pinia/testing';

import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalData } from '@/features/agents/components/AgentSkillModal.vue';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import { openSkillPicker } from '@/features/agents/skillPicker';
import { useProjectsStore } from '@/features/collaboration/projects/projects.store';
import type { Project, ProjectListItem } from '@/features/collaboration/projects/projects.types';

const { createSkill, saveSkill, getNewSkillName, showError } = vi.hoisted(() => ({
	createSkill: vi.fn(),
	saveSkill: vi.fn(),
	getNewSkillName: vi.fn(),
	showError: vi.fn(),
}));
vi.mock('@/features/settings/context/skills.api', () => ({ createSkill, saveSkill }));
vi.mock('@/features/agents/composables/useAgentApi', () => ({ getNewSkillName }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const SKILL = { name: 'Brand voice', description: 'Write in our voice', instructions: 'Be short.' };

function options(overrides: Partial<SkillPickerOptions> = {}): SkillPickerOptions {
	return {
		target: 'mcp_server',
		projectId: 'p1',
		listSkills: vi.fn().mockResolvedValue([]),
		getAttachedSkills: () => [],
		onAttach: vi.fn().mockResolvedValue(undefined),
		...overrides,
	};
}

/** Opens the picker and returns the data that the modal gets. */
function open(pickerOptions: SkillPickerOptions): AgentSkillModalData {
	const uiStore = mockedStore(useUIStore);
	openSkillPicker(pickerOptions);
	expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
	const [{ name, data }] = uiStore.openModalWithData.mock.calls[0];
	expect(name).toBe(AGENT_SKILL_MODAL_KEY);
	return data as AgentSkillModalData;
}

describe('openSkillPicker', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia({ stubActions: false });
	});

	it('opens the picker of the agent builder for the server, with its project and skills', async () => {
		mockedStore(useProjectsStore).myProjects = [
			{ id: 'p1', name: 'Marketing', type: 'team' },
		] as ProjectListItem[];
		mockedStore(useRBACStore).hasScope.mockReturnValue(true);
		const listSkills = vi.fn().mockResolvedValue([]);
		const getAttachedSkills = () => [{ id: 's1', name: 'Brand voice' }];
		const onAttach = vi.fn().mockResolvedValue(undefined);
		const onRemove = vi.fn();

		const data = open(options({ listSkills, getAttachedSkills, onAttach, onRemove }));

		expect(data).toMatchObject({
			projectId: 'p1',
			projectLabel: 'Marketing',
			pickerTarget: 'mcp_server',
			skillRefsEnabled: true,
			canCreateInstanceSkills: true,
			listSkills,
			getAttachedSkills,
		});
		expect(data).not.toHaveProperty('agentId');
		await data.onAttach?.({ id: 's2', name: 'SQL', description: '', scope: 'instance' });
		expect(onAttach).toHaveBeenCalledWith('s2');
		await data.onRemove?.('s1');
		expect(onRemove).toHaveBeenCalledWith('s1');
	});

	it('names a personal project as the agent builder does', () => {
		mockedStore(useProjectsStore).personalProject = {
			id: 'p1',
			name: 'Jane Doe <jane@example.com>',
			type: 'personal',
		} as Project;

		expect(open(options()).projectLabel).toBe('Personal');
	});

	it.each([
		['project', { scope: 'project', projectId: 'p1' }],
		['instance', { scope: 'instance' }],
	] as const)(
		'creates a skill available to the %s and adds it to the server',
		async (availableTo, scope) => {
			createSkill.mockResolvedValue({ id: 'new-skill' });
			const onAttach = vi.fn().mockResolvedValue(undefined);
			const data = open(options({ onAttach }));

			const result = await data.onConfirm({
				skill: { ...SKILL, allowedTools: ['x'] },
				availableTo,
				method: 'manual',
			});

			expect(createSkill).toHaveBeenCalledWith(expect.anything(), {
				...scope,
				skill: SKILL,
				method: 'manual',
			});
			expect(onAttach).toHaveBeenCalledWith('new-skill');
			expect(result).toEqual({ saved: true, skillId: 'new-skill' });
		},
	);

	it('saves a previewed skill without creating or attaching a copy', async () => {
		createSkill.mockResolvedValue({ id: 'copy' });
		saveSkill.mockResolvedValue({ id: 'skill-1', skill: SKILL, skillHash: 'hash-new' });
		const onAttach = vi.fn().mockResolvedValue(undefined);
		const data = open(options({ onAttach }));

		const result = await data.onConfirm({
			id: 'skill-1',
			baseSkillHash: 'hash-old',
			skill: { ...SKILL, instructions: 'Be concise.', allowedTools: ['x'] },
		});

		expect(saveSkill).toHaveBeenCalledWith(expect.anything(), 'skill-1', {
			...SKILL,
			instructions: 'Be concise.',
			references: [],
			baseSkillHash: 'hash-old',
		});
		expect(result).toEqual({ saved: true, skillId: 'skill-1', skillHash: 'hash-new' });
		expect(createSkill).not.toHaveBeenCalled();
		expect(onAttach).not.toHaveBeenCalled();
	});

	it('refuses to save a previewed skill without its base hash', async () => {
		createSkill.mockResolvedValue({ id: 'copy' });
		const onAttach = vi.fn().mockResolvedValue(undefined);
		const data = open(options({ onAttach }));

		const result = await data.onConfirm({ id: 'skill-1', skill: SKILL });

		expect(result).toEqual({ saved: false });
		expect(saveSkill).not.toHaveBeenCalled();
		expect(createSkill).not.toHaveBeenCalled();
		expect(onAttach).not.toHaveBeenCalled();
	});

	it('shows the save error when saving a previewed skill fails', async () => {
		const failure = new Error('Server down');
		saveSkill.mockRejectedValue(failure);
		const onAttach = vi.fn().mockResolvedValue(undefined);
		const data = open(options({ onAttach }));

		const result = await data.onConfirm({
			id: 'skill-1',
			baseSkillHash: 'hash-old',
			skill: SKILL,
		});

		expect(result).toEqual({ saved: false });
		expect(showError).toHaveBeenCalledWith(failure, 'Could not save the skill');
		expect(createSkill).not.toHaveBeenCalled();
		expect(onAttach).not.toHaveBeenCalled();
	});

	it('keeps the modal open with a name error when the scope has the name', async () => {
		createSkill.mockRejectedValue(
			new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
		);
		const onAttach = vi.fn();
		const data = open(options({ onAttach }));

		const result = await data.onConfirm({ skill: SKILL, availableTo: 'project' });

		expect(result).toEqual({ saved: false, nameError: expect.any(String) });
		expect(onAttach).not.toHaveBeenCalled();
		expect(showError).not.toHaveBeenCalled();
	});

	it('shows an error and keeps the modal open when the create fails', async () => {
		const failure = new Error('Server down');
		createSkill.mockRejectedValue(failure);
		const onAttach = vi.fn();
		const data = open(options({ onAttach }));

		const result = await data.onConfirm({ skill: SKILL, availableTo: 'project' });

		expect(result).toEqual({ saved: false });
		expect(showError).toHaveBeenCalledWith(failure, expect.any(String));
		expect(onAttach).not.toHaveBeenCalled();
	});

	it('asks the server for a default name in the scope that the user picks', async () => {
		getNewSkillName.mockResolvedValue('New skill 2');
		const data = open(options());

		await expect(data.getDefaultName?.('instance')).resolves.toBe('New skill 2');
		expect(getNewSkillName).toHaveBeenCalledWith(expect.anything(), {
			scope: 'instance',
			name: expect.any(String),
		});
	});
});
