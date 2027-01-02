import { describe, expect, it, vi } from 'vitest';

import type { StepStore } from '../../execution';
import type { OrchestrationMessage, WorkQueuePublisher } from '../../queue';
import { RoundStepDetector } from '../round-step-detector';
import { RoundStepRepair } from '../round-step-repair';
import { fakeWorkQueuePublisher } from '../../queue/__tests__/fake-work-queue';

const at = new Date('2026-01-01T00:10:00.000Z');
const staleAfter = new Date('2026-01-01T00:00:00.000Z');

function makeStepStore() {
	return {
		findStaleRoundSteps: vi.fn<StepStore['findStaleRoundSteps']>().mockResolvedValue([]),
		renewRoundStep: vi.fn<StepStore['renewRoundStep']>().mockResolvedValue(true),
	};
}

function makeOrchestrationQueue(): WorkQueuePublisher<OrchestrationMessage> {
	return fakeWorkQueuePublisher();
}

describe('RoundStepDetector', () => {
	it('returns one finding for each step whose round has not started, within its batch size', async () => {
		const stepStore = makeStepStore();
		stepStore.findStaleRoundSteps.mockResolvedValue([
			{ id: 'step-1', executionId: 'exec-1', staleAfter },
			{ id: 'step-2', executionId: 'exec-2', staleAfter },
		]);
		const detector = new RoundStepDetector(stepStore as unknown as StepStore, 1_000, 25);

		const findings = await detector.detect(at);

		expect(stepStore.findStaleRoundSteps).toHaveBeenCalledExactlyOnceWith(at, 25);
		expect(findings).toEqual([
			{ kind: 'round-not-started', stepId: 'step-1', executionId: 'exec-1', staleAfter },
			{ kind: 'round-not-started', stepId: 'step-2', executionId: 'exec-2', staleAfter },
		]);
	});
});

describe('RoundStepRepair', () => {
	const finding = {
		kind: 'round-not-started',
		stepId: 'step-1',
		executionId: 'exec-1',
		staleAfter,
	} as const;

	it('renews the step with the observed time, then publishes round:recorded again', async () => {
		const stepStore = makeStepStore();
		const orchestrationQueue = makeOrchestrationQueue();
		const repair = new RoundStepRepair(stepStore as unknown as StepStore, orchestrationQueue);

		expect(await repair.apply(finding)).toBe(true);

		expect(stepStore.renewRoundStep).toHaveBeenCalledExactlyOnceWith('step-1', staleAfter);
		expect(orchestrationQueue.publish).toHaveBeenCalledExactlyOnceWith({
			type: 'round:recorded',
			executionId: 'exec-1',
			stepId: 'step-1',
		});
		expect(stepStore.renewRoundStep.mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(orchestrationQueue.publish).mock.invocationCallOrder[0],
		);
	});

	it('publishes nothing when the renewal changed no row', async () => {
		const stepStore = makeStepStore();
		stepStore.renewRoundStep.mockResolvedValue(false);
		const orchestrationQueue = makeOrchestrationQueue();
		const repair = new RoundStepRepair(stepStore as unknown as StepStore, orchestrationQueue);

		expect(await repair.apply(finding)).toBe(false);

		expect(orchestrationQueue.publish).not.toHaveBeenCalled();
	});
});
