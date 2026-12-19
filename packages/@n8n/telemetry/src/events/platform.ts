import { z } from 'zod/v4';

import { defineTelemetryEvents } from '../define';

export const PLATFORM_TELEMETRY = defineTelemetryEvents({
	USER_CREATED_FOLDER: {
		name: 'User created folder',
		description: 'A user created a folder in the editor.',
		properties: z.object({
			folder_id: z.string(),
			resource_type: z.enum(['workflow', 'agent']),
		}),
	},
	USER_RENAMED_FOLDER: {
		name: 'User renamed folder',
		description: 'A user renamed a folder in the editor.',
		properties: z.object({
			folder_id: z.string(),
			resource_type: z.enum(['workflow', 'agent']),
		}),
	},
	USER_DELETED_FOLDER: {
		name: 'User deleted folder',
		description: 'A user deleted a folder in the editor.',
		properties: z.object({
			folder_id: z.string(),
			resource_type: z.enum(['workflow', 'agent']),
			deleted_sub_folders: z.number(),
			deleted_sub_workflows: z.number().optional(),
			deleted_sub_agents: z.number().optional(),
		}),
	},
	USER_MOVED_CONTENT: {
		name: 'User moved content',
		description: 'A user moved a workflow or Agent to a folder in the editor.',
		properties: z.object({
			resource_type: z.enum(['workflow', 'agent']),
			workflow_id: z.string().optional(),
			agent_id: z.string().optional(),
			source_folder_id: z.string().nullable().optional(),
			destination_folder_id: z.string(),
		}),
	},
	USER_IS_PART_OF_EXPERIMENT: {
		name: 'User is part of experiment',
		description:
			'User was assigned a variant of a running experiment, reported when feature flags resolve in the editor.',
		properties: z.object({
			name: z.string().describe('Experiment feature-flag key'),
			variant: z.union([z.string(), z.boolean()]).describe('Variant assigned to the user'),
		}),
	},
	USER_OPENED_ACCOUNT_MENU: {
		name: 'User opened account menu',
		description:
			'User opened the account menu from the user row at the bottom of the main sidebar, by click or keyboard. Reported once per open, not on close.',
		properties: z.object({
			sidebar_collapsed: z.boolean().describe('Whether the sidebar was the icon rail at the time'),
		}),
	},
	USER_CLICKED_ACCOUNT_MENU_ITEM: {
		name: 'User clicked account menu item',
		description:
			"User chose a row in the account menu that opens from the user row at the bottom of the main sidebar. Help links report 'User clicked help resource' instead.",
		properties: z.object({
			item: z
				.enum(['cloud_console', 'personal_settings', 'whats_new', 'sign_out'])
				.describe('Row the user chose'),
			sidebar_collapsed: z.boolean().describe('Whether the sidebar was the icon rail at the time'),
		}),
	},
	USER_CLICKED_INSTANCE_SETTINGS_LINK: {
		name: 'User clicked instance settings link',
		description:
			"User clicked the Instance settings link at the bottom of the main sidebar, which opens the settings area on its first instance page. Personal settings reached through the account menu report 'User clicked account menu item' instead.",
		properties: z.object({
			sidebar_collapsed: z.boolean().describe('Whether the sidebar was the icon rail at the time'),
		}),
	},
	TASK_RUNNER_DISCONNECTED: {
		name: 'Task runner disconnected',
		description:
			'The broker tore down a task runner connection because the runner was unhealthy: it failed a heartbeat check, or was reported unresponsive after it stopped acknowledging or offering tasks. Normal shutdowns are not reported.',
		properties: z.object({
			reason: z
				.enum(['failed-heartbeat-check', 'runner-unresponsive'])
				.describe('Which detection reported the runner as unhealthy'),
			mode: z.enum(['internal', 'external']).describe('Task runners deployment mode'),
		}),
	},
	ENGINE_V2_REFUSED_WORKFLOW_RUNS: {
		name: 'Engine v2 refused workflow runs',
		description:
			'Pulse of the workflow runs that the engine v2 dispatcher refused before an execution existed, sent with each telemetry flush when there is at least one refusal. One row for each reason and mode. Other errors, such as a failed credential check or a failed call to the data plane, are not refusals.',
		userIdOptional: true,
		properties: z.object({
			flush_reason: z
				.enum(['scheduled', 'shutdown'])
				.describe('Whether the regular flush or the shutdown of the instance sent the event'),
			refusals: z
				.array(
					z.object({
						reason: z
							.enum([
								'engine_unavailable',
								'ai_tool',
								'pinned_start_node',
								'trigger_credentials_from_request',
							])
							.describe(
								"'engine_unavailable' = the engine-v2 module is off, 'ai_tool' = an agent called the workflow as a tool, 'pinned_start_node' = a manual run started at a pinned node, 'trigger_credentials_from_request' = the trigger takes credentials from the request",
							),
						mode: z
							.enum(['production', 'manual'])
							.describe('The engine mode of the run: manual for a run from the editor'),
						count: z.number().int().positive().describe('Refused runs since the last flush'),
						first: z.iso.datetime().describe('Time of the first refusal since the last flush'),
						last: z.iso.datetime().describe('Time of the last refusal since the last flush'),
					}),
				)
				.min(1)
				.describe('One row for each reason and mode'),
		}),
	},
	MEMORY_GUARD_STOPPED_EXECUTION: {
		name: 'Memory guard stopped execution',
		description:
			'The memory guard stopped the running execution that held the most run data, because the instance was running out of memory. Reported once for each stop, after the guard checked whether the stop freed memory.',
		properties: z.object({
			user_id: z
				.string()
				.optional()
				.describe('Owner of the workflow, or the instance owner for a team project'),
			workflow_id: z.string(),
			execution_mode: z.string().describe('Mode of the stopped execution, for example webhook'),
			reason: z
				.enum(['threshold', 'critical', 'hold-limit'])
				.describe(
					'Why the guard stopped: memory stayed above the stop level, memory reached the critical level, or a held execution waited too long',
				),
			running_node_type: z.string().optional().describe('Type of the node that was running'),
			largest_data_node_type: z
				.string()
				.optional()
				.describe('Type of the node whose output held the most run data'),
			estimated_bytes: z.number().describe('Estimated run data that the execution held'),
			memory_used_bytes: z.number(),
			memory_limit_bytes: z.number(),
			freed_memory: z.boolean().describe('Whether memory fell enough after the stop'),
			workflow_deactivation_started: z
				.boolean()
				.describe(
					'Whether this stop made the guard start to deactivate the workflow, after repeated stops',
				),
		}),
	},
});
