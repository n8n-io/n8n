import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BoundedExporterQueue, type ExecutionEventEnvelope } from '@n8n/backend-services';
import type { Logger } from '@n8n/backend-common';
import type { EngineConfig } from '@n8n/config';
import { mintActionToken } from '@n8n/engine';
import type { Request, Response } from 'express';
import type { InstanceSettings } from 'n8n-core';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { PublicExecutionCursorFeedService } from '@/hooks-api/v2/public-execution-cursor-feed.service';
import { PublicExecutionPushHooksService } from '@/hooks-api/v2/public-execution-push-hooks.service';
import { createEngineControlPlaneAuthMiddleware } from '@/modules/engine-v2/control-plane/engine-control-plane-auth.middleware';
import { EngineLifecycleEventPushRelay } from '@/modules/engine-v2/lifecycle-events/engine-lifecycle-event-push-relay';
import type { Push } from '@/push';
import { EngineV2PushRegistry } from '@/services/engine-v2-push-registry.service';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const CLI_SRC = resolve(REPO_ROOT, 'packages/cli/src');
const ENGINE_SRC = resolve(REPO_ROOT, 'packages/@n8n/engine/src');

function collectProdTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const stat = statSync(full);
		if (stat.isDirectory()) {
			if (
				entry === '__tests__' ||
				entry === 'test' ||
				entry === 'node_modules' ||
				entry === 'dist'
			) {
				continue;
			}
			results.push(...collectProdTsFiles(full));
		} else if (
			entry.endsWith('.ts') &&
			!entry.endsWith('.test.ts') &&
			!entry.endsWith('.spec.ts')
		) {
			results.push(full);
		}
	}
	return results;
}

function findProdFilesMatching(
	dir: string,
	pattern: RegExp,
	excludeRelative: string[] = [],
): string[] {
	const files = collectProdTsFiles(dir);
	const matches: string[] = [];
	for (const file of files) {
		const rel = file.slice(REPO_ROOT.length + 1);
		if (excludeRelative.some((ex) => rel.endsWith(ex))) continue;
		const content = readFileSync(file, 'utf8');
		if (pattern.test(content)) {
			matches.push(rel);
		}
	}
	return matches;
}

const makeLogger = () => {
	const logger = mock<Logger>();
	logger.scoped.mockReturnValue(logger);
	return logger;
};

describe('Final Red Team Audit (Part A) — Production Wiring, Performative Code & Durability Illusions', () => {
	// =========================================================================
	// TRACK 1: HOOKS SDK WIRING & THEATRE
	// =========================================================================
	describe('Track 1: Hooks SDK Production Wiring', () => {
		it('[P0] PublicExecutionCursorFeedService.configure() is wired to a real execution source in production (not throwing unconfigured)', async () => {
			// Behavioral proof: a default-constructed DI singleton throws on readBatch() unless configured at boot.
			const feed = new PublicExecutionCursorFeedService();
			const configureCallers = findProdFilesMatching(CLI_SRC, /\.configure\s*\(/, [
				'hooks-api/v2/public-execution-cursor-feed.service.ts',
			]).filter((rel) => {
				const content = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
				return (
					content.includes('PublicExecutionCursorFeedService') ||
					content.includes('executionCursor')
				);
			});

			expect(configureCallers.length).toBeGreaterThan(0);

			// Also prove default blobWriter is not a fake URI generator that persists nothing.
			const feedSource = readFileSync(
				resolve(CLI_SRC, 'hooks-api/v2/public-execution-cursor-feed.service.ts'),
				'utf8',
			);
			expect(feedSource).not.toContain('uri: `blob://executions/${executionId}/events/${eventId}`');
			expect(feed).toBeDefined();
		});

		it('[P0] PublicExecutionActionHooksService.runBeforeActionDispatch() has at least one real production caller', () => {
			const callers = findProdFilesMatching(CLI_SRC, /runBeforeActionDispatch\s*\(/, [
				'hooks-api/v2/public-execution-action-hooks.service.ts',
			]);
			expect(callers.length).toBeGreaterThan(0);
		});

		it('[P1] EngineV2Dispatcher.enforceAdmissionHooks forwards workflow entity so v1 workflow.preExecute hooks actually run', () => {
			const dispatcherSource = readFileSync(
				resolve(CLI_SRC, 'services/engine-v2-dispatcher.service.ts'),
				'utf8',
			);
			const match = dispatcherSource.match(
				/enforceAdmissionHooks[\s\S]*?runPreExecute\(\{([\s\S]*?)\}\)/,
			);
			expect(match).not.toBeNull();
			// PublicExecutionAdmissionHooksService only invokes v1 workflow.preExecute when `workflow` is provided.
			expect(match?.[1]).toMatch(/\bworkflow\s*:/);
		});
	});

	// =========================================================================
	// TRACK 2: EXECUTION SECURITY WIRING & THEATRE
	// =========================================================================
	describe('Track 2: Execution Security Production Wiring', () => {
		it('[P0] RedactionModule registers LivePushRedactionHook at boot AND EngineLifecycleEventPushRelay enforces redactionFloor on manual runs', () => {
			const redactionModuleSource = readFileSync(
				resolve(CLI_SRC, 'modules/redaction/redaction.module.ts'),
				'utf8',
			);
			expect(redactionModuleSource).toContain('LivePushRedactionHook');

			// Behavioral proof: when no external push hook is registered, a manual run whose
			// securityContext enforces redactionFloor.policy === 'all' MUST NOT leak raw secret taskData.
			const push = mock<Push>();
			const pushHooks = new PublicExecutionPushHooksService(makeLogger());
			const registry = new EngineV2PushRegistry();
			const relay = new EngineLifecycleEventPushRelay(registry, push, makeLogger(), pushHooks);

			registry.register('exec-manual-secret', {
				pushRef: 'push-ref-1',
				workflowId: 'wf-1',
				mode: 'manual',
				userId: 'user-1',
				securityContext: {
					actor: { id: 'user-1', type: 'person' },
					authMethod: 'session-cookie',
					projectId: 'proj-1',
					redactionFloor: { policy: 'all', enforcedByLicense: true },
					trustSource: 'local',
				},
			});

			relay.relay([
				{
					type: 'step:completed',
					executionId: 'exec-manual-secret',
					workflowId: 'wf-1',
					stepId: 'step-1',
					nodeName: 'SecretNode',
					runIndex: 0,
					at: new Date().toISOString(),
					outputs: {
						main: [[{ json: { apiKey: 'sk-live-secret-99999' } }]],
					},
				} as never,
			]);

			const sentMessages = push.send.mock.calls.map(([msg]) => JSON.stringify(msg));
			expect(sentMessages.some((m) => m.includes('sk-live-secret-99999'))).toBe(false);
		});

		it('[P0] EngineV2Dispatcher uses ExecutionSecurityContextFactory instead of hand-rolling unsealed context with enforcedByLicense: false', () => {
			const factoryCallers = findProdFilesMatching(CLI_SRC, /ExecutionSecurityContextFactory/, [
				'modules/security-context/execution-security-context.factory.ts',
				'modules/security-context/index.ts',
			]);
			expect(factoryCallers.length).toBeGreaterThan(0);

			const dispatcherSource = readFileSync(
				resolve(CLI_SRC, 'services/engine-v2-dispatcher.service.ts'),
				'utf8',
			);
			expect(dispatcherSource).not.toContain('enforcedByLicense: false');
		});

		it('[P0] EngineControlPlaneServer enforces ActionTokenBinding against request executionId/projectId (middleware must not run before bodyParser without binding headers)', () => {
			// Behavioral proof: when auth middleware runs BEFORE bodyParser (as in EngineControlPlaneServer:108-126),
			// req.body is undefined, so a token bound to exec-A is wrongly ACCEPTED for a request targeting exec-B!
			const engineConfig = { authSecret: 'super-secret-signing-key-for-test-1234' } as EngineConfig;
			const middleware = createEngineControlPlaneAuthMiddleware(
				engineConfig,
				makeLogger(),
				'credentials:read',
			);
			const tokenForExecA = mintActionToken(engineConfig.authSecret, 'credentials:read', {
				executionId: 'exec-A',
				projectId: 'proj-A',
			});

			// Simulate Express BEFORE bodyParser runs: req.body is undefined and transport sends no x-n8n-* headers.
			const req = {
				method: 'POST',
				originalUrl: '/credentials/resolve',
				body: undefined,
				header: (name: string) =>
					name.toLowerCase() === 'authorization' ? `Bearer ${tokenForExecA}` : undefined,
			} as unknown as Request;
			const res = {
				status: vi.fn().mockReturnThis(),
				json: vi.fn().mockReturnThis(),
			} as unknown as Response;
			const next = vi.fn();

			middleware(req, res, next);

			// Verify server route wiring: either bodyParser runs before auth OR transport sends binding headers.
			const serverSource = readFileSync(
				resolve(CLI_SRC, 'modules/engine-v2/control-plane/engine-control-plane-server.ts'),
				'utf8',
			);
			const transportSource = readFileSync(
				resolve(CLI_SRC, 'modules/engine-v2/control-plane/engine-control-plane-transport.ts'),
				'utf8',
			);
			const authRunsAfterBodyParser =
				serverSource.indexOf('bodyParser') <
				serverSource.indexOf('createEngineControlPlaneAuthMiddleware');
			const transportSendsBindingHeaders =
				transportSource.includes('x-n8n-execution-id') &&
				transportSource.includes('x-n8n-project-id');

			expect(authRunsAfterBodyParser || transportSendsBindingHeaders).toBe(true);
			// And middleware must fail closed (not call next()) when a bound token arrives with no verifiable binding.
			expect(next).not.toHaveBeenCalled();
		});

		it('[P1] UnifiedCredentialResolverService is wired into production credential resolution', () => {
			const callers = findProdFilesMatching(CLI_SRC, /UnifiedCredentialResolverService/, [
				'modules/security-context/unified-credential-resolver.service.ts',
				'modules/security-context/index.ts',
			]);
			expect(callers.length).toBeGreaterThan(0);
		});
	});

	// =========================================================================
	// TRACK 3: SCALE & BACKPRESSURE WIRING & DURABILITY ILLUSIONS
	// =========================================================================
	describe('Track 3: Scale & Backpressure Production Wiring', () => {
		it('[P0] EngineV2Runtime wires BackpressureAdmittance with live telemetry (not hardcoded zeros) and releases reservations', () => {
			const runtimeSource = readFileSync(
				resolve(CLI_SRC, 'modules/engine-v2/engine-v2.runtime.ts'),
				'utf8',
			);
			expect(runtimeSource).not.toContain('degradedMode: false');
			expect(runtimeSource).not.toContain('queueDepth: 0');
			expect(runtimeSource).not.toContain('activeExecutions: 0');

			const releaseCallers = [
				...findProdFilesMatching(ENGINE_SRC, /admittance\.release\s*\(/),
				...findProdFilesMatching(CLI_SRC, /admittance\.release\s*\(/),
			];
			expect(releaseCallers.length).toBeGreaterThan(0);
		});

		it('[P0] DegradedBootState on multi-main license failure keeps the server alive in degraded 503 mode instead of throwing out of start()', () => {
			const startSource = readFileSync(resolve(CLI_SRC, 'commands/start.ts'), 'utf8');
			const enterIdx = startSource.indexOf(
				"degradedBootState.enterDegradedMode('MULTI_MAIN_LICENSE_REQUIRED')",
			);
			expect(enterIdx).toBeGreaterThan(-1);
			const afterEnter = startSource.slice(enterIdx, enterIdx + 250);
			// Throwing FeatureNotLicensedError immediately after enterDegradedMode crashes boot before Server.configure() mounts degraded-mode middleware.
			expect(afterEnter).not.toContain('throw new FeatureNotLicensedError');
		});

		it('[P0] Production Engine v2 wires BoundedReconciliationGuard (DLQ), boundPayload, and BoundedWebhookRelay', () => {
			const createRuntimeSource = readFileSync(
				resolve(ENGINE_SRC, 'runtime/create-engine-runtime.ts'),
				'utf8',
			);
			expect(createRuntimeSource).toContain('BoundedReconciliationGuard');

			const boundPayloadCallersInExecution = findProdFilesMatching(
				resolve(ENGINE_SRC, 'execution'),
				/\bboundPayload\s*\(/,
			);
			expect(boundPayloadCallersInExecution.length).toBeGreaterThan(0);

			const boundedWebhookCallers = findProdFilesMatching(CLI_SRC, /prepareBoundedEnvelope\s*\(/, [
				'scaling/webhook-response-relay.ts',
			]);
			expect(boundedWebhookCallers.length).toBeGreaterThan(0);
		});
	});

	// =========================================================================
	// TRACK 4: AGENT CONVERGENCE WIRING & DURABILITY ILLUSIONS
	// =========================================================================
	describe('Track 4: Agent Convergence Production Wiring', () => {
		it('[P0] EngineV2Runtime.createAgentStepExecutorAdapter executes agent steps instead of throwing UnimplementedError and using no-op redaction + in-memory test stores', () => {
			const runtimeSource = readFileSync(
				resolve(CLI_SRC, 'modules/engine-v2/engine-v2.runtime.ts'),
				'utf8',
			);
			expect(runtimeSource).not.toContain('new UnimplementedError');
			expect(runtimeSource).not.toContain('new InMemorySnapshotBlobStore()');
			expect(runtimeSource).not.toContain('new InMemoryExecutionSignalInbox()');
			expect(runtimeSource).not.toMatch(/redact<T>\(value:\s*T\):\s*T\s*\{\s*return value;\s*\}/);
		});

		it('[P0] EngineLifecycleEventPushRelay forwards step:stream-chunk via ControlPlaneAgentSseBridge and ControlPlaneAgentLedgerBridge is wired in production', () => {
			const relaySource = readFileSync(
				resolve(CLI_SRC, 'modules/engine-v2/lifecycle-events/engine-lifecycle-event-push-relay.ts'),
				'utf8',
			);
			// Dead-code marker: `void this.agentSseBridge; return;` drops every stream chunk.
			expect(relaySource).not.toContain('void this.agentSseBridge');

			const ledgerBridgeCallers = findProdFilesMatching(CLI_SRC, /ControlPlaneAgentLedgerBridge/, [
				'modules/engine-v2/agent-convergence/cp-agent-ledger-bridge.ts',
				'modules/engine-v2/agent-convergence/index.ts',
			]);
			expect(ledgerBridgeCallers.length).toBeGreaterThan(0);
		});
	});

	// =========================================================================
	// TRACK 5: FLAGS & TELEMETRY WIRING & DURABILITY ILLUSIONS
	// =========================================================================
	describe('Track 5: Flags & Telemetry Production Wiring', () => {
		it('[P0] ExecutionLedgerCursorConsumer and TelemetrySpineDispatcher are wired into production, and BoundedExporterQueue retries failed metering batches with realistic timeout', async () => {
			const envelope: ExecutionEventEnvelope = {
				eventId: 'evt-1',
				cursor: 'cur-1',
				executionId: 'exec-1',
				executionKind: 'workflow_v2',
				status: 'completed',
				timestamp: new Date().toISOString(),
				securityContext: {
					actor: { id: 'u1', kind: 'user' },
					authMethod: 'session',
					projectId: 'p1',
					redactionFloor: { policyId: 'default', version: '1' },
					trustSource: 'local',
				},
				payload: { kind: 'inline', value: { ok: true }, bytes: 11, redacted: true },
			};

			// Behavioral proof 1: default export timeout (30ms) times out a realistic 80ms HTTP/OTel export.
			const slowQueue = new BoundedExporterQueue(
				{
					name: 'otel-exporter',
					tier: 'best-effort',
					exportBatch: async (batch) => {
						await new Promise((r) => setTimeout(r, 80));
						return batch.length;
					},
				},
				{ maxEvents: 10, maxBytes: 100_000, maxRetries: 1 },
			);
			slowQueue.enqueue(envelope);
			const exportedSlow = await slowQueue.flushOnce();
			expect(exportedSlow).toBe(1);

			// Behavioral proof 2: flushAll() must retry failed metering batches instead of breaking on exported === 0.
			let attempts = 0;
			const queue = new BoundedExporterQueue(
				{
					name: 'metering-exporter',
					tier: 'metering',
					exportBatch: async (batch) => {
						attempts += 1;
						if (attempts === 1) {
							throw new Error('transient network failure');
						}
						return batch.length;
					},
				},
				{ maxEvents: 10, maxBytes: 100_000, maxRetries: 3, exportTimeoutMs: 500 },
			);

			queue.enqueue(envelope);
			const totalExported = await queue.flushAll(500);
			expect(totalExported).toBe(1);

			// Production wiring check: cursor consumer and spine dispatcher must be wired in CLI.
			const consumerCallers = findProdFilesMatching(CLI_SRC, /ExecutionLedgerCursorConsumer/);
			const dispatcherCallers = findProdFilesMatching(CLI_SRC, /TelemetrySpineDispatcher/);
			expect(consumerCallers.length).toBeGreaterThan(0);
			expect(dispatcherCallers.length).toBeGreaterThan(0);
		});

		it('[P1] Telemetry.identify() and Telemetry.groupIdentify() redact secrets/PII via TelemetryRedactionGate', async () => {
			const { Telemetry: RealTelemetry } =
				await vi.importActual<typeof import('@/telemetry')>('@/telemetry');
			const rudderIdentify = vi.fn();
			const rudderGroup = vi.fn();
			const postHogIdentify = vi.fn();
			const postHogGroupIdentify = vi.fn();

			const instanceSettings = {
				instanceId: 'inst-1',
				installId: 'install-1',
			} as unknown as InstanceSettings;

			const postHog = {
				identify: postHogIdentify,
				groupIdentify: postHogGroupIdentify,
			} as never;

			const telemetry = new RealTelemetry(
				makeLogger(),
				postHog,
				mock(),
				instanceSettings,
				mock(),
				mock(),
				mock(),
				mock(),
			);

			// Attach mock RudderStack sink directly (mirrors init() wiring without network calls).
			Object.assign(telemetry as unknown as Record<string, unknown>, {
				rudderStack: { identify: rudderIdentify, group: rudderGroup },
			});

			telemetry.identify(
				{
					apiKey: 'sk-live-secret-identify-12345',
					authorization: 'Bearer super-secret-jwt-token',
				},
				'user-1',
			);
			telemetry.groupIdentify({
				userId: 'user-1',
				traits: {
					authorization: 'Bearer super-secret-group-token',
				},
			});

			expect(rudderIdentify).toHaveBeenCalledTimes(1);
			expect(rudderGroup).toHaveBeenCalledTimes(1);
			expect(postHogIdentify).toHaveBeenCalledTimes(1);
			expect(postHogGroupIdentify).toHaveBeenCalledTimes(1);

			const allSent = JSON.stringify([
				rudderIdentify.mock.calls,
				rudderGroup.mock.calls,
				postHogIdentify.mock.calls,
				postHogGroupIdentify.mock.calls,
			]);
			expect(allSent).not.toContain('sk-live-secret-identify-12345');
			expect(allSent).not.toContain('super-secret-jwt-token');
			expect(allSent).not.toContain('super-secret-group-token');
		});
	});
});
