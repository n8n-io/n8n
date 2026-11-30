import type { Logger } from '@n8n/backend-common';
import {
	type ExecutionCursorFeedV2,
	type ExecutionEventEnvelope,
	ExecutionLedgerCursorConsumer,
	type ExecutionLedgerEventPayload,
	type ExecutionLedgerWriter,
	TelemetryRedactionGate,
	TelemetrySpineDispatcher,
} from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import type { Settings, SettingsRepository } from '@n8n/db';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { DbCursorCheckpointStore, TelemetrySpineService } from '../telemetry-spine.service';

describe('TelemetrySpineService & DbCursorCheckpointStore', () => {
	it('persists and reads cursor checkpoints through SettingsRepository', async () => {
		const stored = new Map<string, string>();
		const settingsRepository = mock<SettingsRepository>();
		settingsRepository.findByKeyInContext.mockImplementation(async (key) => {
			const value = stored.get(key);
			return value !== undefined ? ({ key, value } as Settings) : null;
		});
		settingsRepository.upsertByKey.mockImplementation(async (key, value) => {
			stored.set(key, value);
		});

		const store = new DbCursorCheckpointStore(settingsRepository);
		expect(await store.getCursor('execution-ledger-v2')).toBeNull();

		await store.commitCursor('execution-ledger-v2', 'cur-42');
		expect(await store.getCursor('execution-ledger-v2')).toBe('cur-42');
		expect(settingsRepository.upsertByKey).toHaveBeenCalledWith(
			'telemetry.cursor.execution-ledger-v2',
			'cur-42',
			false,
			{},
		);
	});

	it('wires ExecutionLedgerCursorConsumer and TelemetrySpineDispatcher end-to-end', async () => {
		const stored = new Map<string, string>();
		const settingsRepository = mock<SettingsRepository>();
		settingsRepository.findByKeyInContext.mockImplementation(async (key) => {
			const value = stored.get(key);
			return value !== undefined ? ({ key, value } as Settings) : null;
		});
		settingsRepository.upsertByKey.mockImplementation(async (key, value) => {
			stored.set(key, value);
		});

		const consumer = new ExecutionLedgerCursorConsumer();
		const dispatcher = new TelemetrySpineDispatcher(new TelemetryRedactionGate());
		const globalConfig = { diagnostics: { enabled: true } } as unknown as GlobalConfig;
		const logger = mock<Logger>();
		const exportedBatches: ReadonlyArray<ExecutionEventEnvelope>[] = [];

		const service = new TelemetrySpineService(
			consumer,
			dispatcher,
			settingsRepository,
			globalConfig,
			logger,
		);
		service.init({
			exporter: {
				name: 'test-spine',
				kind: 'otel',
				requiresDiagnostics: true,
				exportBatch: async (batch) => {
					exportedBatches.push(batch);
				},
			},
		});

		const envelope: ExecutionEventEnvelope<ExecutionLedgerEventPayload> = {
			eventId: 'evt-spine-1',
			cursor: 'cur-1',
			executionId: 'exec-spine-1',
			executionKind: 'workflow_v2',
			status: 'completed',
			timestamp: '2026-11-30T10:00:00.000Z',
			securityContext: {
				actor: { id: 'user-1', kind: 'user' },
				authMethod: 'session',
				projectId: 'proj-1',
				redactionFloor: { policyId: 'default', version: '1' },
				trustSource: 'local',
			},
			payload: {
				kind: 'inline',
				value: { workflowId: 'wf-1', workflowName: 'Test WF', mode: 'webhook', runtimeMs: 25 },
				bytes: 64,
				redacted: true,
			},
		};

		const writer = mock<ExecutionLedgerWriter>();
		writer.writeEnded.mockResolvedValue({ hasOwnerProject: true });
		const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
			fetchAfter: async () => ({
				events: [envelope],
				nextCursor: 'cur-1',
				hasMore: false,
			}),
		};

		const pollResult = await service.pollExecutionLedger(feed, writer);
		expect(pollResult.processed).toBe(1);
		expect(stored.get('telemetry.cursor.execution-ledger-v2')).toBe('cur-1');

		const dispatchSummary = service.dispatchEnvelopes([
			envelope as unknown as ExecutionEventEnvelope,
		]);
		expect(dispatchSummary.accepted).toBe(1);

		const flushed = await service.flush();
		expect(flushed['test-spine']).toBe(1);
		expect(exportedBatches).toHaveLength(1);
	});
});
