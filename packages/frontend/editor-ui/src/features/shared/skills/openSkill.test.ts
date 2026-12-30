import { SKILL_NAME_TAKEN_MESSAGE, type SkillDetail } from '@n8n/api-types';
import { ResponseError } from '@n8n/rest-api-client';
import { createTestingPinia } from '@pinia/testing';

import { mockedStore } from '@/__tests__/utils';
import { useUIStore } from '@/app/stores/ui.store';
import type { AgentSkillModalData } from '@/features/agents/components/AgentSkillModal.vue';
import { AGENT_SKILL_MODAL_KEY } from '@/features/agents/constants';
import { useSkillsStore } from '@/features/settings/context/skills.store';
import { openSkill } from '@/features/shared/skills/openSkill';

const { showError } = vi.hoisted(() => ({ showError: vi.fn() }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError }) }));

const SKILL = { name: 'Brand voice', description: 'Write in our voice', instructions: 'Be short.' };

function detail(overrides: Partial<SkillDetail> = {}): SkillDetail {
	return {
		id: 'skill-1',
		name: SKILL.name,
		description: SKILL.description,
		scope: 'instance',
		projectId: null,
		projectName: null,
		projectType: null,
		projectIcon: null,
		canEdit: true,
		canDelete: true,
		latestVersion: 3,
		skill: SKILL,
		skillHash: 'hash-1',
		usedBy: { drafts: [], pins: [], hiddenAgents: 0 },
		syncedFrom: null,
		...overrides,
	} as SkillDetail;
}

/** Opens the skill and returns the data that the modal gets. */
async function open(options: Parameters<typeof openSkill>[0] = { skillId: 'skill-1' }) {
	const uiStore = mockedStore(useUIStore);
	expect(await openSkill(options)).toBe(true);
	expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
	const [{ name, data }] = uiStore.openModalWithData.mock.calls[0];
	expect(name).toBe(AGENT_SKILL_MODAL_KEY);
	return data as AgentSkillModalData;
}

describe('openSkill', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		createTestingPinia();
	});

	it('opens the skill editor with the content, scope and versions of the skill', async () => {
		mockedStore(useSkillsStore).fetchSkill.mockResolvedValue(detail());

		const data = await open();

		expect(mockedStore(useSkillsStore).fetchSkill).toHaveBeenCalledWith('skill-1');
		expect(data).toMatchObject({
			skillId: 'skill-1',
			skill: SKILL,
			readOnly: false,
			initialScope: 'instance',
			latestVersion: 3,
			showOpenInHub: true,
		});
		expect(data.scopeOptions).toEqual([expect.objectContaining({ value: 'instance' })]);
		expect(data.onRemove).toBeUndefined();
	});

	it('gives a project skill its project as the scope', async () => {
		mockedStore(useSkillsStore).fetchSkill.mockResolvedValue(
			detail({ scope: 'project', projectId: 'p1', projectName: 'Marketing', projectType: 'team' }),
		);

		const data = await open();

		expect(data.initialScope).toBe('project:p1');
		expect(data.scopeOptions).toEqual([
			expect.objectContaining({ value: 'project:p1', label: 'Marketing' }),
		]);
	});

	it('shows a skill that the user cannot edit as read-only', async () => {
		mockedStore(useSkillsStore).fetchSkill.mockResolvedValue(detail({ canEdit: false }));

		const data = await open();

		expect(data.readOnly).toBe(true);
	});

	it('returns false and opens nothing when the skill cannot load', async () => {
		const uiStore = mockedStore(useUIStore);
		mockedStore(useSkillsStore).fetchSkill.mockRejectedValue(new Error('Forbidden'));

		expect(await openSkill({ skillId: 'skill-1' })).toBe(false);
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
	});

	it('opens only the newest skill when two loads overlap', async () => {
		const uiStore = mockedStore(useUIStore);
		let finishFirst: (value: SkillDetail) => void = () => {};
		mockedStore(useSkillsStore)
			.fetchSkill.mockImplementationOnce(
				async () => await new Promise<SkillDetail>((resolve) => (finishFirst = resolve)),
			)
			.mockResolvedValueOnce(detail({ id: 'skill-2' }));

		const first = openSkill({ skillId: 'skill-1' });
		expect(await openSkill({ skillId: 'skill-2' })).toBe(true);
		finishFirst(detail());

		// The replaced call needs no fallback from the caller, so it does not resolve false.
		expect(await first).toBe(true);
		expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
		expect(uiStore.openModalWithData.mock.calls[0][0].data).toMatchObject({ skillId: 'skill-2' });
	});

	it('asks for no fallback when a replaced load fails', async () => {
		const uiStore = mockedStore(useUIStore);
		let failFirst: (error: Error) => void = () => {};
		mockedStore(useSkillsStore)
			.fetchSkill.mockImplementationOnce(
				async () => await new Promise<SkillDetail>((_, reject) => (failFirst = reject)),
			)
			.mockResolvedValueOnce(detail({ id: 'skill-2' }));

		const first = openSkill({ skillId: 'skill-1' });
		await openSkill({ skillId: 'skill-2' });
		failFirst(new Error('Forbidden'));

		expect(await first).toBe(true);
		expect(uiStore.openModalWithData).toHaveBeenCalledTimes(1);
	});

	it('opens nothing when the caller goes away before the skill loads', async () => {
		const uiStore = mockedStore(useUIStore);
		const caller = new AbortController();
		let finish: (value: SkillDetail) => void = () => {};
		mockedStore(useSkillsStore).fetchSkill.mockImplementationOnce(
			async () => await new Promise<SkillDetail>((resolve) => (finish = resolve)),
		);

		const opened = openSkill({ skillId: 'skill-1', signal: caller.signal });
		caller.abort();
		finish(detail());

		// The caller is gone, so it needs no fallback.
		expect(await opened).toBe(true);
		expect(uiStore.openModalWithData).not.toHaveBeenCalled();
	});

	it('adds the remove action of the caller with its label', async () => {
		mockedStore(useSkillsStore).fetchSkill.mockResolvedValue(detail());
		const onRemove = vi.fn();

		const data = await open({ skillId: 'skill-1', onRemove, removeLabel: 'Remove from server' });
		await data.onRemove?.('skill-1');

		expect(data.removeLabel).toBe('Remove from server');
		expect(onRemove).toHaveBeenCalledTimes(1);
	});

	it('passes the attachment controls of an MCP server to the editor', async () => {
		mockedStore(useSkillsStore).fetchSkill.mockResolvedValue(detail());
		const onAttach = vi.fn();
		const getAttachedSkills = () => [{ id: 'skill-1', name: 'Brand voice' }];

		const data = await open({
			skillId: 'skill-1',
			onAttach,
			onRemove: vi.fn(),
			getAttachedSkills,
		});
		await data.onAttach?.({
			id: 'skill-1',
			name: 'Brand voice',
			description: 'Write in our voice',
			scope: 'instance',
		});

		expect(data).toMatchObject({
			skillRefsEnabled: true,
			pickerTarget: 'mcp_server',
			getAttachedSkills,
		});
		expect(onAttach).toHaveBeenCalledWith('skill-1');
	});

	it('saves the content with the hash of each save, so a restore can save again', async () => {
		const skillsStore = mockedStore(useSkillsStore);
		skillsStore.fetchSkill.mockResolvedValue(detail());
		skillsStore.saveSkill.mockResolvedValue({
			id: 'skill-1',
			versionId: 'v4',
			version: 4,
			created: true,
			skill: SKILL,
			skillHash: 'hash-2',
		});
		const data = await open();

		expect(await data.onConfirm({ skill: { ...SKILL, name: 'Brand tone' } })).toBeUndefined();
		await data.onConfirm({ skill: SKILL });

		expect(skillsStore.saveSkill).toHaveBeenNthCalledWith(1, 'skill-1', {
			name: 'Brand tone',
			description: SKILL.description,
			instructions: SKILL.instructions,
			references: [],
			baseSkillHash: 'hash-1',
		});
		expect(skillsStore.saveSkill).toHaveBeenNthCalledWith(
			2,
			'skill-1',
			expect.objectContaining({ baseSkillHash: 'hash-2' }),
		);
	});

	it('keeps the editor open with a name error when the name is taken', async () => {
		const skillsStore = mockedStore(useSkillsStore);
		skillsStore.fetchSkill.mockResolvedValue(detail());
		skillsStore.saveSkill.mockRejectedValue(
			new ResponseError(SKILL_NAME_TAKEN_MESSAGE, { httpStatusCode: 409 }),
		);
		const data = await open();

		expect(await data.onConfirm({ skill: SKILL })).toEqual({
			saved: false,
			nameError: expect.any(String),
		});
		expect(showError).not.toHaveBeenCalled();
	});

	it('saves against the version that the user loaded with Refresh', async () => {
		const skillsStore = mockedStore(useSkillsStore);
		skillsStore.fetchSkill.mockResolvedValue(detail());
		skillsStore.saveSkill.mockResolvedValue({
			id: 'skill-1',
			versionId: 'v5',
			version: 5,
			created: true,
			skill: SKILL,
			skillHash: 'hash-5',
		});
		const data = await open();
		data.onRefresh?.(detail({ skillHash: 'hash-4' }));

		expect(await data.onConfirm({ skill: SKILL })).toBeUndefined();
		expect(skillsStore.saveSkill).toHaveBeenCalledWith('skill-1', {
			...SKILL,
			references: [],
			baseSkillHash: 'hash-4',
		});
	});
});
