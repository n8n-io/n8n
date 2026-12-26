import { GenericContainer, type StartedNetwork, Wait } from 'testcontainers';

import { createSilentLogConsumer } from '../helpers/utils';
import { TEST_CONTAINER_IMAGES } from '../test-containers';
import { EXTERNAL_HOST, type Service, type ServiceResult } from './types';

export interface TaskRunnerConfig {
	taskBrokerUri: string;
}

export interface TaskRunnerMeta {
	taskBrokerUri: string;
}

export type TaskRunnerResult = ServiceResult<TaskRunnerMeta>;

export const taskRunner: Service<TaskRunnerResult> = {
	description: 'Task Runner',
	// In queue mode the stack offloads manual runs to workers, and a main that
	// offloads them starts no task broker. Without a worker there is no broker to
	// dial, so the runner would never register.
	shouldStart: (ctx) =>
		(ctx.workers > 0 || (ctx.mains > 0 && !ctx.isQueueMode)) &&
		ctx.config.env?.N8N_RUNNERS_MODE !== 'internal',

	getOptions(ctx) {
		if (ctx.external) {
			return { taskBrokerUri: `http://${EXTERNAL_HOST}:5679` };
		}
		const { workers, projectName } = ctx;
		const taskBrokerHost = workers > 0 ? `${projectName}-n8n-worker-1` : `${projectName}-n8n`;
		return { taskBrokerUri: `http://${taskBrokerHost}:5679` };
	},

	async start(network, projectName, config?: unknown): Promise<TaskRunnerResult> {
		const { taskBrokerUri } = config as TaskRunnerConfig;
		return await startTaskRunnerContainer(network, projectName, { taskBrokerUri });
	},
};

interface TaskRunnerContainerOptions {
	taskBrokerUri: string;
	/** Distinguishes a second runner in the same stack, e.g. `engine-task-runner`. */
	serviceName?: string;
}

/** One launcher container, bound to the broker it is given. */
export async function startTaskRunnerContainer(
	network: StartedNetwork,
	projectName: string,
	{ taskBrokerUri, serviceName = 'task-runner' }: TaskRunnerContainerOptions,
): Promise<TaskRunnerResult> {
	const { consumer, throwWithLogs } = createSilentLogConsumer();

	try {
		const container = await new GenericContainer(TEST_CONTAINER_IMAGES.taskRunner)
			.withNetwork(network)
			.withNetworkAliases(`${projectName}-${serviceName}`)
			.withExposedPorts(5680)
			.withEnvironment({
				N8N_RUNNERS_AUTH_TOKEN: 'test',
				// The broker starts after the launcher. Cap backoff so it registers promptly.
				N8N_RUNNERS_LAUNCHER_BROKER_READINESS_POLL_INTERVAL_MS: '200',
				N8N_RUNNERS_LAUNCHER_RETRY_MAX_INTERVAL_MS: '300',
				N8N_RUNNERS_LAUNCHER_LOG_LEVEL: 'debug', // Broker registration is logged at debug, and the stack waits on it
				N8N_RUNNERS_TASK_BROKER_URI: taskBrokerUri,
				N8N_RUNNERS_MAX_CONCURRENCY: '5',
				N8N_RUNNERS_AUTO_SHUTDOWN_TIMEOUT: '0', // Disabled in tests to prevent cold-start delays
			})
			// Distroless runner images have no shell, so Wait.forListeningPorts() cannot exec its internal port check.
			.withWaitStrategy(Wait.forHttp('/healthz', 5680).forStatusCode(200).withReadTimeout(250))
			.withLabels({
				'com.docker.compose.project': projectName,
				'com.docker.compose.service': serviceName,
			})
			.withName(`${projectName}-${serviceName}`)
			// Not reused: a launcher stays bound to the broker of the stack that started it
			.withLogConsumer(consumer)
			.start();

		return {
			container,
			meta: {
				taskBrokerUri,
			},
		};
	} catch (error) {
		return throwWithLogs(error);
	}
}
