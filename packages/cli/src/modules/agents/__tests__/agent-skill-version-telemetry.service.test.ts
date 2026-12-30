import type { TelemetryProxy } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import { TELEMETRY_EVENT } from '@n8n/telemetry';
import { mock } from 'vitest-mock-extended';

import type { SkillRuntimeService } from '@n8n/backend-module-skills';

import {
	AgentSkillVersionTelemetryService,
	diffSkillVersionChanges,
} from '../agent-skill-version-telemetry.service';

type RuntimeVersionResolver = Awaited<ReturnType<SkillRuntimeService['runtimeVersions']>>;
type RuntimeVersion = NonNullable<ReturnType<RuntimeVersionResolver>>;

const PIN_V1 = '11111111-1111-4111-8111-111111111111';
const PIN_V2 = '22222222-2222-4222-8222-222222222222';
const PIN_V3 = '33333333-3333-4333-8333-333333333333';

function makeRuntimeVersions(
	byRef: Record<string, RuntimeVersion>,
): (ref: { id: string; versionId?: string | null }) => RuntimeVersion | undefined {
	return (ref) => byRef[`${ref.id}:${ref.versionId ?? 'latest'}`];
}

describe('diffSkillVersionChanges', () => {
	it('detects pin from latest, change pin, return to latest, and pin on attach', () => {
		const transitions = diffSkillVersionChanges(
			[
				{ type: 'skill', id: 'pinned-from-latest' },
				{ type: 'skill', id: 'repinned', versionId: PIN_V1 },
				{ type: 'skill', id: 'returned-to-latest', versionId: PIN_V2 },
				{ type: 'skill', id: 'unchanged-pinned', versionId: PIN_V1 },
				{ type: 'skill', id: 'unchanged-latest' },
				{ type: 'skill', id: 'removed-pinned', versionId: PIN_V1 },
			],
			[
				{ type: 'skill', id: 'pinned-from-latest', versionId: PIN_V2 },
				{ type: 'skill', id: 'repinned', versionId: PIN_V3 },
				{ type: 'skill', id: 'returned-to-latest' },
				{ type: 'skill', id: 'unchanged-pinned', versionId: PIN_V1 },
				{ type: 'skill', id: 'unchanged-latest' },
				{ type: 'skill', id: 'attached-pinned', versionId: PIN_V1 },
				{ type: 'skill', id: 'attached-latest' },
			],
		);

		expect(transitions).toEqual([
			{
				skillId: 'pinned-from-latest',
				action: 'pin',
				previousSelection: 'latest',
				selection: 'pinned',
				nextVersionId: PIN_V2,
			},
			{
				skillId: 'repinned',
				action: 'change_pin',
				previousSelection: 'pinned',
				selection: 'pinned',
				previousVersionId: PIN_V1,
				nextVersionId: PIN_V3,
			},
			{
				skillId: 'returned-to-latest',
				action: 'use_latest',
				previousSelection: 'pinned',
				selection: 'latest',
				previousVersionId: PIN_V2,
			},
			{
				skillId: 'attached-pinned',
				action: 'pin',
				previousSelection: 'unattached',
				selection: 'pinned',
				nextVersionId: PIN_V1,
			},
		]);
	});
});

describe('AgentSkillVersionTelemetryService', () => {
	function makeService() {
		const telemetry = mock<TelemetryProxy>();
		const skillRuntime = mock<SkillRuntimeService>();
		const logger = mockLogger();
		const service = new AgentSkillVersionTelemetryService(telemetry, skillRuntime, logger);
		return { service, telemetry, skillRuntime, logger };
	}

	describe('collectDraftSkillPinState', () => {
		it('reports deduplicated zero-pinned counts without querying the database when no skill is pinned', async () => {
			const { service, skillRuntime } = makeService();

			expect(await service.collectDraftSkillPinState(undefined)).toEqual({
				draft_skill_count: 0,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});
			expect(await service.collectDraftSkillPinState([])).toEqual({
				draft_skill_count: 0,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});
			expect(
				await service.collectDraftSkillPinState([
					{ type: 'skill', id: 's1' },
					{ type: 'skill', id: 's2' },
					{ type: 'skill', id: 's1', versionId: PIN_V1 },
				]),
			).toEqual({
				draft_skill_count: 2,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});
			expect(skillRuntime.runtimeVersions).not.toHaveBeenCalled();
		});

		it('counts attached, pinned, and outdated pinned draft skills', async () => {
			const { service, skillRuntime } = makeService();
			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					'latest-only:latest': { version: 3, pinned: false, latest: 3 },
					[`pinned-current:${PIN_V3}`]: { version: 3, pinned: true, latest: 3 },
					[`pinned-older:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
				}),
			);

			const state = await service.collectDraftSkillPinState([
				{ type: 'skill', id: 'latest-only' },
				{ type: 'skill', id: 'pinned-current', versionId: PIN_V3 },
				{ type: 'skill', id: 'pinned-older', versionId: PIN_V1 },
			]);

			expect(state).toEqual({
				draft_skill_count: 3,
				draft_pinned_skill_count: 2,
				draft_outdated_pinned_skill_count: 1,
			});
		});

		it('returns undefined and logs a warning when version lookup fails', async () => {
			const { service, skillRuntime, logger } = makeService();
			skillRuntime.runtimeVersions.mockRejectedValue(new Error('db unavailable'));

			const state = await service.collectDraftSkillPinState([
				{ type: 'skill', id: 's1', versionId: PIN_V1 },
			]);

			expect(state).toBeUndefined();
			expect(logger.warn).toHaveBeenCalled();
		});
	});

	describe('recordVersionChanges', () => {
		it('distinguishes pinning to current vs older version and returns draft pin state in one lookup', async () => {
			const { service, telemetry, skillRuntime } = makeService();
			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					'skill-current:latest': { version: 3, pinned: false, latest: 3 },
					[`skill-current:${PIN_V3}`]: { version: 3, pinned: true, latest: 3 },
					'skill-older:latest': { version: 3, pinned: false, latest: 3 },
					[`skill-older:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
				}),
			);

			const draftPinState = await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'user',
				origin: 'explicit',
				previousSkillRefs: [
					{ type: 'skill', id: 'skill-current' },
					{ type: 'skill', id: 'skill-older' },
				],
				nextSkillRefs: [
					{ type: 'skill', id: 'skill-current', versionId: PIN_V3 },
					{ type: 'skill', id: 'skill-older', versionId: PIN_V1 },
				],
			});

			expect(skillRuntime.runtimeVersions).toHaveBeenCalledTimes(1);
			expect(draftPinState).toEqual({
				draft_skill_count: 2,
				draft_pinned_skill_count: 2,
				draft_outdated_pinned_skill_count: 1,
			});
			expect(telemetry.track).toHaveBeenCalledTimes(2);
			const [firstCall, secondCall] = telemetry.track.mock.calls;
			expect(firstCall).toEqual([
				TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED,
				{
					agent_id: 'agent-1',
					project_id: 'project-1',
					user_id: 'user-1',
					skill_id: 'skill-current',
					action: 'pin',
					origin: 'explicit',
					surface: 'user',
					previous_selection: 'latest',
					selection: 'pinned',
					previous_version: 3,
					selected_version: 3,
					latest_version: 3,
					is_older_than_latest: false,
				},
			]);
			expect(secondCall).toEqual([
				TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED,
				{
					agent_id: 'agent-1',
					project_id: 'project-1',
					user_id: 'user-1',
					skill_id: 'skill-older',
					action: 'pin',
					origin: 'explicit',
					surface: 'user',
					previous_selection: 'latest',
					selection: 'pinned',
					previous_version: 3,
					selected_version: 1,
					latest_version: 3,
					is_older_than_latest: true,
				},
			]);
			for (const [, payload] of telemetry.track.mock.calls) {
				expect(
					TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED.getValidationError(payload),
				).toBeNull();
			}
		});

		it.each([
			[
				'changing a pin',
				'mcp',
				'explicit',
				PIN_V1,
				PIN_V2,
				'change_pin',
				'pinned',
				'pinned',
				1,
				2,
				true,
				1,
			],
			[
				'returning to latest',
				'builder',
				'explicit',
				PIN_V2,
				undefined,
				'use_latest',
				'pinned',
				'latest',
				2,
				3,
				false,
				0,
			],
			[
				'restoring an Agent version',
				'user',
				'agent_restore',
				undefined,
				PIN_V1,
				'pin',
				'latest',
				'pinned',
				3,
				1,
				true,
				1,
			],
			[
				'automatic skill-edit unpin',
				'user',
				'skill_edit_unpin',
				PIN_V2,
				undefined,
				'use_latest',
				'pinned',
				'latest',
				2,
				3,
				false,
				0,
			],
		] as const)(
			'records %s',
			async (
				_label,
				surface,
				origin,
				prevVersionId,
				nextVersionId,
				action,
				previousSelection,
				selection,
				previousVersion,
				selectedVersion,
				isOlder,
				pinnedCount,
			) => {
				const { service, telemetry, skillRuntime } = makeService();
				skillRuntime.runtimeVersions.mockResolvedValue(
					makeRuntimeVersions({
						[`skill-a:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
						[`skill-a:${PIN_V2}`]: { version: 2, pinned: true, latest: 3 },
						'skill-a:latest': { version: 3, pinned: false, latest: 3 },
					}),
				);
				const ref = (versionId?: string) =>
					versionId
						? { type: 'skill' as const, id: 'skill-a', versionId }
						: { type: 'skill' as const, id: 'skill-a' };

				const draftState = await service.recordVersionChanges({
					agentId: 'agent-1',
					projectId: 'project-1',
					userId: 'user-1',
					surface,
					origin,
					previousSkillRefs: [ref(prevVersionId)],
					nextSkillRefs: [ref(nextVersionId)],
				});

				expect(skillRuntime.runtimeVersions).toHaveBeenCalledTimes(1);
				expect(draftState).toEqual({
					draft_skill_count: 1,
					draft_pinned_skill_count: pinnedCount,
					draft_outdated_pinned_skill_count: pinnedCount,
				});
				expect(telemetry.track).toHaveBeenCalledTimes(1);
				expect(telemetry.track).toHaveBeenCalledWith(
					TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED,
					expect.objectContaining({
						action,
						origin,
						surface,
						previous_selection: previousSelection,
						selection,
						previous_version: previousVersion,
						selected_version: selectedVersion,
						latest_version: 3,
						is_older_than_latest: isOlder,
					}),
				);
				expect(
					TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED.getValidationError(
						telemetry.track.mock.calls[0][1],
					),
				).toBeNull();
			},
		);

		it('does not emit when refs are unchanged and skips lookup when no ref is pinned', async () => {
			const { service, telemetry, skillRuntime } = makeService();

			const unpinnedState = await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'user',
				origin: 'explicit',
				previousSkillRefs: [{ type: 'skill', id: 'skill-b' }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-b' }],
			});
			expect(unpinnedState).toEqual({
				draft_skill_count: 1,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});
			expect(skillRuntime.runtimeVersions).not.toHaveBeenCalled();

			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					[`skill-a:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
					'skill-b:latest': { version: 2, pinned: false, latest: 2 },
				}),
			);
			const pinnedState = await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'user',
				origin: 'explicit',
				previousSkillRefs: [
					{ type: 'skill', id: 'skill-a', versionId: PIN_V1 },
					{ type: 'skill', id: 'skill-b' },
				],
				nextSkillRefs: [
					{ type: 'skill', id: 'skill-a', versionId: PIN_V1 },
					{ type: 'skill', id: 'skill-b' },
				],
			});
			expect(pinnedState).toEqual({
				draft_skill_count: 2,
				draft_pinned_skill_count: 1,
				draft_outdated_pinned_skill_count: 1,
			});
			expect(skillRuntime.runtimeVersions).toHaveBeenCalledTimes(1);
			expect(telemetry.track).not.toHaveBeenCalled();
		});

		it('logs and swallows runtime lookup errors without throwing', async () => {
			const { service, telemetry, skillRuntime, logger } = makeService();
			skillRuntime.runtimeVersions.mockRejectedValue(new Error('lookup failed'));

			await expect(
				service.recordVersionChanges({
					agentId: 'agent-1',
					projectId: 'project-1',
					userId: 'user-1',
					surface: 'user',
					origin: 'explicit',
					previousSkillRefs: [{ type: 'skill', id: 'skill-a' }],
					nextSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V1 }],
				}),
			).resolves.toBeUndefined();

			await expect(
				service.recordVersionChanges({
					agentId: 'agent-1',
					projectId: 'project-1',
					userId: 'user-1',
					surface: 'user',
					origin: 'explicit',
					previousSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V1 }],
					nextSkillRefs: [{ type: 'skill', id: 'skill-a' }],
				}),
			).resolves.toEqual({
				draft_skill_count: 1,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});

			expect(telemetry.track).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalledTimes(2);
		});
	});
});
