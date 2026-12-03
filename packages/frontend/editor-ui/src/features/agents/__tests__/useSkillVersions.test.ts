import { ref } from 'vue';
import { createTestingPinia } from '@pinia/testing';
import { setActivePinia } from 'pinia';
import type { SkillVersionDetail } from '@n8n/api-types';

import { useSkillVersions } from '../composables/useSkillVersions';

const { getSkillVersion, listSkillVersions } = vi.hoisted(() => ({
	getSkillVersion: vi.fn(),
	listSkillVersions: vi.fn(),
}));
vi.mock('../composables/useAgentApi', () => ({ getSkillVersion, listSkillVersions }));
vi.mock('@n8n/composables/useToast', () => ({ useToast: () => ({ showError: vi.fn() }) }));

function detail(version: number): SkillVersionDetail {
	return {
		id: `id-${version}`,
		version,
		createdBy: null,
		createdAt: '2026-10-20T00:00:00.000Z',
		skill: { name: 'Tone', description: `v${version}`, instructions: 'Be brief.' },
	};
}

describe('useSkillVersions', () => {
	beforeEach(() => {
		setActivePinia(createTestingPinia());
		vi.clearAllMocks();
		listSkillVersions.mockResolvedValue([detail(3), detail(2), detail(1)]);
	});

	it('keeps the version the user opened last when an earlier answer arrives later', async () => {
		let answerFirst: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion
			.mockImplementationOnce(async () => await new Promise((resolve) => (answerFirst = resolve)))
			.mockResolvedValueOnce(detail(2));
		const { viewedVersion, loadVersions, openVersion } = useSkillVersions('tone');
		await loadVersions();

		const slow = openVersion(1);
		await openVersion(2);
		answerFirst(detail(1));
		await slow;

		expect(viewedVersion.value?.version).toBe(2);
	});

	it('loads the version list again for another skill', async () => {
		const skillId = { value: 'tone' };
		const { versions, loadVersions } = useSkillVersions(() => skillId.value);
		await loadVersions();
		listSkillVersions.mockResolvedValueOnce([detail(1)]);

		skillId.value = 'voice';
		await loadVersions();

		expect(listSkillVersions).toHaveBeenLastCalledWith(expect.anything(), 'voice');
		expect(versions.value?.map((version) => version.version)).toEqual([1]);
	});

	it('keeps the version details of one skill apart from another skill', async () => {
		getSkillVersion.mockImplementation(async (_context: unknown, skillId: string) => ({
			...detail(1),
			skill: { name: skillId, description: '', instructions: '' },
		}));
		const skillId = { value: 'tone' };
		const { fetchVersion } = useSkillVersions(() => skillId.value);

		const first = await fetchVersion(1);
		skillId.value = 'voice';
		const second = await fetchVersion(1);

		expect(first?.skill.name).toBe('tone');
		expect(second?.skill.name).toBe('voice');
	});

	it('does not reopen preview when an in-flight openVersion resolves after closeVersion', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion.mockImplementationOnce(
			async () => await new Promise((resolve) => (answer = resolve)),
		);
		const { viewedVersion, loadVersions, openVersion, closeVersion } = useSkillVersions('tone');
		await loadVersions();

		const pending = openVersion(1);
		closeVersion();
		answer(detail(1));
		await pending;

		expect(viewedVersion.value).toBeNull();
	});

	it('ignores an in-flight openVersion response after switching skills', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion.mockImplementationOnce(
			async () => await new Promise((resolve) => (answer = resolve)),
		);
		const skillId = { value: 'tone' };
		const { viewedVersion, loadVersions, openVersion } = useSkillVersions(() => skillId.value);
		await loadVersions();

		const pending = openVersion(1);
		skillId.value = 'voice';
		answer(detail(1));
		await pending;

		expect(viewedVersion.value).toBeNull();
	});

	it('does not reopen compare mode when an in-flight compareVersions resolves after closeComparison', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion
			.mockImplementationOnce(async () => await new Promise((resolve) => (answer = resolve)))
			.mockResolvedValueOnce(detail(2));
		const { comparison, loadVersions, compareVersions, closeComparison } = useSkillVersions('tone');
		await loadVersions();

		const pending = compareVersions(1, 2);
		closeComparison();
		answer(detail(1));
		await pending;

		expect(comparison.value).toBeNull();
	});

	it('ignores an in-flight compareVersions response after switching skills', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion
			.mockImplementationOnce(async () => await new Promise((resolve) => (answer = resolve)))
			.mockResolvedValueOnce(detail(2));
		const skillId = { value: 'tone' };
		const { comparison, loadVersions, compareVersions } = useSkillVersions(() => skillId.value);
		await loadVersions();

		const pending = compareVersions(1, 2);
		skillId.value = 'voice';
		answer(detail(1));
		await pending;

		expect(comparison.value).toBeNull();
	});

	it('ignores an in-flight openVersion response after switching skills and returning (A -> B -> A)', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion.mockImplementationOnce(
			async () => await new Promise((resolve) => (answer = resolve)),
		);
		const skillId = ref('tone');
		const { viewedVersion, loadVersions, openVersion } = useSkillVersions(skillId);
		await loadVersions();

		const pending = openVersion(1);
		skillId.value = 'voice';
		skillId.value = 'tone';
		answer(detail(1));
		await pending;

		expect(viewedVersion.value).toBeNull();
	});

	it('ignores an in-flight compareVersions response after switching skills and returning (A -> B -> A)', async () => {
		let answer: (value: SkillVersionDetail) => void = () => {};
		getSkillVersion
			.mockImplementationOnce(async () => await new Promise((resolve) => (answer = resolve)))
			.mockResolvedValueOnce(detail(2));
		const skillId = ref('tone');
		const { comparison, loadVersions, compareVersions } = useSkillVersions(skillId);
		await loadVersions();

		const pending = compareVersions(1, 2);
		skillId.value = 'voice';
		skillId.value = 'tone';
		answer(detail(1));
		await pending;

		expect(comparison.value).toBeNull();
	});
});
