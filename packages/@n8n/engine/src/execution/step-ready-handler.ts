import { UnexpectedError, UnimplementedError, type JsonValue } from '../common';
import type {
	ExternalDependencies,
	IStepExecutor,
	SubExecutionDeclaration,
	StepExecutionContext,
	StepExecutionRequest,
	StepInputSources,
} from '../dependencies';
import {
	compareByConcatenationOrder,
	deriveLoops,
	isBatchStepConfig,
	type GraphEdge,
	type GraphNode,
	type WorkflowLoop,
} from '../graph';
import type { LifecycleEventPublisherFactory } from '../lifecycle-events';
import { createResponseEmitter, type ExecutionResponseSender } from '../response-channel';
import { actionDeclaration, pickActionInput } from './action-inputs';
import { runBatchStep, type BatchStepResult } from './batch-step';
import type { OrchestrationMessage, StepReadyEvent, WorkQueuePublisher } from '../queue';
import { isMissingExecution, type ExecutionRecord, type ExecutionStore } from './execution-store';
import {
	stepKeyId,
	isLiveExecutionStatus,
	isSettledStatus,
	hasResumeCondition,
	isRetryWaitDeclaration,
	type ActionOutcome,
	type ActionsDeclaration,
	type Continuation,
	type ResumeCause,
	type SubExecutionResumeCause,
	type StepError,
	type StepKey,
	type StepKeyId,
	type StepSlots,
	type ExecutorWaitDeclaration,
	type StepOutputSources,
} from './execution.types';
import { classifyEdge, sourceRow } from './iteration-mapping';
import { exitSourcesInto, loadTerminalIterations } from './loop-ledger';
import { InvalidParentLinkError, type StartExecutionService } from './start-execution.service';
import { continueOutputsOf, stepErrorDetails } from './step-error-details';
import { StepInvariantError } from './step-invariant.error';
import {
	announceStepFailed,
	refreshLiveStatusAndAnnounceWait,
	stepEventFields,
} from './step-events';
import type { JournalRef, StepJournalStore } from './step-journal-store';
import type {
	GraphStepRecord,
	SpawnedStepOutcome,
	SpawnedStepRecord,
	StepRecord,
	StepStore,
} from './step-store';
import { createStoreLoopReader } from './store-loop-reader';
import { validateStepContext } from './validate-step-context';

/** A resume that emits outputs the engine already holds, so no node code runs. */
type ReplayCause = Extract<ResumeCause, { kind: 'deadline' | 'request' }>;

/**
 * How a step produces its result. A replay emits recorded outputs. A batch pass
 * the engine runs itself. A run goes through an executor: a first run, a
 * sub-execution resume, which runs the node again with the outcome, or a round
 * resume, which runs the node again with the continuation.
 */
type Dispatch =
	| { kind: 'replay'; cause: ReplayCause }
	| { kind: 'batch' }
	| ({
			kind: 'run';
			executor: IStepExecutor;
			subExecutionResult?: SubExecutionResumeCause;
			continuation?: Continuation;
	  } & StepInputs);

/**
 * What a step runs on. Only a spawned step sets `declaringNodeId` and
 * `actionContext`: the node of the step that declared its action, and the
 * context of that action.
 */
type StepInputs = Pick<StepExecutionRequest, 'inputs' | 'inputSources'> &
	Pick<StepExecutionContext, 'declaringNodeId' | 'actionContext'>;

/** What a run produced. `journalRef` is absent when the run wrote no journal entries. */
type StepRun =
	| {
			kind: 'outputs';
			outputs: StepSlots;
			outputSources: StepOutputSources | null;
			journalRef?: JournalRef;
	  }
	| { kind: 'wait'; wait: ExecutorWaitDeclaration; journalRef?: JournalRef }
	| { kind: 'subExecution'; subExecution: SubExecutionDeclaration; journalRef?: JournalRef }
	| { kind: 'actions'; actions: ActionsDeclaration; journalRef?: JournalRef }
	| { kind: 'error'; error: StepError; continueOutputs?: StepSlots };

/**
 * Handles the `step:ready` step event: claims the step (`queued -> running`),
 * runs it through the executor for its step type, records what came back, and
 * reports back to the orchestration worker with `step:settled`.
 *
 * What comes back is an outcome, a wait or actions. An outcome — outputs or an error —
 * settles the step, and is announced. A wait suspends it instead
 * (`running -> waiting`): the step still owes the execution a settlement, so
 * nothing is announced and no successor is planned until it resumes. Actions
 * suspend it too: the handler records the round and announces it with
 * `round:recorded`, and the orchestrator creates the spawned steps. When every
 * action has settled, the orchestrator wakes the step, and the step runs again
 * with the continuation.
 *
 * A spawned step runs as a graph step does, with two differences: its input is
 * the item of the declaring step's inputs that its action names, and the
 * executor also gets the declaring node and the context of that action.
 *
 * A step that cannot run — no executor, an input shape we don't support yet —
 * makes the handler throw, leaving the step `running` for reconciliation
 * (CAT-2938) or internal consistency checks (CET-316) to resolve.
 */
export class StepReadyHandler {
	constructor(
		private readonly executionStore: ExecutionStore,
		private readonly stepStore: StepStore,
		private readonly stepJournalStore: StepJournalStore,
		private readonly orchestrationQueue: WorkQueuePublisher<OrchestrationMessage>,
		private readonly dependencies: ExternalDependencies,
		private readonly lifecycleEventPublisherFactory: LifecycleEventPublisherFactory,
		private readonly responseSender: ExecutionResponseSender,
		private readonly startExecution: StartExecutionService,
		/** Called once a wait is on the row, so the sweeper can re-arm on its deadline. */
		private readonly onStepSuspended: () => void = () => {},
	) {}

	async handle(event: StepReadyEvent): Promise<void> {
		// Claim via CAS so a duplicate/redelivered event is a no-op.
		const step = await this.stepStore.claimStep(event.stepId);
		if (!step) return;

		// Read after the claim, so an execution that ended in between is seen
		// here and the step is not run.
		let execution: ExecutionRecord;
		try {
			execution = await this.executionStore.loadExecution(event.executionId);
		} catch (error) {
			// A deletion after the claim removed the execution and its step row.
			// A step of another execution means a wrong message, which must still fail.
			if (isMissingExecution(error, event.executionId) && step.executionId === event.executionId) {
				return;
			}
			throw error;
		}
		const node = validateStepContext(step, execution);

		if (!isLiveExecutionStatus(execution.status)) {
			// The execution ended after this step was announced, or after it was
			// claimed. Settle the row here, where both facts are known, so no
			// cancelled execution keeps a `running` step. Nothing is announced: the
			// step never ran, like the ones the cancellation sweep settles.
			await this.stepStore.cancelStep(step.id, step.attempt);
			return;
		}

		// Taken before the inputs load, so the start time includes the load.
		const startedFields = stepEventFields(step, node);

		// Decided outside the `try` in runStep on purpose. Its errors are
		// the engine's own bookkeeping, not the node's, so they leave the step
		// `running` instead of recording it failed. The reconciliation sweeper
		// then fails the step after the running threshold. For an idempotent
		// node it first queues the step again, also when the error is permanent,
		// so the same error repeats until the attempt limit.
		// In the future, internal consistency checks (CET-316) detect a
		// misconfigured graph and fail the execution.
		const dispatch = await this.dispatchFor(step, node, execution);

		// This worker won the claim, so it is the one that announces the start.
		// A wait on a round is announced as `step:round-recorded`, and a wait on a
		// sub-execution is not announced. So the engine announces no new
		// `step:started` when such a wait ends.
		const resumedFrom = step.resumeCause?.kind;
		if (resumedFrom !== 'round' && resumedFrom !== 'subExecution') {
			const actionContext = dispatch.kind === 'run' ? dispatch.actionContext : undefined;
			this.lifecycleEventPublisherFactory.create(execution).publish({
				type: 'step:started',
				...startedFields,
				...(actionContext !== undefined ? { actionContext } : {}),
			});
		}

		const run = await this.runStep(step, execution, node, dispatch);

		await this.handleRun(event, step, execution, node, run);
	}

	private async runStep(
		step: StepRecord,
		execution: ExecutionRecord,
		node: GraphNode,
		dispatch: Dispatch,
	): Promise<StepRun> {
		// Only a failure to run the step fails it. A store error propagates instead —
		// recording `failed` on a step whose side effects happened would be a lie.
		try {
			switch (dispatch.kind) {
				case 'batch':
					return { kind: 'outputs', ...(await this.runBatchNode(step, execution, node)) };
				case 'replay': {
					const outputs = recordedOutputs(step, dispatch.cause);
					return { kind: 'outputs', outputs, outputSources: null };
				}
				case 'run':
					return await this.runExecutor(step, execution, node, dispatch);
			}
		} catch (error) {
			const stepError = toStepError(error);
			const continued = continueOutputsOf(error);
			if (continued === undefined) return { kind: 'error', error: stepError };
			if (continued.returned) stepError.returnedOutputs = true;
			return { kind: 'error', error: stepError, continueOutputs: continued.outputs };
		}
	}

	/** Records what the step returned, then announces it. */
	private async handleRun(
		event: StepReadyEvent,
		step: StepRecord,
		execution: ExecutionRecord,
		node: GraphNode,
		run: StepRun,
	): Promise<void> {
		const lifecycleEventPublisher = this.lifecycleEventPublisherFactory.create(execution);

		// A step that declared actions must not declare a wait or a sub-execution.
		// A failed read propagates, as in `dispatchFor`, and leaves the step `running`.
		if (
			(run.kind === 'wait' || run.kind === 'subExecution') &&
			(await this.stepStore.hasRounds(step.id))
		) {
			const declared = run.kind === 'wait' ? 'a wait' : 'a sub-execution';
			run = {
				kind: 'error',
				error: toStepError(
					new StepInvariantError(execution, step, `declares ${declared} after it declared actions`),
					'engine',
				),
			};
		}

		if (run.kind === 'actions') {
			const round = await this.stepStore.recordRound(event.stepId, step.attempt, run.actions);
			if (round !== null) {
				// Before `round:recorded`, so the event comes before the events of the
				// spawned steps of the round.
				lifecycleEventPublisher.publish({
					type: 'step:round-recorded',
					...stepEventFields(step, node),
					round,
					journalRef: run.journalRef,
				});
				await this.orchestrationQueue.publish({
					type: 'round:recorded',
					executionId: event.executionId,
					stepId: event.stepId,
				});
			}
			return;
		}

		if (run.kind === 'subExecution') {
			const { subExecution, journalRef } = run;
			if (subExecution.awaited) {
				await this.handleAwaitedSubExecution(event, step, execution, subExecution);
				return;
			}
			const started = await this.handleDetachedSubExecution(step, execution, subExecution);
			run =
				started.kind === 'error'
					? { kind: 'error', error: toStepError(started.error, 'engine') }
					: { kind: 'outputs', outputs: subExecution.outputs, outputSources: null, journalRef };
		}

		let recorded: boolean;
		if (run.kind === 'outputs') {
			recorded = await this.stepStore.completeStep(
				event.stepId,
				step.attempt,
				run.outputs,
				run.outputSources,
			);
		} else if (run.kind === 'wait') {
			recorded = await this.stepStore.suspendStep(event.stepId, step.attempt, run.wait);
		} else {
			recorded = await this.stepStore.failStep(
				event.stepId,
				step.attempt,
				run.error,
				...(run.continueOutputs === undefined ? [] : [run.continueOutputs]),
			);
		}

		// Recording is a CAS on `running` and on the attempt, so losing it means
		// something else took the step over while we ran. Announce only outcomes we
		// actually wrote, and let whoever holds it now announce theirs. The
		// reconciliation sweeper does this to a step that is `running` past its
		// `stale_after` time: it fails the step, or it queues the step again.
		//
		// A wait in an ended execution is not recorded either: `suspendStep` cancels
		// the step.
		if (!recorded) return;

		// A wait is no outcome: nothing settled, so no planning follows.
		if (run.kind === 'wait') {
			lifecycleEventPublisher.publish({
				type: 'step:waiting',
				...stepEventFields(step, node),
				journalRef: run.journalRef,
			});
			// Nudge first, so the sweeper's re-arm read runs beside the status
			// write rather than after it. Either order is correct.
			this.onStepSuspended();
			await refreshLiveStatusAndAnnounceWait(
				this.executionStore,
				this.lifecycleEventPublisherFactory,
				execution,
			);
			return;
		}

		// Before the settled event, so an orchestrator in this process cannot
		// announce the execution's end first.
		// Outputs ride along so a consumer needs no read to render them.
		// The orchestrator announces a failure, when it handles the settled event.
		if (run.kind === 'outputs') {
			lifecycleEventPublisher.publish({
				type: 'step:completed',
				...stepEventFields(step, node),
				outputs: run.outputs,
				journalRef: run.journalRef,
			});
		}

		await this.orchestrationQueue.publish({
			type: 'step:settled',
			executionId: event.executionId,
			stepId: event.stepId,
		});
	}

	/**
	 * Suspend the step on an awaited sub-execution, then start the sub-execution.
	 *
	 * We suspend first so the sub-execution never finishes before we suspend.
	 */
	private async handleAwaitedSubExecution(
		event: StepReadyEvent,
		step: StepRecord,
		execution: ExecutionRecord,
		subExecution: SubExecutionDeclaration,
	): Promise<void> {
		// A CAS on `running`: losing it means something else took the step over, or
		// the execution has ended.
		const recorded = await this.stepStore.suspendStep(event.stepId, step.attempt, {
			subExecutionId: subExecution.executionId,
		});
		if (!recorded) return;
		// If the suspension results in no running steps, mark the execution as waiting.
		await refreshLiveStatusAndAnnounceWait(
			this.executionStore,
			this.lifecycleEventPublisherFactory,
			execution,
		);

		const started = await this.startSubExecution(step, execution, subExecution);
		if (started.kind === 'started') return;

		const error = toStepError(started.error, 'engine');
		const failed = await this.stepStore.failWaitingStep(step.id, error);
		if (!failed) return;
		await announceStepFailed(this.orchestrationQueue, execution, step);
	}

	/** Starts a detached sub-execution. */
	private async handleDetachedSubExecution(
		step: StepRecord,
		execution: ExecutionRecord,
		subExecution: SubExecutionDeclaration,
	): Promise<{ kind: 'started' } | { kind: 'parent-ended' } | { kind: 'error'; error: unknown }> {
		const started = await this.startSubExecution(step, execution, subExecution);
		if (
			started.kind === 'error' &&
			started.error instanceof InvalidParentLinkError &&
			started.error.reason === 'execution-not-live'
		) {
			return { kind: 'parent-ended' };
		}
		return started;
	}

	/**
	 * Starts the sub-execution a step asked for, linked to the step that asked. The
	 * sub-execution inherits the mode and the caller context, and never the response
	 * expectation: a sub-execution does not answer the parent's caller.
	 */
	private async startSubExecution(
		step: StepRecord,
		execution: ExecutionRecord,
		subExecution: SubExecutionDeclaration,
	): Promise<{ kind: 'started' } | { kind: 'error'; error: unknown }> {
		try {
			await this.startExecution.start({
				executionId: subExecution.executionId,
				workflowId: subExecution.workflowId,
				graph: subExecution.graph,
				workflow: subExecution.workflow,
				triggerOutputs: subExecution.triggerOutputs,
				mode: execution.mode,
				callerContext: execution.callerContext,
				parent: { executionId: execution.id, stepId: step.id, awaited: subExecution.awaited },
				deadline: subExecution.deadline ?? undefined,
				resolveErrorWorkflowOnFailure: subExecution.resolveErrorWorkflowOnFailure,
			});
			return { kind: 'started' };
		} catch (error) {
			return { kind: 'error', error };
		}
	}

	/** How the step produces its result. */
	private async dispatchFor(
		step: StepRecord,
		node: GraphNode,
		execution: ExecutionRecord,
	): Promise<Dispatch> {
		const { resumeCause } = step;
		// The deadline of a retry wait is the next run, so the node runs again.
		const isRetry = isRetryWaitDeclaration(step.waitDeclaration);
		if (!isRetry && (resumeCause?.kind === 'deadline' || resumeCause?.kind === 'request')) {
			return { kind: 'replay', cause: resumeCause };
		}
		if (node.type === 'batch') {
			if (step.kind === 'spawned') {
				throw new StepInvariantError(execution, step, 'runs a batch node, which is not supported');
			}
			return { kind: 'batch' };
		}
		return {
			kind: 'run',
			executor: this.executorFor(step, node),
			...(await this.gatherInputs(execution, step)),
			...(resumeCause?.kind === 'subExecution' ? { subExecutionResult: resumeCause } : {}),
			...(resumeCause?.kind === 'round'
				? { continuation: await this.continuationOf(step, execution, resumeCause.round) }
				: {}),
		};
	}

	private async continuationOf(
		step: StepRecord,
		execution: ExecutionRecord,
		round: number,
	): Promise<Continuation> {
		const [rounds, spawnedSteps] = await Promise.all([
			this.stepStore.loadRounds(step.id),
			this.stepStore.loadSpawnedStepOutcomes(step.id),
		]);
		if (rounds.length !== round + 1) {
			throw new StepInvariantError(
				execution,
				step,
				`continues after round ${round}, but has ${rounds.length} rounds`,
			);
		}

		const spawnedByAction = new Map(
			spawnedSteps.map((spawned) => [`${spawned.round}:${spawned.position}`, spawned]),
		);
		return rounds.map(({ round: earlier, payload, actions }) => ({
			payload,
			actions: actions.map((stored, position) => {
				const action = actionDeclaration(stored);
				if (!action) {
					throw new StepInvariantError(
						execution,
						step,
						`continues with action ${position} of round ${earlier}, which is of an unknown shape`,
					);
				}
				const spawned = spawnedByAction.get(`${earlier}:${position}`);
				const outcome = spawned ? actionOutcome(spawned) : undefined;
				if (!outcome) {
					throw new StepInvariantError(
						execution,
						step,
						`continues with action ${position} of round ${earlier}, which ${missingOutcomeReason(spawned)}`,
					);
				}
				return { ...action, outcome };
			}),
		}));
	}

	private async runExecutor(
		step: StepRecord,
		execution: ExecutionRecord,
		node: GraphNode,
		{
			executor,
			inputs,
			inputSources,
			subExecutionResult,
			continuation,
			declaringNodeId,
			actionContext,
		}: Extract<Dispatch, { kind: 'run' }>,
	): Promise<StepRun> {
		let journalRef: JournalRef | undefined;
		// The slots are stored without inspection: which ones fired is the
		// settlement handler's concern. A declaration is not opaque in the same
		// way. The engine reads three of its fields to suspend and resume the
		// step, so it checks them here, where the step can still record as
		// failed. What the wait is for stays the node's.
		const result = await executor.execute({
			node,
			inputs,
			inputSources,
			// If we're resuming from a sub-execution, we pass in the result so the
			// executor can use it to answer the sub-workflow call.
			...(subExecutionResult ? { resume: subExecutionResult } : {}),
			...(continuation ? { continuation } : {}),
			context: {
				executionId: execution.id,
				stepId: step.id,
				workflowId: execution.workflowId,
				mode: execution.mode,
				iteration: step.iteration,
				callerContext: execution.callerContext,
				responseExpectation: execution.responseExpectation,
				...(declaringNodeId !== undefined ? { declaringNodeId } : {}),
				...(actionContext !== undefined ? { actionContext } : {}),
			},
			respond: createResponseEmitter(this.responseSender, execution),
			appendToJournal: async (payloads) => {
				const written = await this.stepJournalStore.appendEntries(
					execution.id,
					step.id,
					step.attempt,
					payloads,
				);
				if (written) journalRef = written;
			},
		});

		if (result.wait) {
			validateWaitDeclaration(step.id, result.wait);
			return { kind: 'wait', wait: result.wait, journalRef };
		}
		if (result.subExecution) {
			return { kind: 'subExecution', subExecution: result.subExecution, journalRef };
		}
		if (result.actions) return { kind: 'actions', actions: result.actions, journalRef };
		return { kind: 'outputs', outputs: result.outputs, outputSources: null, journalRef };
	}

	/** Runs one pass of a batch node, in place of an executor. */
	private async runBatchNode(
		step: StepRecord,
		execution: ExecutionRecord,
		node: GraphNode,
	): Promise<BatchStepResult> {
		if (!isBatchStepConfig(node.config)) {
			throw new UnexpectedError(
				`step ${step.id} runs batch node ${step.nodeId}, whose config has no whole batch size of at least 1`,
			);
		}

		const loops = deriveLoops(execution.graph);
		const loop = loops.find((l) => l.batchNodeId === step.nodeId);
		if (!loop) {
			throw new UnexpectedError(
				`step ${step.id} runs batch node ${step.nodeId}, which heads no loop in the execution graph`,
			);
		}

		// An earlier loop feeding this one is read at its last pass, not its first.
		const terminalIterations = await loadTerminalIterations(
			this.stepStore,
			execution.id,
			exitSourcesInto(execution.graph, loops, [step.nodeId]),
		);
		const reader = createStoreLoopReader(
			this.stepStore,
			execution.id,
			loops,
			loop,
			terminalIterations,
		);
		return await runBatchStep(node.config, step.iteration, reader);
	}

	/**
	 * The step's inputs, and where the items of each slot came from. A graph step
	 * reads them from its predecessors. A spawned step reads them through its
	 * action.
	 */
	private async gatherInputs(execution: ExecutionRecord, step: StepRecord): Promise<StepInputs> {
		if (step.kind === 'spawned') {
			return await this.spawnedInputs(step, execution);
		} else {
			return await this.graphInputs(execution, step);
		}
	}

	/**
	 * The inputs of a spawned step: the item that its action names in the inputs
	 * of the declaring step, with its source. The declaring step's inputs are
	 * gathered again, as for a step that continues after a round. A declaring
	 * step that is itself a spawned step resolves through its own action.
	 */
	private async spawnedInputs(
		step: SpawnedStepRecord,
		execution: ExecutionRecord,
	): Promise<StepInputs> {
		const [stored, declaringStep] = await Promise.all([
			this.stepStore.loadAction(step.declaringStepId, step.round, step.position),
			this.stepStore.loadStep(step.declaringStepId),
		]);
		if (stored === null) {
			throw new StepInvariantError(execution, step, 'reads an action that does not exist');
		}

		const declaration = actionDeclaration(stored);
		if (!declaration) {
			throw new StepInvariantError(execution, step, 'reads an action of an unknown shape');
		}

		const declaringInputs = await this.gatherInputs(execution, declaringStep);
		const input = pickActionInput(declaringInputs, declaration.inputs);
		if (!input) {
			throw new StepInvariantError(
				execution,
				step,
				`reads input item ${declaration.inputs.itemIndex}, which the declaring step does not have`,
			);
		}

		return {
			...input,
			declaringNodeId: declaringStep.nodeId,
			actionContext: declaration.context,
		};
	}

	/**
	 * The inputs of a graph step, read from its predecessors. Several live edges
	 * into one slot concatenate in `compareByConcatenationOrder`. Dead edges add
	 * nothing. A slot with one live edge passes its value through as is.
	 */
	private async graphInputs(
		execution: ExecutionRecord,
		step: GraphStepRecord,
	): Promise<StepInputs> {
		// These are all the edges that feed into the node this step runs.
		const incomingEdges = execution.graph.edges.filter((edge) => edge.to === step.nodeId);
		if (incomingEdges.length === 0) {
			// Steps are planned only for a settled step's successors, so a step
			// without a predecessor means the graph and the step rows disagree.
			throw new UnexpectedError(
				`step ${step.id} runs node ${step.nodeId}, which has no predecessor in the execution graph`,
			);
		}

		const loops = deriveLoops(execution.graph);
		// Only an exit edge reads the row that ended a loop, so a step with no exit
		// edge needs no such read at all.
		const terminalIterations = await loadTerminalIterations(
			this.stepStore,
			execution.id,
			exitSourcesInto(execution.graph, loops, [step.nodeId]),
		);
		const reads = resolveInputReads(incomingEdges, loops, step, terminalIterations);

		// One key per distinct row: a predecessor wired to two input slots is read
		// twice but loaded once.
		const rows = await this.stepStore.loadGraphStepsByKeys(execution.id, [
			...new Map(reads.map(({ key }) => [stepKeyId(key), key])).values(),
		]);

		const slotCount = Math.max(...reads.map(({ edge }) => edge.inputIndex)) + 1;
		const inputs: StepSlots = Array.from({ length: slotCount }, () => null);
		const inputSources: StepInputSources = Array.from({ length: slotCount }, () => []);

		const byConcatenationOrder = compareByConcatenationOrder(execution.graph);
		const inConcatenationOrder = [...reads].sort((x, y) => byConcatenationOrder(x.edge, y.edge));

		for (const { edge, key } of inConcatenationOrder) {
			const value = readEdgeValue(edge, key, step, rows);
			if (value === null) continue;

			const slot = edge.inputIndex;
			inputs[slot] = concatenateSlotValue(inputs[slot], value, step, slot);
			inputSources[slot].push({
				nodeId: key.nodeId,
				outputIndex: edge.outputIndex,
				iteration: key.iteration,
				offset: 0,
				itemCount: Array.isArray(value) ? value.length : 1,
			});
		}

		return { inputs, inputSources };
	}

	/**
	 * The executor for `node`'s step type. Step types the engine runs itself don't
	 * reach this seam: `batch` is handled before it, and `wait` and `subworkflow`
	 * aren't built yet.
	 */
	private executorFor(step: StepRecord, node: GraphNode): IStepExecutor {
		if (node.type === 'v1-node') {
			const executor = this.dependencies.v1StepExecutor;
			if (!executor) {
				throw new UnimplementedError(
					`step ${step.id}: no executor configured for v1-node steps; the host must supply one in integrated mode`,
				);
			}
			return executor;
		}

		throw new UnimplementedError(`step ${step.id}: no executor for step type ${node.type}`);
	}
}

/**
 * Which row each incoming edge reads for this step. An edge that connects
 * nothing at this iteration is dropped.
 */
export function resolveInputReads(
	incomingEdges: GraphEdge[],
	loops: WorkflowLoop[],
	step: Pick<StepRecord, 'id' | 'nodeId' | 'iteration'>,
	terminalIterations: Map<string, number>,
): Array<{ edge: GraphEdge; key: StepKey }> {
	const reads = incomingEdges.flatMap((edge) => {
		const source = sourceRow(
			edge,
			classifyEdge(edge, loops),
			step,
			terminalIterations.get(edge.from),
		);
		if (source.kind === 'row') return [{ edge, key: source.key }];
		if (source.kind === 'none') return [];
		// The planner queues a step only once every row it reads exists, so a loop
		// that has not ended means the rows and the plan disagree.
		throw new UnexpectedError(
			`step ${step.id} reads node ${edge.from} across a loop that has not ended`,
		);
	});

	if (reads.length === 0) {
		throw new UnexpectedError(
			`step ${step.id} runs node ${step.nodeId}, which no edge reaches at iteration ${step.iteration}`,
		);
	}

	return reads;
}

function concatenateSlotValue(
	current: JsonValue,
	value: Exclude<JsonValue, null>,
	step: StepRecord,
	slot: number,
): JsonValue {
	if (current === null) return value;
	if (Array.isArray(current) && Array.isArray(value)) return [...current, ...value];
	throw new UnexpectedError(
		`step ${step.id} runs node ${step.nodeId}, which has several live edges into input slot ${slot} whose values are not all lists; only lists concatenate`,
	);
}

/**
 * The value an edge delivers: the source's output slot for a completed
 * predecessor, `null` for a dead edge (predecessor settled without completing,
 * or left the slot unfilled).
 */
function readEdgeValue(
	edge: GraphEdge,
	source: StepKey,
	step: StepRecord,
	rows: Record<StepKeyId, StepRecord>,
): JsonValue {
	const row = rows[stepKeyId(source)];
	if (!row || !isSettledStatus(row.status)) {
		// A step is planned only once every predecessor settled, so running on
		// a fabricated empty input would mask a planner/store inconsistency.
		throw new UnexpectedError(
			`step ${step.id} reads node ${edge.from}, whose step has not settled`,
		);
	}
	if (row.status !== 'completed') return null;
	return row.outputs?.[edge.outputIndex] ?? null;
}

function actionOutcome({ status, outputs, error }: SpawnedStepOutcome): ActionOutcome | undefined {
	if (status === 'completed' && outputs) return { status, outputs };
	if (status === 'failed' && error) return { status, error };
	return undefined;
}

function missingOutcomeReason(spawned: SpawnedStepOutcome | undefined): string {
	if (!spawned) return 'has no spawned step';
	if (spawned.status === 'completed') return 'is completed but has no outputs';
	if (spawned.status === 'failed') return 'is failed but has no error';
	return `is ${spawned.status}, not settled`;
}

/** `origin` defaults to the origin that the error class declares. */
function toStepError(error: unknown, origin?: StepError['origin']): StepError {
	if (!(error instanceof Error)) {
		return { name: 'Error', message: String(error), ...(origin ? { origin } : {}) };
	}
	origin ??= error instanceof InvalidWaitDeclarationError ? error.origin : undefined;
	const details = stepErrorDetails(error);
	return {
		name: error.name,
		message: error.message,
		stack: error.stack,
		...(details === undefined ? {} : { details }),
		...(origin ? { origin } : {}),
	};
}

/**
 * The outputs a replay emits. A request's were produced where the request
 * arrived, and a deadline's were captured when the step suspended.
 *
 * `WaitDeclaration` pairs a deadline with its outputs, so an absent one means
 * the row disagrees with the contract — and a row is a write from outside the
 * type system.
 */
function recordedOutputs(step: StepRecord, cause: ReplayCause): StepSlots {
	if (cause.kind === 'request') return cause.outputs;

	const outputs = step.waitDeclaration?.outputsAtDeadline;
	if (!outputs) {
		throw new UnexpectedError(
			`step ${step.id} resumes at its deadline but its declaration captured no outputs`,
		);
	}
	return outputs;
}

/**
 * A wait declaration the engine cannot act on. The engine finds it, so the step
 * does not run again: another run declares the same wait.
 */
class InvalidWaitDeclarationError extends UnexpectedError {
	readonly origin = 'engine';
}

/**
 * Rejects a declaration that would strand the execution. Throwing records the
 * step as failed, which a wait nothing can end would never do on its own.
 */
function validateWaitDeclaration(stepId: string, wait: ExecutorWaitDeclaration): void {
	// The retry wait is the engine's own. An executor that declares one would
	// have its node run again at the deadline instead of emitting its outputs.
	if ('retry' in wait && wait.retry !== undefined) {
		throw new InvalidWaitDeclarationError(
			`step ${stepId} declares a retry wait, which only the engine may declare`,
		);
	}

	if (!hasResumeCondition(wait)) {
		throw new InvalidWaitDeclarationError(
			`step ${stepId} declares a wait that can never resume: it names neither a deadline nor a resume binding`,
		);
	}

	// `suspendStep` derives `wait_till` from this value, so one no date can be
	// made from fails that write and leaves the claimed step running.
	if (wait.resumeAt !== undefined && Number.isNaN(Date.parse(wait.resumeAt))) {
		throw new InvalidWaitDeclarationError(
			`step ${stepId} declares a wait with a deadline that is not a date: ${wait.resumeAt}`,
		);
	}

	// The engine emits these when the deadline fires, and it never runs the step
	// again to produce them. Without this check the wait suspends, and the sweep
	// finds the gap at the deadline instead, with the step already `queued`.
	if (wait.resumeAt !== undefined && wait.outputsAtDeadline === undefined) {
		throw new InvalidWaitDeclarationError(
			`step ${stepId} declares a wait with a deadline but no outputs to emit at it`,
		);
	}
}
