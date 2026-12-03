import { PostHogClient, type TelemetryProxy } from '@n8n/backend-services';
import { mockLogger } from '@n8n/backend-test-utils';
import type { GlobalConfig } from '@n8n/config';
import { POSTHOG_EVENTS_BLACKLIST, TELEMETRY_EVENT, type TelemetryEventDef } from '@n8n/telemetry';
import type { InstanceSettings } from 'n8n-core';
import { mock } from 'vitest-mock-extended';

import type { SkillRuntimeService } from '@/modules/skills';

import {
	AgentSkillVersionTelemetryService,
	buildUnpinnedDraftSkillPinState,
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

describe('buildUnpinnedDraftSkillPinState', () => {
	it('returns zero counts when no skills are attached', () => {
		expect(buildUnpinnedDraftSkillPinState(undefined)).toEqual({
			draft_skill_count: 0,
			draft_pinned_skill_count: 0,
			draft_outdated_pinned_skill_count: 0,
		});
		expect(buildUnpinnedDraftSkillPinState([])).toEqual({
			draft_skill_count: 0,
			draft_pinned_skill_count: 0,
			draft_outdated_pinned_skill_count: 0,
		});
	});

	it('counts deduplicated unpinned skills with zero pinned counts', () => {
		expect(
			buildUnpinnedDraftSkillPinState([
				{ type: 'skill', id: 'skill-1' },
				{ type: 'skill', id: 'skill-2' },
				{ type: 'skill', id: 'skill-1', versionId: PIN_V1 },
			]),
		).toEqual({
			draft_skill_count: 2,
			draft_pinned_skill_count: 0,
			draft_outdated_pinned_skill_count: 0,
		});
	});

	it('returns undefined when at least one skill is pinned', () => {
		expect(
			buildUnpinnedDraftSkillPinState([
				{ type: 'skill', id: 'skill-1' },
				{ type: 'skill', id: 'skill-2', versionId: PIN_V1 },
			]),
		).toBeUndefined();
	});
});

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
		it('reports zero counts without querying the database when no skills are pinned', async () => {
			const { service, skillRuntime } = makeService();

			expect(await service.collectDraftSkillPinState([])).toEqual({
				draft_skill_count: 0,
				draft_pinned_skill_count: 0,
				draft_outdated_pinned_skill_count: 0,
			});
			expect(
				await service.collectDraftSkillPinState([
					{ type: 'skill', id: 's1' },
					{ type: 'skill', id: 's2' },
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
		it('distinguishes pinning to current version vs pinning to an older version', async () => {
			const { service, telemetry, skillRuntime } = makeService();
			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					'skill-current:latest': { version: 3, pinned: false, latest: 3 },
					[`skill-current:${PIN_V3}`]: { version: 3, pinned: true, latest: 3 },
					'skill-older:latest': { version: 3, pinned: false, latest: 3 },
					[`skill-older:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
				}),
			);

			await service.recordVersionChanges({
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

		it('records changing a pin, returning to latest, restoration, and automatic skill-edit unpin', async () => {
			const { service, telemetry, skillRuntime } = makeService();
			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					[`skill-a:${PIN_V1}`]: { version: 1, pinned: true, latest: 3 },
					[`skill-a:${PIN_V2}`]: { version: 2, pinned: true, latest: 3 },
					'skill-a:latest': { version: 3, pinned: false, latest: 3 },
				}),
			);

			await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'mcp',
				origin: 'explicit',
				previousSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V1 }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V2 }],
			});
			await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'builder',
				origin: 'explicit',
				previousSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V2 }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-a' }],
			});
			await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'user',
				origin: 'agent_restore',
				previousSkillRefs: [{ type: 'skill', id: 'skill-a' }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V1 }],
			});
			await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-1',
				surface: 'user',
				origin: 'skill_edit_unpin',
				previousSkillRefs: [{ type: 'skill', id: 'skill-a', versionId: PIN_V2 }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-a' }],
			});

			expect(telemetry.track.mock.calls.map(([, payload]) => payload)).toEqual([
				expect.objectContaining({
					action: 'change_pin',
					origin: 'explicit',
					surface: 'mcp',
					previous_selection: 'pinned',
					selection: 'pinned',
					previous_version: 1,
					selected_version: 2,
					latest_version: 3,
					is_older_than_latest: true,
				}),
				expect.objectContaining({
					action: 'use_latest',
					origin: 'explicit',
					surface: 'builder',
					previous_selection: 'pinned',
					selection: 'latest',
					previous_version: 2,
					selected_version: 3,
					latest_version: 3,
					is_older_than_latest: false,
				}),
				expect.objectContaining({
					action: 'pin',
					origin: 'agent_restore',
					surface: 'user',
					previous_selection: 'latest',
					selection: 'pinned',
					previous_version: 3,
					selected_version: 1,
					latest_version: 3,
					is_older_than_latest: true,
				}),
				expect.objectContaining({
					action: 'use_latest',
					origin: 'skill_edit_unpin',
					surface: 'user',
					previous_selection: 'pinned',
					selection: 'latest',
					previous_version: 2,
					selected_version: 3,
					latest_version: 3,
					is_older_than_latest: false,
				}),
			]);
		});

		it('does not query or emit when refs are unchanged', async () => {
			const { service, telemetry, skillRuntime } = makeService();

			await service.recordVersionChanges({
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

			expect(skillRuntime.runtimeVersions).not.toHaveBeenCalled();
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

			expect(telemetry.track).not.toHaveBeenCalled();
			expect(logger.warn).toHaveBeenCalled();
		});

		it('delivers events with user_id to PostHogClient without being dropped or blacklisted', async () => {
			const instanceId = 'instance-abc';
			const postHogSdk = { capture: vi.fn() };
			const postHogClient = new PostHogClient(
				mock<InstanceSettings>({ instanceId }),
				mock<GlobalConfig>(),
			);
			Object.assign(postHogClient, { postHog: postHogSdk });

			const telemetry = mock<TelemetryProxy>();
			telemetry.track.mockImplementation(
				(event: string | TelemetryEventDef, properties?: Record<string, unknown>) => {
					const eventName = typeof event === 'string' ? event : event.name;
					const userId = typeof properties?.user_id === 'string' ? properties.user_id : undefined;
					postHogClient.track({
						userId: `${instanceId}${userId ? `#${userId}` : ''}`,
						event: eventName,
						properties: { ...properties, instance_id: instanceId },
					});
				},
			);

			const skillRuntime = mock<SkillRuntimeService>();
			skillRuntime.runtimeVersions.mockResolvedValue(
				makeRuntimeVersions({
					'skill-1:latest': { version: 2, pinned: false, latest: 2 },
					[`skill-1:${PIN_V1}`]: { version: 1, pinned: true, latest: 2 },
				}),
			);

			const service = new AgentSkillVersionTelemetryService(telemetry, skillRuntime, mockLogger());
			await service.recordVersionChanges({
				agentId: 'agent-1',
				projectId: 'project-1',
				userId: 'user-42',
				surface: 'user',
				origin: 'explicit',
				previousSkillRefs: [{ type: 'skill', id: 'skill-1' }],
				nextSkillRefs: [{ type: 'skill', id: 'skill-1', versionId: PIN_V1 }],
			});

			expect(POSTHOG_EVENTS_BLACKLIST).not.toContain(
				TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED,
			);
			expect(postHogSdk.capture).toHaveBeenCalledWith({
				event: TELEMETRY_EVENT.AGENTS.AGENT_SKILL_VERSION_CHANGED.name,
				distinctId: `${instanceId}#user-42`,
				groups: { company: instanceId },
				properties: expect.objectContaining({
					agent_id: 'agent-1',
					project_id: 'project-1',
					user_id: 'user-42',
					skill_id: 'skill-1',
					action: 'pin',
					origin: 'explicit',
					surface: 'user',
					selected_version: 1,
					latest_version: 2,
					is_older_than_latest: true,
				}),
			});
		});
	});
});
