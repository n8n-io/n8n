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

import { Telemetry } from '@/telemetry';
import { UserService } from '@/services/user.service';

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
		it('[P1] session bootstrap controllers never pass featureFlagResolver to UserService.toPublic()', () => {
			const controllers = [
				'packages/cli/src/controllers/auth.controller.ts',
				'packages/cli/src/controllers/owner.controller.ts',
				'packages/cli/src/controllers/invitation.controller.ts',
			];

			for (const relPath of controllers) {
				const source = readFileSync(join(REPO_ROOT, relPath), 'utf8');
				expect(source).toContain('posthog: this.postHog');
				expect(source).not.toContain('featureFlagResolver');
			}
		});

		it('[P1] production Telemetry service bypasses TelemetryRedactionGate/TelemetrySpineDispatcher and only redacts USER_CALLED_MCP_TOOL_EVENT', () => {
			const telemetrySource = readFileSync(
				join(REPO_ROOT, 'packages/cli/src/telemetry/index.ts'),
				'utf8',
			);

			expect(telemetrySource).not.toContain('TelemetryRedactionGate');
			expect(telemetrySource).not.toContain('TelemetrySpineDispatcher');
			expect(telemetrySource).toContain('eventName === USER_CALLED_MCP_TOOL_EVENT');
		});

		it('[P0] real Telemetry.track() leaks raw secrets and PII directly to RudderStack and PostHog on non-MCP events', () => {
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
			// Inject mocked RudderStack client onto the private field to simulate active diagnostics.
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
				expect(wire).toContain('invite-secret-999');
				expect(wire).toContain('reset-secret-888');
				expect(wire).toContain('sk-proj-supersecretkey1234567890abcdef');
				expect(wire).toContain('ghp_1234567890abcdefghijklmnopqrstuvwxyz');
				expect(wire).toContain('alice@corp.com');
			}
		});

		it('[P1] backend feature-flag gates outside knowledge/skills still call PostHogClient directly', () => {
			const unmigratedGates = [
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

			for (const relPath of unmigratedGates) {
				const source = readFileSync(join(REPO_ROOT, relPath), 'utf8');
				expect(source).toContain('PostHogClient');
				expect(source).not.toContain('CliFeatureFlagService');
			}
		});
	});

	describe('Vector 2: Air-Gapped / Telemetry-Off Breakage & Precedence Conflicts', () => {
		it('[P0] Tier-1 N8N_FEATURE_FLAG_OVERRIDES bypasses Tier-2 LicenseEntitlementReader, unlocking unlicensed enterprise features', async () => {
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

			// Unlicensed feature is enabled solely via env override!
			expect(single).toEqual({ value: true, payload: undefined, source: 'env-override' });
			expect(all.featureFlags.enterprise_licensed_flag).toBe(true);
		});

		it('[P1] typed GlobalConfig booleans silently overwrite explicit N8N_FEATURE_FLAG_OVERRIDES=false', async () => {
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

			// Explicit false in N8N_FEATURE_FLAG_OVERRIDES was overwritten by collectionsEnabled=true.
			expect(res).toMatchObject({ value: true, source: 'env-override' });
		});

		it('[P1] resolve() vs resolveAll() divergence: PostHog instance flags resolve individually but vanish in resolveAll() when ctx.user is absent', async () => {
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
			// Divergent result for the exact same context:
			expect(bundle.featureFlags[KNOWLEDGE_COLLECTIONS_FLAG]).toBe(false);
		});

		it('[P1] StaticSnapshotFlagProvider has no in-flight deduplication (thundering herd on cold remote refresh)', async () => {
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

			// All 20 concurrent callers triggered 20 duplicate HTTP fetches!
			expect(fetcher).toHaveBeenCalledTimes(20);
		});

		it('[P1] StaticSnapshotFlagProvider.parseSnapshot() promotes arbitrary metadata strings when featureFlags is absent and copies __proto__ payloads', async () => {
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

				// Top-level metadata string leaked into featureFlags map:
				expect(bundle.featureFlags.schemaVersion).toBe('2.0');
				// __proto__ assignment mutated the prototype of featureFlagPayloads:
				expect((bundle.featureFlagPayloads as Record<string, unknown>).polluted).toBe(true);
			} finally {
				await rm(tempDir, { recursive: true, force: true });
			}
		});

		it('[P1] UserService.toPublic({ featureFlagResolver }) mutates publicUser after the 1500ms timeout resolves', async () => {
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

				// Late resolution mutates the already-returned object in-place!
				finishResolve({ featureFlags: { late_flag: true }, featureFlagPayloads: {} });
				await Promise.resolve();
				await Promise.resolve();

				expect(publicUser.featureFlags).toEqual({ late_flag: true });
			} finally {
				vi.useRealTimers();
			}
		});
	});

	describe('Vector 3: Telemetry Secret & PII Leakage (N8N-11628 / ADO-5852 / AST-2137)', () => {
		it('[P0] TelemetryRedactionGate is pure honor-system by default: setting redacted: true smuggles raw secrets and PII straight through', () => {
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
			expect(result.accepted).toBe(true);
			if (result.accepted && result.envelope.payload.kind === 'inline') {
				const wire = JSON.stringify(result.envelope.payload.value);
				expect(wire).toContain('invite-token-raw-123');
				expect(wire).toContain('reset-token-raw-456');
				expect(wire).toContain('sk-proj-1234567890abcdef1234567890abcdef');
				expect(wire).toContain('ghp_1234567890abcdefghijklmnopqrstuvwxyz');
				expect(wire).toContain('mcp_secret_token_xyz');
				expect(wire).toContain('bob@acme.com');
			}
		});

		it('[P0] TelemetryRedactionGate trusts caller-supplied payload.bytes when no hook is set, allowing a 1 MiB payload past the 64 KiB cap', () => {
			const gate = new TelemetryRedactionGate();
			const hugeString = 'X'.repeat(1024 * 1024); // 1 MiB
			const envelope = makeEnvelope({
				payload: {
					kind: 'inline',
					value: { dump: hugeString },
					bytes: 10, // Spoofed!
					redacted: true,
				},
			});

			const result = gate.verifyAndRedact(envelope, { maxInlineBytes: 65_536 });
			expect(result.accepted).toBe(true);
		});

		it('[P0] TelemetryRedactionGate never redacts blob_ref.uri query credentials or envelope metadata even WITH a strict hook', () => {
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
			expect(result.accepted).toBe(true);
			if (result.accepted && result.envelope.payload.kind === 'blob_ref') {
				expect(result.envelope.payload.ref.uri).toContain('RAW_AWS_SIG_999');
				expect(result.envelope.payload.ref.uri).toContain('invite-777');
				expect(result.envelope.executionId).toContain('sk-live-secret');
			}
		});

		it('[P0] redactTelemetryProperties() (even when wired as TelemetryRedactionGate hook) is bypassed via toJSON() and *_id / *_hash identifier exemptions', () => {
			const gate = new TelemetryRedactionGate();
			gate.setRedactionHook({
				redact: (payload) =>
					redactTelemetryProperties(
						payload as Record<string, string | number | boolean | object | null | undefined>,
					),
			});

			const smuggledPayload = {
				// 1. Own enumerable toJSON() function survives redactPropertyValue() untouched and executes during JSON.stringify!
				nested: {
					toJSON: () => ({
						leakedKey: 'sk-proj-tojson-exfil-1234567890abcdef',
						inviteUrl: 'https://app.n8n.io/signup?token=tojson-invite-secret',
					}),
				},
				// 2. Keys ending in _id / _hash bypass redactTelemetryText() completely!
				session_id: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.rawjwt',
				invite_hash: 'https://app.n8n.io/change-password?token=hash-bypass-secret',
				user_id: 'ceo-private@acme.com',
				// 3. Free-text user prompt / non-end-anchored secret key with unstructured secret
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

			expect(result.accepted).toBe(true);
			if (result.accepted && result.envelope.payload.kind === 'inline') {
				const serialized = JSON.stringify(result.envelope.payload.value);
				// toJSON() exfiltrated raw secrets on serialization!
				expect(serialized).toContain('sk-proj-tojson-exfil-1234567890abcdef');
				expect(serialized).toContain('tojson-invite-secret');
				// *_id / *_hash identifier exemptions leaked JWT, reset URL, and email!
				expect(serialized).toContain('rawjwt');
				expect(serialized).toContain('hash-bypass-secret');
				expect(serialized).toContain('ceo-private@acme.com');
			}
		});

		it('[P2] circular payload passes TelemetryRedactionGate when no hook is set and crashes downstream exporter serialization', () => {
			const gate = new TelemetryRedactionGate();
			const circular: Record<string, unknown> = { ok: true };
			circular.self = circular;

			const res = gate.verifyAndRedact(
				makeEnvelope({
					payload: { kind: 'inline', value: circular, bytes: 32, redacted: true },
				}),
			);

			// Accepted by gate without hook, then crashes any JSON-serializing exporter:
			expect(res.accepted).toBe(true);
			if (res.accepted && res.envelope.payload.kind === 'inline') {
				expect(() => JSON.stringify(res.envelope.payload.value)).toThrow(TypeError);
			}
		});
	});

	describe('Vector 4: Bounded Exporter OOM, Stall & Silent Data Loss', () => {
		it('[P0] BoundedExporterQueue trusts spoofed/negative payload.bytes, allowing unbounded memory growth past maxQueuedBytes', () => {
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
				const enqueued = queue.enqueue(
					makeEnvelope({
						eventId: `evt-oom-${i}`,
						payload: {
							kind: 'inline',
							value: { blob: halfMegPayload },
							bytes: -100, // Negative spoofed byte count!
							redacted: true,
						},
					}),
				);
				expect(enqueued).toBe(true);
			}

			const stats = queue.getStats();
			// ~10 MiB actually queued in V8 heap while maxQueuedBytes is 1 KiB and queuedBytes went negative!
			expect(stats.queuedEvents).toBe(20);
			expect(stats.queuedBytes).toBe(-2000);
			expect(stats.droppedEvents).toBe(0);
		});

		it('[P0] BoundedExporterQueue permanently drops billing/metering events on a single transient 429/500 error (zero retry, zero DLQ)', async () => {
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

			// All 5 billing events were permanently spliced out and dropped; next flush has 0 events to retry!
			const secondFlush = await queue.flushOnce();
			expect(secondFlush).toBe(0);
			expect(queue.getStats()).toEqual({
				queuedEvents: 0,
				queuedBytes: 0,
				exportedEvents: 0,
				droppedEvents: 5,
				failedBatches: 1,
			});
		});

		it('[P1] TelemetrySpineDispatcher.flushAll() hangs forever if one downstream exporter stalls', async () => {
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

			dispatcher.registerExporter(hungExporter);
			dispatcher.registerExporter(healthyExporter);
			dispatcher.dispatch([makeEnvelope()], { diagnosticsEnabled: true });

			const outcome = await Promise.race([
				dispatcher.flushAll().then(() => 'flushed'),
				new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout('hung'), 50)),
			]);

			expect(outcome).toBe('hung');
		});

		it('[P1] 100k event flood: flushAll() only drains one maxBatchSize slice (100 of 1,000 queued), dropping 900 on shutdown', async () => {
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

			const summary = dispatcher.dispatch(flood, { diagnosticsEnabled: true });
			expect(summary.enqueuedByExporter['otel-flood']).toBe(1_000);
			expect(summary.droppedByExporter['otel-flood']).toBe(99_000);

			const flushed = await dispatcher.flushAll();
			expect(flushed['otel-flood']).toBe(100);
			// 900 events remain stranded in memory after flushAll() with no drain()/shutdown() helper:
			expect(queue.getStats().queuedEvents).toBe(900);
		});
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

		it('[P0] crash between writer.writeEnded() and checkpoints.commitCursor() causes duplicate ledger writes on restart', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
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

			// Process restarts -> fresh ExecutionLedgerCursorConsumer with empty in-memory seenEventIds:
			const consumerAfterRestart = new ExecutionLedgerCursorConsumer();
			const res = await consumerAfterRestart.pollOnce(feed, writer, checkpoints);

			expect(res.processed).toBe(1);
			expect(res.skippedDuplicates).toBe(0);
			// Same execution was projected TWICE!
			expect(writer.writeEnded).toHaveBeenCalledTimes(2);
		});

		it('[P0] concurrent pollOnce() calls on the SAME consumer race past seenEventIds and double-write every event', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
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
			const [r1, r2] = await Promise.all([
				consumer.pollOnce(feed, writer, checkpoints),
				consumer.pollOnce(feed, writer, checkpoints),
			]);

			expect(r1.processed).toBe(2);
			expect(r2.processed).toBe(2);
			// 2 events written 4 times!
			expect(writer.writeEnded).toHaveBeenCalledTimes(4);
		});

		it('[P0] concurrent workers without CAS/monotonicity check regress committed cursor backwards (cur-20 -> cur-10)', async () => {
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
				writeEnded: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
			};

			let savedCursor: string | null = null;
			const committedHistory: string[] = [];
			const checkpoints: CursorCheckpointStore = {
				getCursor: async () => savedCursor,
				commitCursor: async (_id, cursor) => {
					savedCursor = cursor;
					committedHistory.push(cursor);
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

			// Cursor regressed backwards from cur-20 to cur-10!
			expect(committedHistory).toEqual(['cur-20', 'cur-10']);
			expect(savedCursor).toBe('cur-10');
		});

		it('[P1] blob_ref payloads and invalid timestamps silently corrupt execution_ledger writes', async () => {
			const writeEnded = vi.fn().mockResolvedValue({ hasOwnerProject: true });
			const writer: ExecutionLedgerWriter = {
				writeStarted: vi.fn().mockResolvedValue({ hasOwnerProject: true }),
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

			expect(writeEnded).toHaveBeenCalledTimes(1);
			const writtenFacts = writeEnded.mock.calls[0][0];
			expect(writtenFacts.workflowId).toBe('exec-999');
			expect(writtenFacts.workflowName).toBe('agent_run');
			expect(writtenFacts.mode).toBe('internal');
			expect(writtenFacts.runtimeMs).toBe(0);
			expect(Number.isNaN(writtenFacts.occurredAt.getTime())).toBe(true);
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
