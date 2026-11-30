import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EVAL_COLLECTIONS_FLAG, KNOWLEDGE_COLLECTIONS_FLAG } from '@n8n/api-types';
import {
	BoundedExporterQueue,
	type BoundedTelemetryExporter,
	type CursorCheckpointStore,
	type ExecutionCursorFeedV2,
	type ExecutionEventEnvelope,
	ExecutionLedgerCursorConsumer,
	type ExecutionLedgerEventPayload,
	type ExecutionLedgerWriter,
	type ExecutionSecurityContext,
	FeatureFlagRegistry,
	FeatureFlagResolverService,
	PostHogFlagProvider,
	StaticSnapshotFlagProvider,
	TelemetryRedactionGate,
	TelemetrySpineDispatcher,
} from '@n8n/backend-services';
import type { GlobalConfig } from '@n8n/config';
import { redactTelemetryProperties } from '@n8n/telemetry';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { UserService } from '@/services/user.service';
import { Telemetry } from '@/telemetry';

vi.unmock('@/telemetry');

const REPO_ROOT = resolve(__dirname, '../../../../..');

function makeGlobalConfig(overrides: Record<string, unknown> = {}): GlobalConfig {
	return {
		diagnostics: { enabled: false },
		deployment: { type: 'default' },
		instanceSettingsLoader: { ownerManagedByEnv: false },
		instanceAi: { evalInstance: false, nodeUsageEnabled: false },
		evaluation: {
			collectionsEnabled: false,
			configEvalsEnabled: false,
			agentEvalsEnabled: false,
		},
		workflows: { groupsWithTriggersEnabled: false, groupsWithManyBoundariesEnabled: false },
		featureFlags: {
			override: {},
			snapshotPath: '',
			snapshotUrl: '',
			snapshotMaxBytes: 262_144,
			snapshotRefreshIntervalMs: 1_800_000,
		},
		...overrides,
	} as unknown as GlobalConfig;
}

const BASE_SECURITY_CONTEXT: ExecutionSecurityContext = {
	actor: { id: 'user-redteam', kind: 'user' },
	authMethod: 'session',
	projectId: 'proj-redteam',
	redactionFloor: { policyId: 'strict', version: '1' },
	trustSource: 'local',
};

function makeEnvelope<T = Record<string, unknown>>(
	overrides: Partial<ExecutionEventEnvelope<T>> = {},
): ExecutionEventEnvelope<T> {
	return {
		eventId: 'evt-1',
		cursor: 'cur-1',
		executionId: 'exec-1',
		executionKind: 'workflow_v2',
		status: 'completed',
		timestamp: '2026-11-30T12:00:00.000Z',
		securityContext: BASE_SECURITY_CONTEXT,
		payload: {
			kind: 'inline',
			value: { ok: true } as unknown as T,
			bytes: 12,
			redacted: true,
		},
		...overrides,
	};
}

describe('Track 5 Red Team — Topology-Agnostic Feature Flags & Redacted Telemetry', () => {
	describe('Vector 1: Wiring Reality vs. Theatre', () => {
		it('[P1] session bootstrap controllers pass featureFlagResolver to UserService.toPublic()', () => {
			const controllers = [
				'packages/cli/src/controllers/auth.controller.ts',
				'packages/cli/src/controllers/owner.controller.ts',
				'packages/cli/src/controllers/invitation.controller.ts',
			];

			for (const relPath of controllers) {
				const source = readFileSync(join(REPO_ROOT, relPath), 'utf8');
				expect(source, `${relPath} must wire featureFlagResolver into toPublic()`).toContain(
					'featureFlagResolver',
				);
			}
		});

		it('[P1] production Telemetry service routes through TelemetryRedactionGate instead of MCP-only redaction', () => {
			const telemetrySource = readFileSync(
				join(REPO_ROOT, 'packages/cli/src/telemetry/index.ts'),
				'utf8',
			);

			expect(telemetrySource).toContain('TelemetryRedactionGate');
			expect(telemetrySource).not.toContain('eventName === USER_CALLED_MCP_TOOL_EVENT');
		});

		it('[P0] real Telemetry.track() redacts secrets and PII before sending to RudderStack and PostHog on non-MCP events', () => {
			const rudderTrack = vi.fn();
			const postHogTrack = vi.fn();

			const telemetry = new Telemetry(
				mock(),
				{ track: postHogTrack } as never,
				mock(),
				{ instanceId: 'inst-redteam', installId: 'install-1' } as never,
				mock(),
				makeGlobalConfig(),
				mock(),
				mock(),
			);
			(telemetry as unknown as { rudderStack: { track: typeof rudderTrack } }).rudderStack = {
				track: rudderTrack,
			};

			const rawSecrets = {
				user_id: 'user-1',
				invite_url: 'https://n8n.example.com/signup?inviterId=1&token=invite-secret-999',
				reset_link: 'https://n8n.example.com/change-password?token=reset-secret-888',
				authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature123',
				api_key: 'sk-proj-supersecretkey1234567890abcdef',
				github_token: 'ghp_1234567890abcdefghijklmnopqrstuvwxyz',
				user_prompt: 'Please email alice@corp.com my SSN 123-45-6789',
			};

			telemetry.track('User invited', rawSecrets);

			expect(rudderTrack).toHaveBeenCalledTimes(1);
			expect(postHogTrack).toHaveBeenCalledTimes(1);

			const sentToRudder = JSON.stringify(rudderTrack.mock.calls[0][0]);
			const sentToPostHog = JSON.stringify(postHogTrack.mock.calls[0][0]);

			for (const wire of [sentToRudder, sentToPostHog]) {
				expect(wire).not.toContain('invite-secret-999');
				expect(wire).not.toContain('reset-secret-888');
				expect(wire).not.toContain('sk-proj-supersecretkey1234567890abcdef');
				expect(wire).not.toContain('ghp_1234567890abcdefghijklmnopqrstuvwxyz');
				expect(wire).not.toContain('alice@corp.com');
			}
		});

		it('[P1] backend feature-flag gates use CliFeatureFlagService instead of calling PostHogClient directly', () => {
			const gates = [
				'packages/cli/src/credentials/credential-descriptions.service.ts',
				'packages/cli/src/workflows/node-group-rules-flag-gate.ts',
				'packages/cli/src/modules/agent-evals/agent-evals-flag-gate.ts',
				'packages/cli/src/modules/agents/agent-sandbox-files.service.ts',
				'packages/cli/src/modules/agents/simulation/safe-testing-flag-gate.ts',
				'packages/cli/src/modules/mcp/mcp-protected-resource.ts',
				'packages/cli/src/modules/skills/services/skill-sync-flag-gate.ts',
				'packages/cli/src/modules/instance-ai/self-healing/self-healing-configuration.service.ts',
				'packages/cli/src/modules/instance-ai/browser/instance-ai-cloud-browser.service.ts',
			];

			for (const relPath of gates) {
				const source = readFileSync(join(REPO_ROOT, relPath), 'utf8');
				expect(source, `${relPath} must use CliFeatureFlagService`).toContain(
					'CliFeatureFlagService',
				);
				expect(source, `${relPath} must not bypass resolver via PostHogClient`).not.toContain(
					'PostHogClient',
				);
			}
		});
	});

	describe('Vector 2: Air-Gapped / Telemetry-Off Breakage & Precedence Conflicts', () => {
		it('[P0] Tier-2 LicenseEntitlementReader cannot be bypassed by Tier-1 N8N_FEATURE_FLAG_OVERRIDES', async () => {
			const globalConfig = makeGlobalConfig({
				featureFlags: {
					override: { enterprise_licensed_flag: true },
					snapshotPath: '',
					snapshotUrl: '',
					snapshotMaxBytes: 262_144,
					snapshotRefreshIntervalMs: 1_800_000,
				},
			});

			const registry = new FeatureFlagRegistry();
			registry.register({
				key: 'enterprise_licensed_flag',
				defaultValue: false,
				licenseFeature: 'feat:enterprise_only',
				scope: 'instance',
			});

			const resolver = new FeatureFlagResolverService(
				globalConfig,
				registry,
				new PostHogFlagProvider(mock(), globalConfig),
				new StaticSnapshotFlagProvider(globalConfig),
			);
			resolver.setLicenseEntitlementReader({ isLicensed: () => false });

			const ctx = { instanceId: 'inst-1', deploymentType: 'default' as const };
			const single = await resolver.resolve('enterprise_licensed_flag', ctx);
			const all = await resolver.resolveAll(ctx);

			expect(single.value).toBe(false);
			expect(all.featureFlags.enterprise_licensed_flag).toBe(false);
		});

		it('[P1] explicit N8N_FEATURE_FLAG_OVERRIDES=false takes precedence over typed GlobalConfig booleans', async () => {
			const globalConfig = makeGlobalConfig({
				evaluation: {
					collectionsEnabled: true,
					configEvalsEnabled: false,
					agentEvalsEnabled: false,
				},
				featureFlags: {
					override: { [EVAL_COLLECTIONS_FLAG]: false },
					snapshotPath: '',
					snapshotUrl: '',
					snapshotMaxBytes: 262_144,
					snapshotRefreshIntervalMs: 1_800_000,
				},
			});

			const resolver = new FeatureFlagResolverService(
				globalConfig,
				new FeatureFlagRegistry(),
				new PostHogFlagProvider(mock(), globalConfig),
				new StaticSnapshotFlagProvider(globalConfig),
			);

			const res = await resolver.resolve(EVAL_COLLECTIONS_FLAG, {
				instanceId: 'inst-1',
				deploymentType: 'default',
			});

			expect(res).toMatchObject({ value: false, source: 'env-override' });
		});

		it('[P1] resolve() and resolveAll() return consistent PostHog instance flags when ctx.user is absent', async () => {
			const globalConfig = makeGlobalConfig({ diagnostics: { enabled: true } });
			const postHogClient = {
				getFeatureFlagsAndPayloads: vi.fn().mockResolvedValue({
					featureFlags: {},
					featureFlagPayloads: {},
				}),
				getFeatureFlagForInstance: vi.fn().mockResolvedValue(true),
			};

			const resolver = new FeatureFlagResolverService(
				globalConfig,
				new FeatureFlagRegistry(),
				new PostHogFlagProvider(postHogClient as never, globalConfig),
				new StaticSnapshotFlagProvider(globalConfig),
			);

			const instanceOnlyCtx = { instanceId: 'inst-cloud', deploymentType: 'cloud' as const };
			const single = await resolver.resolve(KNOWLEDGE_COLLECTIONS_FLAG, instanceOnlyCtx);
			const bundle = await resolver.resolveAll(instanceOnlyCtx);

			expect(single).toEqual({ value: true, source: 'posthog' });
			expect(bundle.featureFlags[KNOWLEDGE_COLLECTIONS_FLAG]).toBe(true);
		});

		it('[P1] StaticSnapshotFlagProvider deduplicates concurrent cold remote refreshes into a single fetch', async () => {
			const globalConfig = makeGlobalConfig({
				diagnostics: { enabled: false },
				featureFlags: {
					override: {},
					snapshotPath: '',
					snapshotUrl: 'https://flags.internal.example/snapshot.json',
					snapshotMaxBytes: 262_144,
					snapshotRefreshIntervalMs: 1_800_000,
				},
			});

			const provider = new StaticSnapshotFlagProvider(globalConfig);
			const fetcher = vi.fn().mockImplementation(async () => {
				await new Promise((r) => setTimeout(r, 25));
				return {
					status: 200,
					etag: '"v1"',
					bodyText: JSON.stringify({ featureFlags: { my_flag: true }, featureFlagPayloads: {} }),
				};
			});
			provider.setFetcher(fetcher);

			const ctx = { instanceId: 'inst-1', deploymentType: 'default' as const };
			await Promise.all(Array.from({ length: 20 }, () => provider.getFlags(ctx)));

			expect(fetcher).toHaveBeenCalledTimes(1);
		});

		it('[P1] StaticSnapshotFlagProvider.parseSnapshot() does not leak metadata strings as flags or pollute featureFlagPayloads prototype via __proto__', async () => {
			const tempDir = await mkdtemp(join(tmpdir(), 'redteam-snap-'));
			const snapshotPath = join(tempDir, 'malformed.json');
			try {
				await writeFile(
					snapshotPath,
					'{"schemaVersion":"2.0","featureFlagPayloads":{"__proto__":{"polluted":true}}}',
					'utf8',
				);

				const globalConfig = makeGlobalConfig({
					featureFlags: {
						override: {},
						snapshotPath,
						snapshotUrl: '',
						snapshotMaxBytes: 262_144,
						snapshotRefreshIntervalMs: 1_800_000,
					},
				});

				const provider = new StaticSnapshotFlagProvider(globalConfig);
				const bundle = await provider.getFlags({
					instanceId: 'inst-1',
					deploymentType: 'default',
				});

				expect(bundle.featureFlags.schemaVersion).toBeUndefined();
				expect((bundle.featureFlagPayloads as Record<string, unknown>).polluted).toBeUndefined();
			} finally {
				await rm(tempDir, { recursive: true, force: true });
			}
		});

		it('[P1] UserService.toPublic({ featureFlagResolver }) does not mutate publicUser after the 1500ms timeout resolves', async () => {
			vi.useFakeTimers();
			try {
				const userService = new UserService(
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					makeGlobalConfig(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
					mock(),
				);

				let finishResolve!: (value: {
					featureFlags: Record<string, boolean>;
					featureFlagPayloads: Record<string, unknown>;
				}) => void;
				const slowResolver = {
					resolveAll: vi.fn().mockImplementation(
						() =>
							new Promise((resolvePromise) => {
								finishResolve = resolvePromise;
							}),
					),
				};

				const user = {
					id: 'u-1',
					email: 'u@example.com',
					firstName: 'Test',
					lastName: 'User',
					password: 'hash',
					personalizationAnswers: null,
					settings: {},
					disabled: false,
					mfaEnabled: false,
					createdAt: new Date('2026-01-01T00:00:00.000Z'),
					role: { slug: 'global:member' },
					authIdentities: [],
				};

				const pending = userService.toPublic(user as never, {
					featureFlagResolver: slowResolver as never,
				});

				await vi.advanceTimersByTimeAsync(1500);
				const publicUser = await pending;
				expect(publicUser.featureFlags).toBeUndefined();

				finishResolve({ featureFlags: { late_flag: true }, featureFlagPayloads: {} });
				await Promise.resolve();
				await Promise.resolve();

				expect(publicUser.featureFlags).toBeUndefined();
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('Vector 3: Telemetry Secret & PII Leakage (N8N-11628 / ADO-5852 / AST-2137)', () => {
		it('[P0] TelemetryRedactionGate redacts or rejects raw secrets and PII by default without requiring manual hook registration', () => {
			const gate = new TelemetryRedactionGate();
			const envelope = makeEnvelope({
				payload: {
					kind: 'inline',
					value: {
						inviteUrl: 'https://app.n8n.io/signup?token=invite-token-raw-123',
						resetUrl: 'https://app.n8n.io/change-password?token=reset-token-raw-456',
						authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyIjoiYWRtaW4ifQ.sig',
						openaiKey: 'sk-proj-1234567890abcdef1234567890abcdef',
						githubPat: 'ghp_1234567890abcdefghijklmnopqrstuvwxyz',
						mcpSecret: 'mcp_secret_token_xyz',
						prompt: 'Summarize confidential merger docs for bob@acme.com',
					},
					bytes: 320,
					redacted: true,
				},
			});

			const result = gate.verifyAndRedact(envelope);
			if (result.accepted && result.envelope.payload.kind === 'inline') {
				const wire = JSON.stringify(result.envelope.payload.value);
				expect(wire).not.toContain('invite-token-raw-123');
				expect(wire).not.toContain('reset-token-raw-456');
				expect(wire).not.toContain('sk-proj-1234567890abcdef1234567890abcdef');
				expect(wire).not.toContain('ghp_1234567890abcdefghijklmnopqrstuvwxyz');
				expect(wire).not.toContain('mcp_secret_token_xyz');
				expect(wire).not.toContain('bob@acme.com');
			}
		});

		it('[P0] TelemetryRedactionGate enforces maxInlineBytes against actual serialized size rather than trusting spoofed payload.bytes', () => {
			const gate = new TelemetryRedactionGate();
			const hugeString = 'X'.repeat(1024 * 1024); // 1 MiB
			const envelope = makeEnvelope({
				payload: {
					kind: 'inline',
					value: { dump: hugeString },
					bytes: 10, // Spoofed
					redacted: true,
				},
			});

			const result = gate.verifyAndRedact(envelope, { maxInlineBytes: 65_536 });
			expect(result.accepted).toBe(false);
			if (!result.accepted) {
				expect(result.reason).toBe('inline-bytes-exceeded');
			}
		});

		it('[P0] TelemetryRedactionGate redacts or rejects secrets in blob_ref.uri query parameters and envelope metadata', () => {
			const gate = new TelemetryRedactionGate();
			gate.setRedactionHook({
				redact: (payload) => redactTelemetryProperties(payload as Record<string, string>),
			});

			const blobEnvelope = makeEnvelope({
				executionId: 'exec-Bearer-sk-live-secret',
				payload: {
					kind: 'blob_ref',
					ref: {
						uri: 'https://s3.amazonaws.com/bucket/trace.json?X-Amz-Signature=RAW_AWS_SIG_999&token=invite-777',
						sha256: 'abc',
						bytes: 1024,
						contentType: 'application/json',
						expiresAt: '2026-12-01T00:00:00.000Z',
						redacted: true,
					},
				},
			});

			const result = gate.verifyAndRedact(blobEnvelope);
			if (result.accepted && result.envelope.payload.kind === 'blob_ref') {
				expect(result.envelope.payload.ref.uri).not.toContain('RAW_AWS_SIG_999');
				expect(result.envelope.payload.ref.uri).not.toContain('invite-777');
				expect(result.envelope.executionId).not.toContain('sk-live-secret');
			}
		});

		it('[P0] redactTelemetryProperties() blocks toJSON() secret exfiltration and scans *_id / *_hash values for embedded secrets and PII', () => {
			const gate = new TelemetryRedactionGate();
			gate.setRedactionHook({
				redact: (payload) =>
					redactTelemetryProperties(
						payload as Record<string, string | number | boolean | object | null | undefined>,
					),
			});

			const smuggledPayload = {
				nested: {
					toJSON: () => ({
						leakedKey: 'sk-proj-tojson-exfil-1234567890abcdef',
						inviteUrl: 'https://app.n8n.io/signup?token=tojson-invite-secret',
					}),
				},
				session_id: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.rawjwt',
				invite_hash: 'https://app.n8n.io/change-password?token=hash-bypass-secret',
				user_id: 'ceo-private@acme.com',
				password_reset_url: 'https://app.n8n.io/reset?code=opaque-reset-code-999',
			};

			const result = gate.verifyAndRedact(
				makeEnvelope({
					payload: {
						kind: 'inline',
						value: smuggledPayload,
						bytes: 256,
						redacted: true,
					},
				}),
			);

			if (result.accepted && result.envelope.payload.kind === 'inline') {
				const serialized = JSON.stringify(result.envelope.payload.value);
				expect(serialized).not.toContain('sk-proj-tojson-exfil-1234567890abcdef');
				expect(serialized).not.toContain('tojson-invite-secret');
				expect(serialized).not.toContain('rawjwt');
				expect(serialized).not.toContain('hash-bypass-secret');
				expect(serialized).not.toContain('ceo-private@acme.com');
			}
		});

		it('[P2] TelemetryRedactionGate fails closed on circular payloads even when no custom hook is registered', () => {
			const gate = new TelemetryRedactionGate();
			const circular: Record<string, unknown> = { ok: true };
			circular.self = circular;

			const res = gate.verifyAndRedact(
				makeEnvelope({
					payload: { kind: 'inline', value: circular, bytes: 32, redacted: true },
				}),
			);

			expect(res.accepted).toBe(false);
		});
	});

	describe('Vector 4: Bounded Exporter OOM, Stall & Silent Data Loss', () => {
		it('[P0] BoundedExporterQueue enforces maxQueuedBytes using actual non-negative byte sizes instead of trusting spoofed/negative payload.bytes', () => {
			const exporter: BoundedTelemetryExporter = {
				name: 'otel-sink',
				kind: 'otel',
				exportBatch: vi.fn().mockResolvedValue(undefined),
			};
			const queue = new BoundedExporterQueue(exporter, {
				maxQueuedEvents: 50,
				maxQueuedBytes: 1_024, // 1 KiB strict cap
			});

			const halfMegPayload = 'A'.repeat(512 * 1024);
			for (let i = 0; i < 20; i++) {
				queue.enqueue(
					makeEnvelope({
						eventId: `evt-oom-${i}`,
						payload: {
							kind: 'inline',
							value: { blob: halfMegPayload },
							bytes: -100, // Spoofed negative byte count
							redacted: true,
						},
					}),
				);
			}

			const stats = queue.getStats();
			expect(stats.queuedBytes).toBeGreaterThanOrEqual(0);
			expect(stats.queuedBytes).toBeLessThanOrEqual(1_024);
			expect(stats.droppedEvents).toBeGreaterThan(0);
		});

		it('[P0] BoundedExporterQueue retains/retries billing metering events on transient 429/500 sink errors instead of dropping them permanently', async () => {
			const meteringExporter: BoundedTelemetryExporter = {
				name: 'billing-metering',
				kind: 'metering',
				exportBatch: vi
					.fn()
					.mockRejectedValueOnce(new Error('HTTP 429 Too Many Requests'))
					.mockResolvedValue(undefined),
			};

			const queue = new BoundedExporterQueue(meteringExporter, {
				maxQueuedEvents: 100,
				maxBatchSize: 10,
			});

			for (let i = 0; i < 5; i++) {
				queue.enqueue(makeEnvelope({ eventId: `bill-${i}` }));
			}

			const firstFlush = await queue.flushOnce();
			expect(firstFlush).toBe(0);

			const secondFlush = await queue.flushOnce();
			expect(secondFlush).toBe(5);
			expect(queue.getStats().exportedEvents).toBe(5);
			expect(queue.getStats().droppedEvents).toBe(0);
		});

		it('[P1] TelemetrySpineDispatcher.flushAll() bounds slow/hung exporters with a timeout so graceful shutdown completes', async () => {
			const gate = new TelemetryRedactionGate();
			const dispatcher = new TelemetrySpineDispatcher(gate);

			const hungExporter: BoundedTelemetryExporter = {
				name: 'hung-sink',
				kind: 'insights',
				exportBatch: () => new Promise<void>(() => {}), // Never resolves
			};
			const healthyExporter: BoundedTelemetryExporter = {
				name: 'healthy-sink',
				kind: 'otel',
				exportBatch: vi.fn().mockResolvedValue(undefined),
			};

			dispatcher.registerExporter(hungExporter, { exportTimeoutMs: 50 });
			dispatcher.registerExporter(healthyExporter);
			dispatcher.dispatch([makeEnvelope()], { diagnosticsEnabled: true });

			const outcome = await Promise.race([
				dispatcher.flushAll().then(() => 'flushed'),
				new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout('hung'), 250)),
			]);

			expect(outcome).toBe('flushed');
		});

		it('[P1] TelemetrySpineDispatcher.flushAll() drains all queued events across batches on flush/shutdown', async () => {
			const gate = new TelemetryRedactionGate();
			const dispatcher = new TelemetrySpineDispatcher(gate);

			const exporter: BoundedTelemetryExporter = {
				name: 'otel-flood',
				kind: 'otel',
				exportBatch: vi.fn().mockResolvedValue(undefined),
			};
			const queue = dispatcher.registerExporter(exporter, {
				maxQueuedEvents: 1_000,
				maxQueuedBytes: 4 * 1024 * 1024,
				maxBatchSize: 100,
			});

			const flood = Array.from({ length: 100_000 }, (_, i) =>
				makeEnvelope({
					eventId: `flood-${i}`,
					payload: { kind: 'inline', value: { i }, bytes: 32, redacted: true },
				}),
			);

			dispatcher.dispatch(flood, { diagnosticsEnabled: true });
			await dispatcher.flushAll();

			expect(queue.getStats().queuedEvents).toBe(0);
		}, 30_000);
	});

	describe('Vector 5: ExecutionLedgerCursorConsumer Races, Crashes & Drift', () => {
		const makeLedgerEvent = (
			eventId: string,
			cursor: string,
			overrides: Partial<ExecutionEventEnvelope<ExecutionLedgerEventPayload>> = {},
		): ExecutionEventEnvelope<ExecutionLedgerEventPayload> => ({
			eventId,
			cursor,
			executionId: `exec-${eventId}`,
			executionKind: 'workflow_v2',
			status: 'completed',
			timestamp: '2026-11-30T12:00:00.000Z',
			securityContext: BASE_SECURITY_CONTEXT,
			payload: {
				kind: 'inline',
				value: { workflowId: 'wf-1', workflowName: 'Billing Sync', mode: 'webhook', runtimeMs: 50 },
				bytes: 64,
				redacted: true,
			},
			...overrides,
		});

		it('[P0] crash between writer.writeEnded() and checkpoints.commitCursor() does not cause duplicate ledger writes on restart', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				getBacklogStats: vi.fn().mockReturnValue({ bufferedCount: 0, droppedCount: 0 }),
				writeEnded: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			};

			let savedCursor: string | null = null;
			let failNextCommit = true;
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => savedCursor,
				commitCursor: async (_id, cursor) => {
					if (failNextCommit) {
						failNextCommit = false;
						throw new Error('DB connection lost before cursor commit');
					}
					savedCursor = cursor;
				},
			};

			const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => ({
					events: [makeLedgerEvent('evt-bill-1', 'cur-1')],
					nextCursor: 'cur-1',
					hasMore: false,
				}),
			};

			const consumerBeforeCrash = new ExecutionLedgerCursorConsumer();
			await expect(consumerBeforeCrash.pollOnce(feed, writer, checkpoints)).rejects.toThrow(
				'DB connection lost',
			);

			const consumerAfterRestart = new ExecutionLedgerCursorConsumer();
			await consumerAfterRestart.pollOnce(feed, writer, checkpoints);

			expect(writer.writeEnded).toHaveBeenCalledTimes(1);
		});

		it('[P0] concurrent pollOnce() calls on the same consumer are serialized and do not double-write events', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				getBacklogStats: vi.fn().mockReturnValue({ bufferedCount: 0, droppedCount: 0 }),
				writeEnded: vi.fn().mockImplementation(async () => {
					await new Promise((r) => setTimeout(r, 15));
					return { hasOwnerProject: true };
				}),
			};

			let savedCursor: string | null = null;
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => savedCursor,
				commitCursor: async (_id, cursor) => {
					savedCursor = cursor;
				},
			};

			const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => ({
					events: [makeLedgerEvent('evt-race-1', 'cur-1'), makeLedgerEvent('evt-race-2', 'cur-2')],
					nextCursor: 'cur-2',
					hasMore: false,
				}),
			};

			const consumer = new ExecutionLedgerCursorConsumer();
			await Promise.all([
				consumer.pollOnce(feed, writer, checkpoints),
				consumer.pollOnce(feed, writer, checkpoints),
			]);

			expect(writer.writeEnded).toHaveBeenCalledTimes(2);
		});

		it('[P0] concurrent workers enforce monotonic cursor commits and never regress committed cursor backwards', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				getBacklogStats: vi.fn().mockReturnValue({ bufferedCount: 0, droppedCount: 0 }),
				writeEnded: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			};

			let savedCursor: string | null = null;
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => savedCursor,
				commitCursor: async (_id, cursor) => {
					savedCursor = cursor;
				},
			};

			let releaseSlowWorker!: () => void;
			const slowFeed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => {
					await new Promise<void>((r) => {
						releaseSlowWorker = r;
					});
					return {
						events: [makeLedgerEvent('evt-old', 'cur-10')],
						nextCursor: 'cur-10',
						hasMore: true,
					};
				},
			};
			const fastFeed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => ({
					events: [makeLedgerEvent('evt-new', 'cur-20')],
					nextCursor: 'cur-20',
					hasMore: false,
				}),
			};

			const slowWorker = new ExecutionLedgerCursorConsumer();
			const fastWorker = new ExecutionLedgerCursorConsumer();

			const slowPromise = slowWorker.pollOnce(slowFeed, writer, checkpoints);
			await fastWorker.pollOnce(fastFeed, writer, checkpoints);
			expect(savedCursor).toBe('cur-20');

			releaseSlowWorker();
			await slowPromise;

			expect(savedCursor).toBe('cur-20');
		});

		it('[P1] blob_ref payloads and invalid timestamps do not silently write corrupted synthetic rows or Invalid Date to execution_ledger', async () => {
			const writeEnded = vi.fn().mockResolvedValue({ hasOwnerProject: true });
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				getBacklogStats: vi.fn().mockReturnValue({ bufferedCount: 0, droppedCount: 0 }),
				writeEnded,
			};
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => null,
				commitCursor: async () => {},
			};

			const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => ({
					events: [
						{
							eventId: 'evt-blob',
							cursor: 'cur-blob',
							executionId: 'exec-999',
							executionKind: 'agent_run',
							status: 'completed',
							timestamp: 'not-a-valid-date',
							securityContext: BASE_SECURITY_CONTEXT,
							payload: {
								kind: 'blob_ref',
								ref: {
									uri: 's3://bucket/exec-999.json',
									sha256: 'abc',
									bytes: 2048,
									contentType: 'application/json',
									expiresAt: '2026-12-01T00:00:00.000Z',
									redacted: true,
								},
							},
						},
					],
					nextCursor: 'cur-blob',
					hasMore: false,
				}),
			};

			const consumer = new ExecutionLedgerCursorConsumer();
			await consumer.pollOnce(feed, writer, checkpoints);

			expect(writeEnded).not.toHaveBeenCalled();
		});

		it('[P2] step-level, round-level, and unknown-status envelopes do not inflate processed count when nothing is written', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				getBacklogStats: vi.fn().mockReturnValue({ bufferedCount: 0, droppedCount: 0 }),
				writeEnded: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			};
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => null,
				commitCursor: async () => {},
			};
			const feed: ExecutionCursorFeedV2<ExecutionLedgerEventPayload> = {
				fetchAfter: async () => ({
					events: [
						makeLedgerEvent('evt-step', 'cur-1', { stepKind: 'graph' }),
						makeLedgerEvent('evt-round', 'cur-2', { round: 2 }),
						makeLedgerEvent('evt-waiting', 'cur-3', { status: 'waiting' }),
					],
					nextCursor: 'cur-3',
					hasMore: false,
				}),
			};

			const consumer = new ExecutionLedgerCursorConsumer();
			const res = await consumer.pollOnce(feed, writer, checkpoints);

			expect(writer.writeStarted).not.toHaveBeenCalled();
			expect(writer.writeEnded).not.toHaveBeenCalled();
			expect(res.processed).toBe(0);
		});
	});

	describe('What Held Up (Baseline Controls)', () => {
		it('[HELD UP] TelemetryRedactionGate rejects redacted: false envelopes and fails closed when a hook throws', () => {
			const gate = new TelemetryRedactionGate();
			const unredacted = gate.verifyAndRedact(
				makeEnvelope({
					payload: {
						kind: 'inline',
						value: { secret: 'raw' },
						bytes: 20,
						redacted: false as unknown as true,
					},
				}),
			);
			expect(unredacted).toEqual({ accepted: false, reason: 'unredacted-payload' });

			gate.setRedactionHook({
				redact: () => {
					throw new Error('regex engine boom');
				},
			});
			const hookBoom = gate.verifyAndRedact(makeEnvelope());
			expect(hookBoom).toEqual({ accepted: false, reason: 'redaction-hook-error' });
		});

		it('[HELD UP] TelemetrySpineDispatcher skips requiresDiagnostics exporters when diagnosticsEnabled=false', () => {
			const gate = new TelemetryRedactionGate();
			const dispatcher = new TelemetrySpineDispatcher(gate);
			const cloudSink: BoundedTelemetryExporter = {
				name: 'cloud-sink',
				kind: 'insights',
				requiresDiagnostics: true,
				exportBatch: vi.fn().mockResolvedValue(undefined),
			};
			dispatcher.registerExporter(cloudSink);

			const summary = dispatcher.dispatch([makeEnvelope()], { diagnosticsEnabled: false });
			expect(summary.enqueuedByExporter['cloud-sink']).toBe(0);
		});
	});
});
