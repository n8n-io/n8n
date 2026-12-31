// The first three flags are product defaults. They stay here because the specs need them.
const durableSchedulerEnv = {
	N8N_SCHEDULER_ENABLED: 'true',
	N8N_USE_WORKFLOW_PUBLICATION_SERVICE: 'true',
	N8N_SCHEDULER_POLL_TRIGGERS_ENABLED: 'true',
	N8N_SCHEDULER_MATERIALIZATION_INTERVAL: '1',
	N8N_SCHEDULER_EXECUTOR_INTERVAL: '1',
} as const;

/** Not UTC, so that a `DEFAULT` workflow timezone that falls back to UTC is visible. */
export const INSTANCE_TIMEZONE = 'America/New_York';

// Specs with a service do not run in local mode, so the schedule specs have configs without the proxy.

export const durableScheduleTestConfig = {
	capability: { env: { ...durableSchedulerEnv, GENERIC_TIMEZONE: INSTANCE_TIMEZONE } },
} as const;

export const durablePollTestConfig = {
	capability: {
		services: ['proxy'],
		env: { ...durableSchedulerEnv, N8N_POLLER_DURABLE_CURSORS_ENABLED: 'true' },
	},
} as const;

/** For a spec that stops a main. No other spec can use the stack after that. */
export const stoppedMainTestConfig = {
	capability: { env: durableSchedulerEnv },
} as const;

/** The grace is above the executor interval and the window, as `warnOnMisfireGrace` requires. */
const misfireEnv = {
	...durableSchedulerEnv,
	N8N_SCHEDULER_MATERIALIZATION_WINDOW: '2',
	N8N_SCHEDULER_MISFIRE_GRACE: '3',
} as const;

export const misfireScheduleTestConfig = {
	capability: { env: misfireEnv },
} as const;

export const misfirePollTestConfig = {
	capability: { services: ['proxy'], env: misfireEnv },
} as const;
