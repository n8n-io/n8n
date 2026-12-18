import type { HookSpec } from './spec';
import { FILES } from './spec';

type HookedMethod = Pick<HookSpec, 'file' | 'target' | 'method'> & {
	/** First release that has the method; scenarios on older images do not hook it. */
	since?: string;
	/** Loads only on a stack that runs engine v2. */
	engine?: boolean;
	/** Loads only on an image with the test lease kind, when `N8N_LEASES_TEST_KIND_KEYS` is set. */
	testLease?: boolean;
};

/** Methods the scenarios hook, so a contract test can check they exist in each image. */
export const HOOKED_METHODS: HookedMethod[] = [
	{ file: FILES.bullJob, target: 'prototype', method: 'moveToCompleted' },
	{ file: FILES.bullQueue, target: 'prototype', method: 'moveToActive' },
	{ file: FILES.bullQueue, target: 'prototype', method: 'processJob' },
	{ file: FILES.bullScripts, target: '', method: 'extendLock' },
	{
		file: FILES.executionPersistence,
		target: 'ExecutionPersistence.prototype',
		method: 'findSingleExecution',
	},
	{ file: FILES.jobProcessor, target: 'JobProcessor.prototype', method: 'processJob' },
	{ file: FILES.multiMainSetup, target: 'MultiMainSetup.prototype', method: 'stepDownToFollower' },
	{ file: FILES.multiMainSetup, target: 'MultiMainSetup.prototype', method: 'takeOverAsLeader' },
	{ file: FILES.scalingService, target: 'ScalingService.prototype', method: 'addJob' },
	{
		file: FILES.scalingService,
		target: 'ScalingService.prototype',
		method: 'pauseAllQueues',
		since: '2.39.0',
	},
	{ file: FILES.taskBroker, target: 'TaskBroker.prototype', method: 'sendTaskSettings' },
	{ file: FILES.taskBroker, target: 'TaskBroker.prototype', method: 'taskRequested' },
	{ file: FILES.taskRequester, target: 'TaskRequester.prototype', method: 'startTask' },
	{
		file: FILES.workflowExecute,
		target: 'WorkflowExecute.prototype',
		method: 'processRunExecutionData',
	},
	{ file: FILES.workflowExecute, target: 'WorkflowExecute.prototype', method: 'runNode' },
	{
		file: FILES.engineExecutionStart,
		target: 'ExecutionStartHandler.prototype',
		method: 'handle',
		engine: true,
	},
	{
		file: FILES.engineStepReady,
		target: 'StepReadyHandler.prototype',
		method: 'handle',
		engine: true,
	},
	{
		file: FILES.engineStepSettled,
		target: 'StepSettledHandler.prototype',
		method: 'handle',
		engine: true,
	},
	{
		file: FILES.engineExecutionStore,
		target: 'TypeOrmExecutionStore.prototype',
		method: 'loadExecution',
		engine: true,
	},
	{
		file: FILES.engineStepStore,
		target: 'TypeOrmStepStore.prototype',
		method: 'claimStep',
		engine: true,
	},
	{
		file: FILES.engineStepStore,
		target: 'TypeOrmStepStore.prototype',
		method: 'completeStep',
		engine: true,
	},
	{
		file: FILES.engineStepStore,
		target: 'TypeOrmStepStore.prototype',
		method: 'loadStep',
		engine: true,
	},
	{
		file: FILES.testLeaseKind,
		target: 'TestLeaseHolder.prototype',
		method: 'gained',
		testLease: true,
	},
	{
		file: FILES.testLeaseKind,
		target: 'TestLeaseHolder.prototype',
		method: 'beat',
		testLease: true,
	},
	{
		file: FILES.testLeaseKind,
		target: 'TestLeaseHolder.prototype',
		method: 'lost',
		testLease: true,
	},
];

const release = (version: string) => version.split('.').map(Number);

/** Whether an image tag is a release older than `version`. Tags that are not releases count as new. */
export function olderThan(tag: string, version: string): boolean {
	if (!/^\d+\.\d+\.\d+$/.test(tag)) return false;
	const [a, b] = [release(tag), release(version)];
	const index = a.findIndex((part, i) => part !== b[i]);
	return index !== -1 && a[index] < b[index];
}

/** An observe hook for every method hooked on this image tag without engine v2 or the test lease kind, named after its position in the list. */
export const observeHookedMethods = (tag: string): HookSpec[] =>
	HOOKED_METHODS.flatMap(({ since, engine, testLease, ...ref }, index) =>
		engine || testLease || (since && olderThan(tag, since))
			? []
			: [{ ...ref, point: `method-${index}`, kind: 'observe' as const, lazy: true }],
	);
