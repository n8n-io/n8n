import {
	POLICY_REFUSAL_REASON,
	createRemediation,
	terminalRemediationFromState,
} from '../remediation';
import {
	createWorkItem,
	handleBuildOutcome,
	handleVerificationVerdict,
	formatAttemptHistory,
} from '../workflow-loop-controller';
import type {
	AttemptRecord,
	WorkflowBuildOutcome,
	WorkflowLoopState,
	VerificationResult,
} from '../workflow-loop-state';

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeState(overrides: Partial<WorkflowLoopState> = {}): WorkflowLoopState {
	return {
		workItemId: 'wi_test',
		threadId: 'thread_1',
		phase: 'building',
		status: 'active',
		source: 'create',
		rebuildAttempts: 0,
		...overrides,
	};
}

function makeOutcome(overrides: Partial<WorkflowBuildOutcome> = {}): WorkflowBuildOutcome {
	return {
		workItemId: 'wi_test',
		taskId: 'build_1',
		submitted: true,
		triggerType: 'manual_or_testable',
		needsUserInput: false,
		summary: 'Built workflow',
		...overrides,
	};
}

function makeVerdict(overrides: Partial<VerificationResult> = {}): VerificationResult {
	return {
		workItemId: 'wi_test',
		workflowId: 'wf_123',
		verdict: 'verified',
		summary: 'Execution succeeded',
		...overrides,
	};
}

// ── createWorkItem ──────────────────────────────────────────────────────────

describe('createWorkItem', () => {
	it('creates a new work item with building phase', () => {
		const item = createWorkItem('thread_1', 'create');
		expect(item.phase).toBe('building');
		expect(item.status).toBe('active');
		expect(item.source).toBe('create');
		expect(item.rebuildAttempts).toBe(0);
		expect(item.workItemId).toMatch(/^wi_/);
	});

	it('carries workflowId for modify source', () => {
		const item = createWorkItem('thread_1', 'modify', 'wf_existing');
		expect(item.source).toBe('modify');
		expect(item.workflowId).toBe('wf_existing');
	});
});

// ── handleBuildOutcome ──────────────────────────────────────────────────────

describe('handleBuildOutcome', () => {
	it('carries a user-skipped setup requirement onto the state', () => {
		const { state: next } = handleBuildOutcome(
			makeState(),
			[],
			makeOutcome({
				workflowId: 'wf_123',
				setupRequirement: { status: 'not_required', reason: 'skipped-by-user' },
			}),
		);

		expect(next.setupSkippedByUser).toBe(true);
	});

	it("clears a previous build's skipped-setup flag when setup is required again", () => {
		// A credential added after the skip must still route setup, so the flag can't be sticky.
		const { state: next } = handleBuildOutcome(
			{ ...makeState(), setupSkippedByUser: true },
			[],
			makeOutcome({
				workflowId: 'wf_123',
				setupRequirement: {
					status: 'required',
					reason: 'mocked-credentials',
					guidance: 'Route the workflow through setup so the user can add real credentials.',
				},
			}),
		);

		expect(next.setupSkippedByUser).toBe(false);
	});

	it('transitions to verifying when submitted and testable', () => {
		const state = makeState();
		const outcome = makeOutcome({
			workflowId: 'wf_123',
			sourceFilePath: 'src/workflows/main.workflow.ts',
		});

		const { state: next, action, attempt } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('verifying');
		expect(next.status).toBe('active');
		expect(next.workflowId).toBe('wf_123');
		expect(next.sourceFilePath).toBe('src/workflows/main.workflow.ts');
		expect(action.type).toBe('verify');
		if (action.type === 'verify') {
			expect(action.workflowId).toBe('wf_123');
		}
		expect(attempt.action).toBe('build');
		expect(attempt.result).toBe('success');
	});

	it('transitions to done for trigger-only workflows', () => {
		const state = makeState();
		const outcome = makeOutcome({
			workflowId: 'wf_123',
			triggerType: 'trigger_only',
		});

		const { state: next, action } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('done');
		expect(next.status).toBe('completed');
		expect(action.type).toBe('done');
	});

	it('keeps pre-save code-fixable submit failures active before budget is exhausted', () => {
		const state = makeState();
		const outcome = makeOutcome({
			submitted: false,
			sourceFilePath: 'src/workflows/main.workflow.ts',
			failureSignature: 'tsc error',
		});

		const { state: next, action, attempt } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('building');
		expect(next.status).toBe('active');
		expect(next.sourceFilePath).toBe('src/workflows/main.workflow.ts');
		expect(action.type).toBe('continue_building');
		if (action.type === 'continue_building') {
			expect(action.sourceFilePath).toBe('src/workflows/main.workflow.ts');
		}
		expect(attempt.result).toBe('failure');
	});

	it('transitions to blocked when user input needed', () => {
		const state = makeState();
		const outcome = makeOutcome({
			submitted: true,
			workflowId: 'wf_123',
			needsUserInput: true,
			blockingReason: 'Missing Slack channel ID',
		});

		const { state: next, action } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('blocked');
		expect(action.type).toBe('blocked');
	});

	it('records attempt with correct attempt number', () => {
		const state = makeState();
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'building',
				attempt: 1,
				action: 'build',
				result: 'failure',
				createdAt: new Date().toISOString(),
			},
		];
		const outcome = makeOutcome({ workflowId: 'wf_123' });

		const { attempt } = handleBuildOutcome(state, priorAttempts, outcome);

		expect(attempt.attempt).toBe(2);
	});

	it('blocks legacy unresolved placeholders as saved-workflow setup', () => {
		const state = makeState();
		const outcome = makeOutcome({
			workflowId: 'wf_123',
			triggerType: 'trigger_only',
			hasUnresolvedPlaceholders: true,
			needsUserInput: true,
			blockingReason: 'Route to setup.',
			remediation: createRemediation({
				category: 'needs_setup',
				shouldEdit: false,
				reason: 'mocked_credentials_or_placeholders',
				guidance: 'Route to setup.',
			}),
		});

		const { state: next, action } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('blocked');
		expect(next.status).toBe('blocked');
		expect(next.workflowId).toBe('wf_123');
		expect(next.hasUnresolvedPlaceholders).toBe(true);
		expect(next.lastRemediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
			reason: 'mocked_credentials_or_placeholders',
		});
		expect(action.type).toBe('blocked');
	});

	it('verifies submitted workflows before setup when unresolved placeholders remain', () => {
		const state = makeState();
		const outcome = makeOutcome({
			workflowId: 'wf_123',
			sourceFilePath: 'src/workflows/main.workflow.ts',
			hasUnresolvedPlaceholders: true,
			needsUserInput: true,
			blockingReason: 'Route to setup.',
			verificationReadiness: { status: 'ready' },
			setupRequirement: {
				status: 'required',
				reason: 'unresolved-placeholders',
				guidance: 'Route to setup.',
			},
			remediation: createRemediation({
				category: 'needs_setup',
				shouldEdit: false,
				reason: 'mocked_credentials_or_placeholders',
				guidance: 'Route to setup.',
			}),
		});

		const { state: next, action, attempt } = handleBuildOutcome(state, [], outcome);

		expect(next.phase).toBe('verifying');
		expect(next.status).toBe('active');
		expect(next.workflowId).toBe('wf_123');
		expect(next.hasUnresolvedPlaceholders).toBe(true);
		expect(next.lastRemediation).toBeUndefined();
		expect(action).toEqual({ type: 'verify', workflowId: 'wf_123' });
		expect(attempt.result).toBe('success');
		expect(attempt.remediationCategory).toBeUndefined();
	});

	it('allows two pre-save submit failures before blocking the third', () => {
		let state = makeState({ runId: 'run_1' });
		const first = handleBuildOutcome(state, [], {
			...makeOutcome({
				runId: 'run_1',
				submitted: false,
				failureSignature: 'validation 1',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code and resubmit.',
				}),
			}),
		});
		expect(first.state.status).toBe('active');
		expect(first.state.preSaveSubmitFailures).toBe(1);

		state = first.state;
		const second = handleBuildOutcome(state, [first.attempt], {
			...makeOutcome({
				runId: 'run_1',
				submitted: false,
				failureSignature: 'validation 2',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code and resubmit.',
				}),
			}),
		});
		expect(second.state.status).toBe('active');
		expect(second.state.preSaveSubmitFailures).toBe(2);

		const third = handleBuildOutcome(second.state, [first.attempt, second.attempt], {
			...makeOutcome({
				runId: 'run_1',
				submitted: false,
				failureSignature: 'validation 3',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code and resubmit.',
				}),
			}),
		});
		expect(third.state.status).toBe('blocked');
		expect(third.state.lastRemediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'pre_save_submit_budget_exhausted',
		});
	});

	it('ignores stale build outcomes from a different run without resetting state', () => {
		const state = makeState({
			runId: 'run_current',
			phase: 'blocked',
			status: 'blocked',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
			lastRemediation: createRemediation({
				category: 'blocked',
				shouldEdit: false,
				reason: 'post_submit_budget_exhausted',
				guidance: 'Stop editing.',
			}),
		});

		const result = handleBuildOutcome(state, [], {
			...makeOutcome({
				runId: 'run_previous',
				submitted: false,
				failureSignature: 'validation failed',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code and resubmit.',
				}),
			}),
		});

		expect(result.action.type).toBe('ignored');
		expect(result.state).toBe(state);
		expect(result.state.phase).toBe('blocked');
		expect(result.state.status).toBe('blocked');
		expect(result.state.postSubmitRemediationSubmitsUsed).toBe(2);
	});

	it('starts post-submit remediation budget at zero after successful submit with mocked credentials', () => {
		const state = makeState({ runId: 'run_1', preSaveSubmitFailures: 2 });
		const result = handleBuildOutcome(state, [], {
			...makeOutcome({
				runId: 'run_1',
				workflowId: 'wf_123',
				mockedCredentialTypes: ['gmailOAuth2'],
				mockedNodeNames: ['Gmail'],
			}),
		});

		expect(result.state.successfulSubmitSeen).toBe(true);
		expect(result.state.preSaveSubmitFailures).toBe(0);
		expect(result.state.postSubmitRemediationSubmitsUsed).toBe(0);
		expect(result.state.mockedCredentialTypes).toEqual(['gmailOAuth2']);
	});

	it('counts successful repair submits after the first successful submit', () => {
		const state = makeState({
			runId: 'run_1',
			phase: 'repairing',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 1,
		});
		const result = handleBuildOutcome(state, [], {
			...makeOutcome({
				runId: 'run_1',
				workflowId: 'wf_123',
			}),
		});

		expect(result.state.postSubmitRemediationSubmitsUsed).toBe(2);
		expect(result.state.phase).toBe('verifying');
	});

	it('counts direct post-submit resubmits even when the state is still verifying', () => {
		const state = makeState({
			runId: 'run_1',
			phase: 'verifying',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 1,
		});
		const result = handleBuildOutcome(state, [], {
			...makeOutcome({
				runId: 'run_1',
				workflowId: 'wf_123',
			}),
		});

		expect(result.state.postSubmitRemediationSubmitsUsed).toBe(2);
		expect(result.state.phase).toBe('verifying');
	});

	it('counts failed post-submit repair submits and blocks when the budget is exhausted', () => {
		const state = makeState({
			runId: 'run_1',
			phase: 'repairing',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 0,
		});
		const failedRepair = makeOutcome({
			runId: 'run_1',
			submitted: false,
			failureSignature: 'validation failed',
			remediation: createRemediation({
				category: 'code_fixable',
				shouldEdit: true,
				guidance: 'Fix code and resubmit.',
			}),
		});

		const first = handleBuildOutcome(state, [], failedRepair);
		const second = handleBuildOutcome(first.state, [first.attempt], failedRepair);

		expect(first.state.postSubmitRemediationSubmitsUsed).toBe(1);
		expect(first.action.type).toBe('continue_building');
		expect(second.state.postSubmitRemediationSubmitsUsed).toBe(2);
		expect(second.state.status).toBe('blocked');
		expect(second.state.lastRemediation).toMatchObject({
			category: 'blocked',
			shouldEdit: false,
			reason: 'post_submit_budget_exhausted',
		});
		expect(second.action.type).toBe('blocked');
	});

	const policyRefusalOutcome = makeOutcome({
		runId: 'run_1',
		submitted: false,
		failureSignature: 'Blocked by policy',
		remediation: createRemediation({
			category: 'code_fixable',
			shouldEdit: false,
			reason: POLICY_REFUSAL_REASON,
			guidance: 'Ask the user.',
		}),
	});

	it.each<[string, Partial<WorkflowLoopState>, number, number]>([
		['before the first save', { preSaveSubmitFailures: 2 }, 2, 0],
		[
			'after a save',
			{ workflowId: 'wf_123', successfulSubmitSeen: true, postSubmitRemediationSubmitsUsed: 1 },
			0,
			1,
		],
	])(
		'does not use the submit budget for a policy refusal %s',
		(_, counters, preSaveSubmitFailures, postSubmitRemediationSubmitsUsed) => {
			const state = makeState({
				runId: 'run_1',
				preSaveSubmitFailures: 0,
				postSubmitRemediationSubmitsUsed: 0,
				...counters,
			});

			const result = handleBuildOutcome(state, [], policyRefusalOutcome);

			expect(result.state).toMatchObject({
				status: 'blocked',
				preSaveSubmitFailures,
				postSubmitRemediationSubmitsUsed,
				lastRemediation: { reason: 'policy_refusal' },
			});
			expect(result.action).toEqual({ type: 'blocked', reason: 'Ask the user.' });
		},
	);

	it('verifies the rebuild that saves after a policy refusal, and keeps no block from the refusal', () => {
		const refused = handleBuildOutcome(makeState({ runId: 'run_1' }), [], policyRefusalOutcome);

		const rebuilt = handleBuildOutcome(
			refused.state,
			[],
			makeOutcome({ runId: 'run_1', submitted: true, workflowId: 'wf_123' }),
		);

		expect(rebuilt.action).toEqual({ type: 'verify', workflowId: 'wf_123' });
		expect(rebuilt.state).toMatchObject({
			status: 'active',
			phase: 'verifying',
			preSaveSubmitFailures: 0,
		});
		expect(rebuilt.state.lastRemediation).toBeUndefined();
		expect(terminalRemediationFromState(rebuilt.state)).toBeUndefined();
	});

	it('does not set hasUnresolvedPlaceholders when not present in outcome', () => {
		const state = makeState();
		const outcome = makeOutcome({
			workflowId: 'wf_123',
			triggerType: 'trigger_only',
		});

		const { state: next, action } = handleBuildOutcome(state, [], outcome);

		expect(next.hasUnresolvedPlaceholders).toBeUndefined();
		if (action.type === 'done') {
			expect(action.hasUnresolvedPlaceholders).toBeUndefined();
		}
	});
});

// ── handleVerificationVerdict ───────────────────────────────────────────────

describe('handleVerificationVerdict', () => {
	describe('deterministic claim', () => {
		it('carries a downgraded claim onto the done action instead of blocking the loop', () => {
			const state = makeState({ phase: 'verifying' });
			const { state: next, action } = handleVerificationVerdict(
				state,
				[],
				makeVerdict({
					verdict: 'verified',
					claim: {
						level: 'partial',
						plannedNodeCount: 12,
						reachedNodeCount: 5,
						nodesNotReached: ['Send Email'],
						simulatedNodes: [],
						pinnedNodes: [],
						unprovenTargets: [],
						publishReady: false,
						liveTestRecommended: true,
					},
				}),
			);

			// The loop must still settle — re-verifying replays the same coverage.
			expect(next.phase).toBe('done');
			expect(next.status).toBe('completed');
			expect(action.type).toBe('done');
			if (action.type !== 'done') throw new Error('expected done');
			expect(action.claim?.level).toBe('partial');
			expect(action.claim?.publishReady).toBe(false);
		});

		it('records the repair target so a later run can tell whether it was proven', () => {
			const state = makeState({ phase: 'verifying' });
			const { state: next } = handleVerificationVerdict(
				state,
				[],
				makeVerdict({
					verdict: 'needs_patch',
					failedNodeName: 'Send Email',
					diagnosis: 'Wrong channel',
				}),
			);

			expect(next.lastFailedNodeName).toBe('Send Email');
		});

		it('keeps a known repair target when a later rebuild names no node', () => {
			const state = makeState({ phase: 'verifying', lastFailedNodeName: 'Send Email' });
			const { state: next } = handleVerificationVerdict(
				state,
				[],
				makeVerdict({ verdict: 'needs_rebuild', diagnosis: 'Structural repair' }),
			);

			expect(next.lastFailedNodeName).toBe('Send Email');
		});
	});

	it('ignores stale verification verdicts from a different run without resetting state', () => {
		const state = makeState({
			runId: 'run_current',
			phase: 'blocked',
			status: 'blocked',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
			lastRemediation: createRemediation({
				category: 'blocked',
				shouldEdit: false,
				reason: 'post_submit_budget_exhausted',
				guidance: 'Stop editing.',
			}),
		});

		const result = handleVerificationVerdict(state, [], {
			...makeVerdict({
				runId: 'run_previous',
				verdict: 'verified',
			}),
		});

		expect(result.action.type).toBe('ignored');
		expect(result.state).toBe(state);
		expect(result.state.phase).toBe('blocked');
		expect(result.state.status).toBe('blocked');
	});

	it('transitions to done on verified', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123' });
		const verdict = makeVerdict({ verdict: 'verified', executionId: 'exec_1' });

		const { state: next, action } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('done');
		expect(next.status).toBe('completed');
		expect(next.lastExecutionId).toBe('exec_1');
		expect(action.type).toBe('done');
	});

	it('transitions to done on trigger_only', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123' });
		const verdict = makeVerdict({ verdict: 'trigger_only' });

		const { state: next, action } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('done');
		expect(action.type).toBe('done');
	});

	it('passes through hasUnresolvedPlaceholders from state on verified', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			hasUnresolvedPlaceholders: true,
		});
		const verdict = makeVerdict({ verdict: 'verified' });

		const { action } = handleVerificationVerdict(state, [], verdict);

		expect(action.type).toBe('done');
		if (action.type === 'done') {
			expect(action.hasUnresolvedPlaceholders).toBe(true);
		}
	});

	it('transitions to blocked on needs_user_input', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123' });
		const verdict = makeVerdict({
			verdict: 'needs_user_input',
			diagnosis: 'Missing API key',
		});

		const { state: next, action } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('blocked');
		expect(action.type).toBe('blocked');
	});

	it('transitions to blocked on failed_terminal', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123' });
		const verdict = makeVerdict({
			verdict: 'failed_terminal',
			failureSignature: 'node:timeout',
		});

		const { state: next } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('blocked');
		expect(next.lastFailureSignature).toBe('node:timeout');
	});

	it('produces a patch action for needs_patch verdict', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123' });
		const verdict = makeVerdict({
			verdict: 'needs_patch',
			failedNodeName: 'Gmail Send',
			diagnosis: 'Invalid recipient address',
			workflowInspection: 'Saved graph is missing the recipient mapping.',
			patch: { parameters: { to: 'fix@example.com' } },
			failureSignature: 'gmail:invalid_recipient',
		});

		const { state: next, action, attempt } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('repairing');
		expect(next.rebuildAttempts).toBe(1);
		expect(next.lastWorkflowInspection).toBe('Saved graph is missing the recipient mapping.');
		expect(action.type).toBe('patch');
		if (action.type === 'patch') {
			expect(action.workflowId).toBe('wf_123');
			expect(action.failedNodeName).toBe('Gmail Send');
			expect(action.diagnosis).toBe('Invalid recipient address');
			expect(action.patch).toEqual({ parameters: { to: 'fix@example.com' } });
		}
		expect(attempt.action).toBe('patch');
		expect(attempt.workflowInspection).toBe('Saved graph is missing the recipient mapping.');
	});

	it('produces patch action with fallback node name when failedNodeName is missing', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			sourceFilePath: 'src/workflows/main.workflow.ts',
		});
		const verdict = makeVerdict({
			verdict: 'needs_patch',
			failureSignature: 'gmail:error',
		});

		const { action } = handleVerificationVerdict(state, [], verdict);

		expect(action.type).toBe('patch');
		if (action.type === 'patch') {
			expect(action.failedNodeName).toBe('unknown');
			expect(action.sourceFilePath).toBe('src/workflows/main.workflow.ts');
		}
	});

	it('transitions to repairing with rebuild on needs_rebuild', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			sourceFilePath: 'src/workflows/main.workflow.ts',
		});
		const verdict = makeVerdict({
			verdict: 'needs_rebuild',
			diagnosis: 'Multiple nodes misconfigured',
			workflowInspection: 'Saved graph has no connection into the final response node.',
			failureSignature: 'multi:config_error',
		});

		const { state: next, action } = handleVerificationVerdict(state, [], verdict);

		expect(next.phase).toBe('repairing');
		expect(next.rebuildAttempts).toBe(1);
		expect(action.type).toBe('rebuild');
		if (action.type === 'rebuild') {
			expect(action.sourceFilePath).toBe('src/workflows/main.workflow.ts');
			expect(action.failureDetails).toContain(
				'Workflow inspection: Saved graph has no connection into the final response node.',
			);
		}
	});
});

// ── Retry policy ────────────────────────────────────────────────────────────

describe('retry policy', () => {
	it('blocks on repeated needs_patch with same failureSignature', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123', rebuildAttempts: 1 });
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'repairing',
				attempt: 1,
				action: 'patch',
				result: 'failure',
				failureSignature: 'gmail:auth_error',
				createdAt: new Date().toISOString(),
			},
		];
		const verdict = makeVerdict({
			verdict: 'needs_patch',
			failureSignature: 'gmail:auth_error',
			failedNodeName: 'Gmail Send',
			patch: { credentials: { gmailOAuth2: { id: '123', name: 'Gmail' } } },
		});

		const { state: next, action } = handleVerificationVerdict(state, priorAttempts, verdict);

		expect(next.phase).toBe('blocked');
		expect(action.type).toBe('blocked');
	});

	it('blocks on repeated rebuild with same failureSignature', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123', rebuildAttempts: 1 });
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'repairing',
				attempt: 1,
				action: 'rebuild',
				result: 'failure',
				failureSignature: 'multi:timeout',
				createdAt: new Date().toISOString(),
			},
		];
		const verdict = makeVerdict({
			verdict: 'needs_rebuild',
			failureSignature: 'multi:timeout',
		});

		const { state: next, action } = handleVerificationVerdict(state, priorAttempts, verdict);

		expect(next.phase).toBe('blocked');
		expect(action.type).toBe('blocked');
	});

	it('allows patch for a different failureSignature', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123', rebuildAttempts: 1 });
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'repairing',
				attempt: 1,
				action: 'patch',
				result: 'failure',
				failureSignature: 'gmail:auth_error',
				createdAt: new Date().toISOString(),
			},
		];
		const verdict = makeVerdict({
			verdict: 'needs_patch',
			failureSignature: 'gmail:rate_limit', // Different signature
			failedNodeName: 'Gmail Send',
			patch: { parameters: { retryOnFail: true } },
		});

		const { action } = handleVerificationVerdict(state, priorAttempts, verdict);

		expect(action.type).toBe('patch');
	});

	it('blocks when patch follows a rebuild with the same failureSignature', () => {
		const state = makeState({ phase: 'verifying', workflowId: 'wf_123', rebuildAttempts: 1 });
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'repairing',
				attempt: 1,
				action: 'rebuild',
				result: 'failure',
				failureSignature: 'node:error',
				createdAt: new Date().toISOString(),
			},
		];
		const verdict = makeVerdict({
			verdict: 'needs_patch',
			failureSignature: 'node:error',
			failedNodeName: 'Code',
		});

		const { state: next, action } = handleVerificationVerdict(state, priorAttempts, verdict);

		expect(next.phase).toBe('blocked');
		expect(action.type).toBe('blocked');
	});

	it('blocks duplicate failure signatures without consuming the remaining submit budget', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 1,
		});
		const priorAttempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'repairing',
				attempt: 1,
				action: 'patch',
				result: 'failure',
				failureSignature: 'node:error',
				createdAt: new Date().toISOString(),
			},
		];

		const { state: next } = handleVerificationVerdict(
			state,
			priorAttempts,
			makeVerdict({
				verdict: 'needs_patch',
				failureSignature: 'node:error',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code.',
				}),
			}),
		);

		expect(next.status).toBe('blocked');
		expect(next.postSubmitRemediationSubmitsUsed).toBe(1);
		expect(next.lastRemediation).toMatchObject({
			reason: 'duplicate_failure_signature',
			remainingSubmitFixes: 1,
		});
	});

	it('blocks new repair verdicts after two post-submit remediation submits', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
		});

		const { state: next, action } = handleVerificationVerdict(
			state,
			[],
			makeVerdict({
				verdict: 'needs_rebuild',
				failureSignature: 'new:error',
				remediation: createRemediation({
					category: 'code_fixable',
					shouldEdit: true,
					guidance: 'Fix code.',
				}),
			}),
		);

		expect(next.status).toBe('blocked');
		expect(action.type).toBe('blocked');
		expect(next.lastRemediation).toMatchObject({
			reason: 'post_submit_budget_exhausted',
			remainingSubmitFixes: 0,
		});
	});

	it('preserves the concrete verdict failure in the budget-exhausted blocked reason', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
			postSubmitRemediationSubmitsUsed: 2,
		});

		const { action } = handleVerificationVerdict(
			state,
			[],
			makeVerdict({
				verdict: 'needs_rebuild',
				summary: 'HTTP Request node returned 401 Unauthorized',
				diagnosis: 'The Authorization header is missing the bearer token',
				failureSignature: 'http:401',
			}),
		);

		expect(action.type).toBe('blocked');
		if (action.type !== 'blocked') throw new Error('expected blocked action');
		// The concrete failure must survive alongside the budget-exhaustion guidance.
		expect(action.reason).toContain('HTTP Request node returned 401 Unauthorized');
		expect(action.reason).toContain('The Authorization header is missing the bearer token');
		expect(action.reason).toContain('Signature: http:401');
		expect(action.reason).toContain('repair budget is exhausted');
	});

	it('blocks non-editable remediation immediately and preserves workflow id', () => {
		const state = makeState({
			phase: 'verifying',
			workflowId: 'wf_123',
			successfulSubmitSeen: true,
		});

		const { state: next } = handleVerificationVerdict(
			state,
			[],
			makeVerdict({
				verdict: 'needs_patch',
				remediation: createRemediation({
					category: 'needs_setup',
					shouldEdit: false,
					reason: 'mocked_credentials_or_placeholders',
					guidance: 'Route to setup.',
				}),
			}),
		);

		expect(next.status).toBe('blocked');
		expect(next.workflowId).toBe('wf_123');
		expect(next.lastRemediation).toMatchObject({
			category: 'needs_setup',
			shouldEdit: false,
		});
	});

	it('parallel work items do not collide in attempt history', () => {
		const state1 = makeState({ workItemId: 'wi_1' });
		const state2 = makeState({ workItemId: 'wi_2' });

		const outcome1 = makeOutcome({ workItemId: 'wi_1', workflowId: 'wf_1' });
		const outcome2 = makeOutcome({ workItemId: 'wi_2', workflowId: 'wf_2' });

		const { attempt: a1 } = handleBuildOutcome(state1, [], outcome1);
		const { attempt: a2 } = handleBuildOutcome(state2, [a1], outcome2);

		// Each work item counts its own attempts independently
		expect(a1.attempt).toBe(1);
		expect(a2.attempt).toBe(1); // Not 2, because wi_2 has no prior attempts
	});
});

// ── formatAttemptHistory ────────────────────────────────────────────────────

describe('formatAttemptHistory', () => {
	it('returns empty string for no attempts', () => {
		expect(formatAttemptHistory([])).toBe('');
	});

	it('formats attempts as XML block', () => {
		const attempts: AttemptRecord[] = [
			{
				workItemId: 'wi_test',
				phase: 'building',
				attempt: 1,
				action: 'build',
				result: 'success',
				createdAt: '2024-01-01T00:00:00Z',
			},
			{
				workItemId: 'wi_test',
				phase: 'verifying',
				attempt: 2,
				action: 'verify',
				result: 'failure',
				failureSignature: 'node:error',
				diagnosis: 'Missing credential',
				createdAt: '2024-01-01T00:01:00Z',
			},
		];

		const output = formatAttemptHistory(attempts);
		expect(output).toContain('<previous-attempts>');
		expect(output).toContain('Attempt 1 [build]: success');
		expect(output).toContain('Attempt 2 [verify]: failure');
		expect(output).toContain('node:error');
		expect(output).toContain('Missing credential');
	});
});
