export const INSTANCE_TIMEZONE = 'America/New_York';

export const durableScheduleTestConfig = {
	capability: {
		env: {
			GENERIC_TIMEZONE: INSTANCE_TIMEZONE,
			N8N_SCHEDULER_EXECUTOR_INTERVAL: '1',
		},
	},
} as const;

export const durablePollTestConfig = {
	capability: {
		services: ['proxy'],
		env: {
			N8N_SCHEDULER_MATERIALIZATION_INTERVAL: '1',
			N8N_SCHEDULER_EXECUTOR_INTERVAL: '1',
		},
	},
} as const;
