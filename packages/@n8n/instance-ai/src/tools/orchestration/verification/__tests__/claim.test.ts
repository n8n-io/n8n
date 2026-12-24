import {
	INJECTED_TRIGGER_SIMULATION_REASON,
	WEBHOOK_TRIGGER_SIMULATION_REASON,
	type VerificationAnalysis,
} from '../analyze-result';
import { deriveVerificationClaim } from '../claim';

function makeAnalysis(overrides: Partial<VerificationAnalysis> = {}): VerificationAnalysis {
	return {
		success: true,
		reachedNames: new Set(['Trigger', 'Fetch', 'Send']),
		reachedSimulatedNodes: [],
		workflowPinnedNodeNames: [],
		nodesNotReached: [],
		nodeErrors: [],
		...overrides,
	};
}

describe('deriveVerificationClaim', () => {
	it('claims verified when every planned node ran for real', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
		});

		expect(claim.level).toBe('verified');
		expect(claim.publishReady).toBe(true);
		expect(claim.liveTestRecommended).toBe(false);
		expect(claim.reachedNodeCount).toBe(3);
	});

	it('downgrades to partial when planned nodes were never reached', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['Send', 'Log'] }),
			plannedNodeCount: 5,
		});

		expect(claim.level).toBe('partial');
		expect(claim.publishReady).toBe(false);
		expect(claim.liveTestRecommended).toBe(true);
		expect(claim.nodesNotReached).toEqual(['Send', 'Log']);
	});

	it('downgrades to partial when a reached node had simulated output', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({
				reachedSimulatedNodes: [{ nodeName: 'Send', reason: 'Sends a message' }],
			}),
			plannedNodeCount: 3,
		});

		expect(claim.level).toBe('partial');
		expect(claim.publishReady).toBe(false);
	});

	it.each([
		['webhook test input is the only gap', WEBHOOK_TRIGGER_SIMULATION_REASON, [], false],
		// A live run without input data fires a poll or schedule trigger for real.
		['injected input on a trigger that can fire', INJECTED_TRIGGER_SIMULATION_REASON, [], true],
		[
			'a write was also simulated',
			WEBHOOK_TRIGGER_SIMULATION_REASON,
			[{ nodeName: 'Send', reason: 'Sends a message' }],
			true,
		],
	])(
		'recommends a live test only when it can prove more: %s',
		(_label, reason, others, expected) => {
			const claim = deriveVerificationClaim({
				analysis: makeAnalysis({
					reachedSimulatedNodes: [{ nodeName: 'Trigger', reason }, ...others],
				}),
				plannedNodeCount: 3,
			});

			expect(claim.level).toBe('partial');
			expect(claim.liveTestRecommended).toBe(expected);
		},
	);

	it('never claims verified for a pin-fed run', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({
				reachedSimulatedNodes: [{ nodeName: 'Fetch', reason: 'Output came from pinned data' }],
				workflowPinnedNodeNames: ['Fetch'],
			}),
			plannedNodeCount: 3,
		});

		expect(claim.level).toBe('partial');
		expect(claim.pinnedNodes).toEqual(['Fetch']);
	});

	it('reports unproven when the fix target was never reached', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['Send'] }),
			plannedNodeCount: 4,
			fixTargetNodeNames: ['Send'],
		});

		expect(claim.level).toBe('unproven');
		expect(claim.unprovenTargets).toEqual(['Send']);
		expect(claim.publishReady).toBe(false);
		expect(claim.liveTestRecommended).toBe(true);
	});

	it('reports unproven when the fix target had simulated output', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({
				reachedSimulatedNodes: [{ nodeName: 'Send', reason: 'Sends a message' }],
			}),
			plannedNodeCount: 3,
			fixTargetNodeNames: ['Send'],
		});

		expect(claim.level).toBe('unproven');
		expect(claim.unprovenTargets).toEqual(['Send']);
	});

	it('stays partial when the fix target was proven but coverage was incomplete', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['Log'] }),
			plannedNodeCount: 4,
			fixTargetNodeNames: ['Fetch'],
		});

		expect(claim.level).toBe('partial');
		expect(claim.unprovenTargets).toEqual([]);
	});

	it('never reports unproven when no fix target is known', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['Send'] }),
			plannedNodeCount: 4,
		});

		expect(claim.level).toBe('partial');
	});

	it('deduplicates repeated fix targets', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['Send'] }),
			plannedNodeCount: 4,
			fixTargetNodeNames: ['Send', 'Send'],
		});

		expect(claim.unprovenTargets).toEqual(['Send']);
	});

	it('counts reached nodes over the plan, not the whole run', () => {
		// A mockable trigger is not classified, so it never appears in the plan.
		// Counting every executed node against the plan length reported "2 of 1".
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({
				reachedNames: new Set(['Every Morning at 9', 'Send Slack Message']),
				reachedSimulatedNodes: [{ nodeName: 'Send Slack Message', reason: 'Sends a message' }],
			}),
			plannedNodeCount: 1,
		});

		expect(claim.plannedNodeCount).toBe(1);
		expect(claim.reachedNodeCount).toBe(1);
		expect(claim.reachedNodeCount).toBeLessThanOrEqual(claim.plannedNodeCount);
	});

	it('never reports a negative reached count', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({ nodesNotReached: ['A', 'B', 'C'] }),
			plannedNodeCount: 1,
		});

		expect(claim.reachedNodeCount).toBe(0);
	});

	it('reports failed on a failed run regardless of coverage', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis({
				success: false,
				nodeErrors: [{ nodeName: 'Fetch', message: 'boom' }],
			}),
			plannedNodeCount: 3,
			fixTargetNodeNames: ['Fetch'],
		});

		expect(claim.level).toBe('failed');
		expect(claim.publishReady).toBe(false);
		expect(claim.liveTestRecommended).toBe(false);
	});
});

describe('deriveVerificationClaim — publish state', () => {
	it('reports the workflow as unpublished when there is no active version', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
			publishState: { activeVersionId: null, draftVersionId: 'draft-1' },
		});

		expect(claim.liveState).toBe('unpublished');
		expect(claim.verifiedVersionId).toBe('draft-1');
	});

	it('reports live-current when the published version is the verified draft', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
			publishState: { activeVersionId: 'draft-1', draftVersionId: 'draft-1' },
		});

		expect(claim.liveState).toBe('live-current');
	});

	it('reports live-stale when the published version is an older one', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
			publishState: { activeVersionId: 'published-1', draftVersionId: 'draft-2' },
		});

		expect(claim.liveState).toBe('live-stale');
		expect(claim.verifiedVersionId).toBe('draft-2');
	});

	it('keeps a stale live version publishable — publishing is the fix', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
			publishState: { activeVersionId: 'published-1', draftVersionId: 'draft-2' },
		});

		expect(claim.level).toBe('verified');
		expect(claim.publishReady).toBe(true);
	});

	it('leaves publish state out when the lookup produced nothing', () => {
		const claim = deriveVerificationClaim({
			analysis: makeAnalysis(),
			plannedNodeCount: 3,
		});

		expect(claim.liveState).toBeUndefined();
		expect(claim.verifiedVersionId).toBeUndefined();
	});
});
