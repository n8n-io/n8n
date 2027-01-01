import type { SkillDetail } from '@n8n/api-types';
import { createTestingPinia } from '@pinia/testing';
import { flushPromises } from '@vue/test-utils';
import { effectScope, ref } from 'vue';

import { SKILL_UPDATE_CHECK_INTERVAL } from '@/app/constants/durations';
import { getSkillDetail } from '@/features/agents/composables/useAgentApi';
import { useSkillUpdates } from '@/features/shared/skills/useSkillUpdates';

vi.mock('@/features/agents/composables/useAgentApi', () => ({ getSkillDetail: vi.fn() }));

const skill = { name: 'Tone', description: 'Writing style', instructions: 'Be brief.' };
const latest = { id: 'skill-1', skillHash: 'hash-2', latestVersion: 2, skill } as SkillDetail;
let scope: ReturnType<typeof effectScope>;

function setup(overrides: Partial<Parameters<typeof useSkillUpdates>[0]> = {}) {
	return scope.run(() =>
		useSkillUpdates({
			skillId: 'skill-1',
			baseline: skill,
			skillHash: 'hash-1',
			enabled: true,
			busy: false,
			...overrides,
		}),
	)!;
}

beforeEach(() => {
	vi.clearAllMocks();
	createTestingPinia();
	vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
	scope = effectScope();
	vi.mocked(getSkillDetail).mockResolvedValue(latest);
});

afterEach(() => {
	scope.stop();
	vi.useRealTimers();
});

it('keeps the saved baseline when only the display content changes', async () => {
	const { update, checkForUpdates } = setup({
		skillHash: 'hash-2',
		baseline: { ...skill, instructions: 'Display name changed' },
	});
	await checkForUpdates();
	expect(update.value).toBeUndefined();
});

it('keeps an update notice when a later background check fails', async () => {
	const { update, checkForUpdates } = setup();
	await checkForUpdates();
	expect(update.value).toEqual(latest);
	vi.mocked(getSkillDetail).mockRejectedValue(new Error('Offline'));
	await checkForUpdates();
	expect(update.value).toEqual(latest);
});

it('checks visible editors and stops requests when the editor closes', async () => {
	const { update } = setup();
	await vi.advanceTimersByTimeAsync(SKILL_UPDATE_CHECK_INTERVAL);
	expect(update.value).toEqual(latest);
	scope.stop();
	vi.mocked(getSkillDetail).mockClear();
	window.dispatchEvent(new Event('focus'));
	await vi.advanceTimersByTimeAsync(SKILL_UPDATE_CHECK_INTERVAL);
	expect(getSkillDetail).not.toHaveBeenCalled();
});

it('waits while the tab is hidden and checks again when it becomes visible', async () => {
	const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
	const { update } = setup();
	await vi.advanceTimersByTimeAsync(SKILL_UPDATE_CHECK_INTERVAL);
	expect(getSkillDetail).not.toHaveBeenCalled();
	expect(update.value).toBeUndefined();
	visibility.mockReturnValue('visible');
	document.dispatchEvent(new Event('visibilitychange'));
	await flushPromises();
	expect(update.value).toEqual(latest);
});

it('ignores an old check after the editor accepts a new baseline', async () => {
	const pending = Promise.withResolvers<SkillDetail>();
	vi.mocked(getSkillDetail).mockReturnValueOnce(pending.promise);
	const skillHash = ref('hash-1');
	const { update, checkForUpdates } = setup({ skillHash });
	const check = checkForUpdates();
	skillHash.value = 'hash-3';
	pending.resolve(latest);
	await check;
	expect(update.value).toBeUndefined();
});

it('ignores checks that overlap a save and waits until the save finishes', async () => {
	const pending = Promise.withResolvers<SkillDetail>();
	vi.mocked(getSkillDetail).mockReturnValueOnce(pending.promise);
	const busy = ref(false);
	const { update, checkForUpdates } = setup({ busy });
	const check = checkForUpdates();
	busy.value = true;
	pending.resolve(latest);
	await check;
	await vi.advanceTimersByTimeAsync(SKILL_UPDATE_CHECK_INTERVAL);
	expect(update.value).toBeUndefined();
	expect(getSkillDetail).toHaveBeenCalledTimes(1);
	busy.value = false;
	await checkForUpdates();
	expect(update.value).toEqual(latest);
});
