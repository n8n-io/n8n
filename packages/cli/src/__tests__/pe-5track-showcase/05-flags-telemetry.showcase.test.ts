import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GlobalConfig } from '@n8n/config';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { requireCapability, tryLoadModule } from './showcase-helpers';

describe('Track 5 — Flags & Telemetry (Before/After Architectural Showcase)', () => {
	it('resolves feature flags via topology-agnostic FeatureFlagResolverService with offline/air-gap snapshot fallback', async () => {
		const backendServices = await tryLoadModule<{
			FeatureFlagRegistry?: new () => {
				register: (def: Record<string, unknown>) => void;
			};
			FeatureFlagResolverService?: new (
				config: GlobalConfig,
				registry: unknown,
				postHogProvider: unknown,
				staticProvider: unknown,
			) => {
				setLicenseEntitlementReader: (reader: { isLicensed: (f: string) => boolean }) => void;
				resolve: (
					key: string,
					ctx: Record<string, unknown>,
				) => Promise<{ value: unknown; source: string }>;
			};
			PostHogFlagProvider?: new (client: unknown, config: GlobalConfig) => unknown;
			StaticSnapshotFlagProvider?: new (config: GlobalConfig) => unknown;
		}>('@n8n/backend-services');

		const FeatureFlagResolverService = requireCapability(
			backendServices?.FeatureFlagResolverService,
			'DEFECT (Baseline): @n8n/backend-services lacks topology-agnostic FeatureFlagResolverService and air-gapped snapshot fallback',
		);
		const FeatureFlagRegistry = requireCapability(
			backendServices?.FeatureFlagRegistry,
			'DEFECT (Baseline): FeatureFlagRegistry is missing',
		);
		const PostHogFlagProvider = requireCapability(
			backendServices?.PostHogFlagProvider,
			'DEFECT (Baseline): PostHogFlagProvider is missing',
		);
		const StaticSnapshotFlagProvider = requireCapability(
			backendServices?.StaticSnapshotFlagProvider,
			'DEFECT (Baseline): StaticSnapshotFlagProvider is missing',
		);

		const tempDir = await mkdtemp(join(tmpdir(), 'pe-5track-flags-'));
		const snapshotPath = join(tempDir, 'flags.snapshot.json');
		try {
			await writeFile(
				snapshotPath,
				JSON.stringify({
					featureFlags: {
						airgap_snapshot_flag: true,
					},
					featureFlagPayloads: {},
				}),
				'utf8',
			);

			const globalConfig = {
				diagnostics: { enabled: false },
				instanceAi: { evalInstance: false, nodeUsageEnabled: false },
				evaluation: {
					collectionsEnabled: false,
					configEvalsEnabled: false,
					agentEvalsEnabled: false,
				},
				workflows: { groupsWithTriggersEnabled: false, groupsWithManyBoundariesEnabled: false },
				featureFlags: {
					override: { env_override_flag: true },
					snapshotPath,
					snapshotUrl: '',
					snapshotMaxBytes: 262_144,
					snapshotRefreshIntervalMs: 1_800_000,
				},
			} as unknown as GlobalConfig;

			const postHogClient = {
				getFeatureFlagsAndPayloads: vi.fn(),
				getFeatureFlagForInstance: vi.fn(),
			};

			const registry = new FeatureFlagRegistry();
			const resolver = new FeatureFlagResolverService(
				globalConfig,
				registry,
				new PostHogFlagProvider(postHogClient, globalConfig),
				new StaticSnapshotFlagProvider(globalConfig),
			);

			const ctx = {
				instanceId: 'inst-airgap-showcase',
				user: { id: 'user-1', createdAt: new Date('2026-01-01T00:00:00.000Z') },
				deploymentType: 'default',
			};

			// Tier 1: Env override wins
			const envRes = await resolver.resolve('env_override_flag', ctx);
			expect(envRes).toMatchObject({ value: true, source: 'env-override' });

			// Tier 3: Offline static snapshot works with N8N_DIAGNOSTICS_ENABLED=false and zero PostHog calls
			const snapRes = await resolver.resolve('airgap_snapshot_flag', ctx);
			expect(snapRes).toMatchObject({ value: true, source: 'static-snapshot' });
			expect(postHogClient.getFeatureFlagsAndPayloads).not.toHaveBeenCalled();
			expect(postHogClient.getFeatureFlagForInstance).not.toHaveBeenCalled();
		} finally {
			await rm(tempDir, { recursive: true, force: true });
		}
	});

	it('projects unified workflow_v2 and agent_run envelopes into execution_ledger with idempotent cursor checkpoints', async () => {
		const backendServices = await tryLoadModule<{
			ExecutionLedgerCursorConsumer?: new () => {
				pollOnce: (
					feed: unknown,
					writer: unknown,
					checkpoints: unknown,
				) => Promise<{
					processed: number;
					skippedDuplicates: number;
					lastCursor: string | null;
					hasMore: boolean;
				}>;
			};
		}>('@n8n/backend-services');

		const ExecutionLedgerCursorConsumer = requireCapability(
			backendServices?.ExecutionLedgerCursorConsumer,
			'DEFECT (Baseline): @n8n/backend-services lacks unified ExecutionLedgerCursorConsumer across workflow_v1/v2 and agent_run',
		);

		const consumer = new ExecutionLedgerCursorConsumer();
		const writer = {
			writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			writeEnded: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			writeBlocked: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
		};

		let savedCursor: string | null = null;
		const checkpoints = {
			getCursor: async () => savedCursor,
			commitCursor: async (_id: string, cursor: string) => {
				savedCursor = cursor;
			},
		};

		const securityContext = {
			actor: { id: 'user-42', kind: 'user' },
			authMethod: 'session',
			projectId: 'proj-alpha',
			redactionFloor: { policyId: 'default', version: '1' },
			trustSource: 'local',
		};

		const batchEvents = [
			{
				eventId: 'evt-wf-start',
				cursor: 'cur-1',
				executionId: 'exec-wf-1',
				executionKind: 'workflow_v2',
				status: 'started',
				timestamp: '2026-11-30T12:00:00.000Z',
				securityContext,
				payload: {
					kind: 'inline',
					value: { workflowId: 'wf-1', workflowName: 'Order Sync', mode: 'webhook' },
					bytes: 80,
					redacted: true,
				},
			},
			{
				eventId: 'evt-agent-done',
				cursor: 'cur-2',
				executionId: 'exec-agent-1',
				executionKind: 'agent_run',
				status: 'completed',
				timestamp: '2026-11-30T12:00:05.000Z',
				securityContext,
				payload: {
					kind: 'inline',
					value: { workflowId: 'agent-ops', workflowName: 'Ops Agent', mode: 'manual' },
					bytes: 84,
					redacted: true,
				},
			},
		];

		const feed = {
			fetchAfter: async () => ({
				events: batchEvents,
				nextCursor: 'cur-2',
				hasMore: false,
			}),
		};

		const firstPoll = await consumer.pollOnce(feed, writer, checkpoints);
		expect(firstPoll).toMatchObject({ processed: 2, skippedDuplicates: 0, lastCursor: 'cur-2' });
		expect(writer.writeStarted).toHaveBeenCalledTimes(1);
		expect(writer.writeEnded).toHaveBeenCalledTimes(1);
		expect(savedCursor).toBe('cur-2');

		// Replaying the same batch is idempotent
		const replayPoll = await consumer.pollOnce(feed, writer, checkpoints);
		expect(replayPoll.skippedDuplicates).toBe(2);
		expect(writer.writeStarted).toHaveBeenCalledTimes(1);
		expect(writer.writeEnded).toHaveBeenCalledTimes(1);
	});

	it('enforces fail-closed TelemetryRedactionGate and bounded exporters honoring N8N_DIAGNOSTICS_ENABLED=false', async () => {
		const backendServices = await tryLoadModule<{
			TelemetryRedactionGate?: new () => {
				verifyAndRedact: (
					envelope: unknown,
					opts?: { maxInlineBytes?: number },
				) => {
					accepted: boolean;
					reason?: string;
				};
			};
			TelemetrySpineDispatcher?: new (
				gate: unknown,
			) => {
				registerExporter: (
					exporter: {
						name: string;
						kind: string;
						requiresDiagnostics?: boolean;
						exportBatch: (events: readonly unknown[]) => Promise<void>;
					},
					config?: { maxQueuedEvents?: number },
				) => unknown;
				dispatch: (
					envelopes: readonly unknown[],
					opts: { diagnosticsEnabled: boolean },
				) => {
					accepted: number;
					rejectedByGate: number;
					enqueuedByExporter: Record<string, number>;
					droppedByExporter: Record<string, number>;
				};
			};
		}>('@n8n/backend-services');

		const TelemetryRedactionGate = requireCapability(
			backendServices?.TelemetryRedactionGate,
			'DEFECT (Baseline): @n8n/backend-services lacks fail-closed TelemetryRedactionGate',
		);
		const TelemetrySpineDispatcher = requireCapability(
			backendServices?.TelemetrySpineDispatcher,
			'DEFECT (Baseline): @n8n/backend-services lacks bounded TelemetrySpineDispatcher honoring N8N_DIAGNOSTICS_ENABLED=false',
		);

		const gate = new TelemetryRedactionGate();
		const dispatcher = new TelemetrySpineDispatcher(gate);

		const otelExporter = mock<{
			name: string;
			kind: string;
			requiresDiagnostics: boolean;
			exportBatch: (events: readonly unknown[]) => Promise<void>;
		}>({ name: 'otel-local', kind: 'otel', requiresDiagnostics: false });
		const cloudDiagnosticsExporter = mock<{
			name: string;
			kind: string;
			requiresDiagnostics: boolean;
			exportBatch: (events: readonly unknown[]) => Promise<void>;
		}>({ name: 'cloud-insights', kind: 'insights', requiresDiagnostics: true });

		dispatcher.registerExporter(otelExporter, { maxQueuedEvents: 1 });
		dispatcher.registerExporter(cloudDiagnosticsExporter, { maxQueuedEvents: 10 });

		const baseSecurityContext = {
			actor: { id: 'user-7', kind: 'user' },
			authMethod: 'session',
			projectId: 'proj-sec',
			redactionFloor: { policyId: 'strict', version: '1' },
			trustSource: 'local',
		};

		const unredactedEnvelope = {
			eventId: 'evt-bad',
			cursor: 'cur-bad',
			executionId: 'exec-1',
			executionKind: 'workflow_v2',
			status: 'completed',
			timestamp: '2026-11-30T12:00:00.000Z',
			securityContext: baseSecurityContext,
			payload: { kind: 'inline', value: { secret: 'raw' }, bytes: 20, redacted: false },
		};
		const valid1 = {
			...unredactedEnvelope,
			eventId: 'evt-ok-1',
			payload: { kind: 'inline', value: { ok: 1 }, bytes: 20, redacted: true },
		};
		const valid2 = {
			...unredactedEnvelope,
			eventId: 'evt-ok-2',
			payload: { kind: 'inline', value: { ok: 2 }, bytes: 20, redacted: true },
		};

		const summary = dispatcher.dispatch([unredactedEnvelope, valid1, valid2], {
			diagnosticsEnabled: false,
		});

		// Unredacted event rejected fail-closed; valid events accepted; bounded queue drops overflow;
		// diagnostics-requiring exporter gets 0 events when N8N_DIAGNOSTICS_ENABLED=false.
		expect(summary.rejectedByGate).toBe(1);
		expect(summary.accepted).toBe(2);
		expect(summary.enqueuedByExporter['otel-local']).toBe(1);
		expect(summary.droppedByExporter['otel-local']).toBe(1);
		expect(summary.enqueuedByExporter['cloud-insights']).toBe(0);
	});
});
