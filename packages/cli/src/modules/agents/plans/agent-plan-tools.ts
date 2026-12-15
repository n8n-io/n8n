import type { BuiltTool } from '@n8n/agents';
import { Tool } from '@n8n/agents/tool';
import { planLeaves } from './agent-plan-state';
import type { OperationContext } from '@n8n/db';
import { randomUUID } from 'node:crypto';
import { z } from 'zod/v3';

import type { AgentPlanService, AgentPlanSnapshot } from '../agent-plan.service';
import { AgentPlanWriteConflictError } from '../repositories/agent-plan.repository';
import {
	AGENT_PLAN_FORMAT_VERSION,
	AGENT_PLAN_TOOL_NAMES,
	AgentPlanValidationError,
	agentPlanDocumentSchema,
	agentPlanGroupSchema,
	agentPlanTaskSchema,
	type AgentPlanDocument,
	type AgentPlanItem,
	type AgentPlanTask,
} from './agent-plan.schema';
import { isFinal } from './agent-plan.validation';

const itemId = z.union([
	z.string().uuid().toLowerCase(),
	z
		.string()
		.regex(/^new:[A-Za-z0-9_-]+$/, 'Use a temporary ID such as new:research for new items.'),
]);

const itemFields = { id: itemId, dependsOn: z.array(itemId) };

const taskInput = agentPlanTaskSchema
	.omit({ startedAt: true, endedAt: true, jobId: true })
	.extend({ ...itemFields, fallbackFor: itemId.optional() });

const groupInput = agentPlanGroupSchema.omit({ startedAt: true, endedAt: true }).extend({
	...itemFields,
	status: agentPlanGroupSchema.shape.status.default('pending'),
	tasks: z.array(taskInput),
});

const documentInput = agentPlanDocumentSchema.extend({
	items: z.array(z.discriminatedUnion('kind', [taskInput, groupInput])),
});

const taskUpdate = taskInput.partial().required({ id: true }).extend({
	resultSummary: taskInput.shape.resultSummary.unwrap().nullable().optional(),
	fallbackFor: taskInput.shape.fallbackFor.unwrap().nullable().optional(),
});

const itemUpdate = taskUpdate.extend({
	kind: z.enum(['task', 'group']).optional(),
	tasks: z.array(taskUpdate).optional(),
});

const documentUpdate = documentInput.partial().extend({
	presentation: agentPlanDocumentSchema.shape.presentation
		.unwrap()
		.partial()
		.extend({
			detail: z.string().trim().min(1).nullable().optional(),
		})
		.nullable()
		.optional(),
	items: z.array(itemUpdate).optional(),
});

const writeInput = z
	.object({
		planId: z.string().uuid().toLowerCase(),
		expectedRevision: z.number().int().positive(),
	})
	.strict();

type AgentPlanDocumentInput = z.infer<typeof documentInput>;

function withoutManagedFields<Item extends AgentPlanItem>(item: Item) {
	const { startedAt, endedAt, ...visible } = item;

	if ('jobId' in visible) {
		const { jobId, ...definition } = visible;

		return definition;
	}

	return visible;
}

function mergeDocumentUpdate(
	previous: AgentPlanDocument,
	update: z.infer<typeof documentUpdate>,
	removeItemIds: string[],
): AgentPlanDocumentInput {
	const existing = new Map(
		previous.items
			.flatMap((item) => (item.kind === 'group' ? [item, ...item.tasks] : [item]))
			.map((item) => [item.id, item]),
	);

	const removed = new Set(removeItemIds);

	if (removed.size !== removeItemIds.length) {
		throw new AgentPlanValidationError('Removal IDs must be unique.');
	}

	for (const id of removeItemIds) {
		const item = existing.get(id);

		if (!item) throw new AgentPlanValidationError(`Unknown removal ID: ${id}`);

		if (item.kind === 'group') {
			for (const task of item.tasks) removed.add(task.id);
		}
	}

	const updated = new Set<string>();

	const mergeItems = (
		items: AgentPlanItem[],
		changes: Array<z.infer<typeof itemUpdate>>,
	): unknown[] => {
		const merged = new Map<string, unknown>();

		for (const item of items) {
			if (removed.has(item.id)) continue;

			merged.set(
				item.id,
				item.kind === 'group'
					? { ...withoutManagedFields(item), tasks: mergeItems(item.tasks, []) }
					: withoutManagedFields(item),
			);
		}

		for (const change of changes) {
			if (updated.has(change.id)) {
				throw new AgentPlanValidationError(`Duplicate update ID: ${change.id}`);
			}

			updated.add(change.id);

			if (removed.has(change.id)) {
				throw new AgentPlanValidationError(`Cannot update and remove the same item: ${change.id}`);
			}

			const current = items.find((item) => item.id === change.id);

			if (!current && !change.id.startsWith('new:')) {
				throw new AgentPlanValidationError(`Unknown item ID at this level: ${change.id}`);
			}

			if (current?.kind === 'group' && change.status !== undefined) {
				throw new AgentPlanValidationError(
					'Group statuses come from their tasks. Omit the group status.',
				);
			}

			const { tasks, ...fields } = change;
			const item = { ...(current ? withoutManagedFields(current) : {}), ...fields };

			if (item.resultSummary === null) delete item.resultSummary;

			if (item.fallbackFor === null) delete item.fallbackFor;

			merged.set(
				change.id,
				tasks !== undefined || item.kind === 'group'
					? {
							...item,
							tasks: mergeItems(current?.kind === 'group' ? current.tasks : [], tasks ?? []),
						}
					: item,
			);
		}

		return [...merged.values()];
	};

	const { items, presentation, ...fields } = update;
	const nextPresentation =
		presentation === null
			? undefined
			: {
					...previous.presentation,
					...presentation,
				};

	if (nextPresentation?.detail === null) delete nextPresentation.detail;

	return documentInput.parse({
		...previous,
		...fields,
		presentation: presentation === undefined ? previous.presentation : nextPresentation,
		items: mergeItems(previous.items, items ?? []),
	});
}

function prepareDocument(
	data: AgentPlanDocumentInput,
	previous?: AgentPlanDocument,
): AgentPlanDocument {
	const existing = new Map(
		previous?.items
			.flatMap((item) => (item.kind === 'group' ? [item, ...item.tasks] : [item]))
			.map((item) => [item.id, item]),
	);
	const aliases = new Map<string, string>();
	const items = data.items.flatMap((item) =>
		item.kind === 'group' ? [item, ...item.tasks] : [item],
	);

	for (const item of items) {
		if (item.id.startsWith('new:')) {
			if (aliases.has(item.id)) {
				throw new AgentPlanValidationError(`Duplicate temporary ID: ${item.id}`);
			}

			aliases.set(item.id, randomUUID());
		} else if (!existing.has(item.id)) {
			throw new AgentPlanValidationError(`Use a new: temporary ID for the new item: ${item.id}`);
		}
	}

	const resolveId = (id: string): string => {
		if (!id.startsWith('new:')) return id;

		const resolved = aliases.get(id);

		if (!resolved) throw new AgentPlanValidationError(`Unknown temporary ID: ${id}`);

		return resolved;
	};

	const restoreItem = (item: AgentPlanDocumentInput['items'][number]) => ({
		...item,
		id: resolveId(item.id),
		dependsOn: item.dependsOn.map(resolveId),
		startedAt: existing.get(item.id)?.startedAt ?? null,
		endedAt: existing.get(item.id)?.endedAt ?? null,
	});

	const restoreJob = (id: string) => {
		const item = existing.get(id);

		return item?.kind === 'task' && item.jobId ? { jobId: item.jobId } : {};
	};

	const restoreTask = (task: z.infer<typeof taskInput>) => ({
		...restoreItem(task),
		kind: task.kind,
		...restoreJob(task.id),
		...(task.fallbackFor !== undefined ? { fallbackFor: resolveId(task.fallbackFor) } : {}),
	});

	return {
		...data,
		items: data.items.map((item) =>
			item.kind === 'group'
				? { ...restoreItem(item), kind: item.kind, tasks: item.tasks.map(restoreTask) }
				: restoreTask(item),
		),
	};
}

function presentTask(task: AgentPlanTask) {
	const { startedAt, endedAt, ...visible } = task;

	return visible;
}

export function presentPlan(plan: AgentPlanSnapshot | null) {
	if (!plan) return null;

	const startedAt =
		plan.data.items
			.flatMap((item) => (item.kind === 'group' ? [item, ...item.tasks] : [item]))
			.map((item) => item.startedAt)
			.filter((timestamp): timestamp is string => timestamp !== null)
			.sort()[0] ?? null;

	const leaves = planLeaves(plan.data);
	const finishedAt =
		leaves.length > 0 && leaves.every((item) => isFinal(item.status))
			? (leaves
					.map((item) => item.endedAt)
					.filter((timestamp): timestamp is string => timestamp !== null)
					.sort()
					.at(-1) ?? null)
			: null;

	return {
		planId: plan.id,
		lastActivityAt:
			leaves
				.flatMap((item) => [item.startedAt, item.endedAt])
				.filter((time): time is string => time !== null)
				.sort()
				.at(-1) ?? null,
		revision: plan.revision,
		closed: plan.closedAt !== null,
		startedAt,
		finishedAt,
		closedAt: plan.closedAt?.toISOString() ?? null,
		document: {
			...plan.data,
			items: plan.data.items.map((item) =>
				item.kind === 'group'
					? { ...withoutManagedFields(item), tasks: item.tasks.map(presentTask) }
					: presentTask(item),
			),
		},
		readiness: plan.readiness,
	};
}

function scopedTool<Schema extends z.ZodType>(
	name: string,
	description: string,
	schema: Schema,
	handler: (
		input: z.output<Schema>,
		threadId: string,
		ctx: OperationContext,
	) => Promise<AgentPlanSnapshot | null>,
) {
	return new Tool(name)
		.description(description)
		.input(schema)
		.handler(async (input, context) => {
			const threadId = context.persistence?.threadId;
			if (!threadId) {
				return {
					error: 'unavailable',
					message: 'Plan tools need a persisted conversation thread.',
				};
			}

			try {
				return presentPlan(await handler(schema.parse(input), threadId, {}));
			} catch (error) {
				if (error instanceof AgentPlanWriteConflictError) {
					return {
						error: 'conflict',
						message:
							'The plan write conflicts with the stored state. Call read_plan before another write.',
					};
				}

				if (error instanceof AgentPlanValidationError || error instanceof z.ZodError) {
					return { error: 'invalid_plan', message: error.message };
				}

				throw error;
			}
		});
}

export function createAgentPlanTools(service: AgentPlanService): BuiltTool[] {
	return [
		scopedTool(
			AGENT_PLAN_TOOL_NAMES.create,
			'Create the active plan for this conversation. Use unique new: names for new tasks and groups. ' +
				'Use these names in dependency references. Set every task status to "pending"; omit group statuses. This includes work you will start immediately. ' +
				'After creation succeeds, use update_plan to start parent-run work, or pass the task reference when you delegate ready work.',
			z.object({ document: documentInput }).strict(),
			async ({ document }, threadId, ctx) =>
				await service.createActivePlan(
					{
						id: randomUUID(),
						threadId,
						formatVersion: AGENT_PLAN_FORMAT_VERSION,
						data: prepareDocument(document),
					},
					ctx,
				),
		)
			.systemInstruction(
				'Use planning for potentially long-running work, work with multiple steps, or work with complex dependencies. ' +
					'For this work, create or update the plan before research, other task tool calls, or sub-agent delegation. ' +
					'Discovery followed by a shortlist and parallel research requires a plan. A chat message describing the steps is not a plan. ' +
					'If the user asks for quick work, keep the plan compact rather than skipping it. ' +
					'Always save new tasks with status "pending" and omit group statuses, in both create_plan and update_plan. ' +
					'Do not create an item as "in_progress" or "done", even when work starts immediately or already finished. ' +
					'After the write succeeds, use the returned permanent IDs and revision to update parent-run tasks. Delegation binds a job and advances the revision. Read the plan after delegation before the next edit. ' +
					'Only start or complete work after its prerequisites are Done. ' +
					'If later tasks depend on research results, start with the known tasks and extend the plan after research. ' +
					'Do not invent placeholder tasks for work whose scope or targets are not yet known. ' +
					'Represent that stage as a Pending group with an empty tasks list and dependencies on the prerequisite work. ' +
					'For example, add "Research finalists" without tasks named "Finalist 1", "Finalist 2", or "Finalist 3". ' +
					'When the shortlist results are available, add concrete tasks to that group before starting the research. ' +
					'Do not add final communication-only tasks, such as "Presented findings to user", to the plan. ' +
					'Include such a task only when it requires a sub-agent or a tool call beyond plan maintenance. ' +
					'If the current plan content and revision are not in context, call read_plan before updating the plan. ' +
					'For update_plan, send only fields that must change. Do not resend the full plan, unchanged items, or unchanged descriptions and dependencies. ' +
					'For a task status change, send document.items with only the task id, status, and any changed title or resultSummary. ' +
					'For a child task, include its group id and put the child update in tasks. Omitted fields and items stay unchanged. ' +
					'If an update is rejected, correct it and retry before reporting progress. Read the plan again if the revision changed. ' +
					'Do not set a task to Paused. Only Stop pauses tasks. ' +
					'A paused task stays paused until the user asks to continue it. A new message does not resume tasks. ' +
					'For an explicit request to continue tasks of a plan, call background_jobs with action "resume", planId, and only the requested planTaskId values in planTaskIds. Omit planTaskIds only when the user requests the whole plan. ' +
					'For a stopped group outside a plan, omit planId and planTaskIds. ' +
					'When you delegate background plan work, pass planTask: { planId, planTaskId }, where planTaskId is the id of a leaf task in the plan. ' +
					'For sub-agent work on a plan task, always use delegate_subagent with mode: "background", even for short or sequential tasks. ' +
					'Do not use foreground delegation for plan work. ' +
					'This rule overrides the default foreground-delegation guidance for plan work. ' +
					'If background mode is unavailable, explain the limitation instead of delegating plan work in the foreground. ' +
					'Update statuses only for tasks you perform yourself. A delegated task takes its status from its background job. A task with jobId is delegated. Group statuses come from their children. Do not set group or delegated task statuses. ' +
					'This includes work you complete in your own reply, such as a comparison or recommendation. Mark that task Done before giving the final answer. ' +
					'Save plan edits and parent-run task progress before announcing them to the user. ' +
					'Wait for the plan update to succeed before announcing the change. ' +
					'Use presentation.label for a short, factual activity label in the plan card. ' +
					'Name the current activity in a few words, such as "Checking vendor pricing", not a list of completed tasks. ' +
					'Use presentation.detail for one brief progress note, limitation, or change of approach, not a results report. ' +
					'Keep task and group titles short. Each title must explain the work without its description. ' +
					'Avoid repeated words or phrases across task and group titles at the same nesting level when clarity permits. ' +
					'Put shared context in the parent title instead of repeating it in every child title. ' +
					'Keep each title distinct and clear. Do not replace repeated words with synonyms just for variety. ' +
					'Update titles of pending or in-progress tasks to reflect the current activity. The card shows titles, not task descriptions. ' +
					'For an in-progress task, use a simple action verb with a short note in parentheses, such as "Research pricing (3 vendors)". ' +
					'When marking a task Done, use a past-tense title, such as "Researched pricing". ' +
					'You can update task titles and result summaries after completion. Create a new task if a background result needs more work. ' +
					'Put constraints in descriptions and findings in resultSummary. ' +
					'Keep this text current through update_plan. Presentation text does not set task or group statuses. ' +
					'Before closing a plan, save a final presentation.detail summary of completed and unfinished work. ' +
					'Use one background job per task. Parallel jobs need separate tasks. A completed job means Done, a failed job means Failed, and a paused job means Paused. Do not wait to approve results before showing these states.',
			)
			.build(),
		scopedTool(
			AGENT_PLAN_TOOL_NAMES.read,
			'Read the active plan and its current revision for this conversation. Returns null if there is no active plan.',
			z.object({}).strict(),
			async (_input, threadId, ctx) => await service.findActivePlan(threadId, ctx),
		).build(),
		scopedTool(
			AGENT_PLAN_TOOL_NAMES.update,
			'Update only the supplied fields at the expected revision. Omitted fields and items stay unchanged. ' +
				'Send only changed fields. Merge document.items and group tasks by id. Existing items keep their order; new items append. ' +
				'Use removeItemIds to remove items explicitly; an empty items or tasks list removes nothing. ' +
				'For new items, supply all required fields and use new: names for their IDs and references. Omit timestamps. ' +
				'Set presentation, presentation.detail, resultSummary, or fallbackFor to null to clear it. ' +
				'A supplied dependsOn list replaces the saved list. Use [] to clear it. ' +
				'Dependencies connect siblings only. Prerequisites must be done before work starts or completes. ' +
				'New tasks must have status "pending". Omit group statuses. Change parent-run task statuses in a separate update after this write succeeds. ' +
				'Titles and result summaries can change after completion. Delegated task statuses and group statuses are read-only. In-progress task definitions cannot change. Only pending items can be removed. ' +
				'fallbackFor references a failed or cancelled sibling task. Read the saved result for redirected dependencies.',
			writeInput.extend({
				document: documentUpdate,
				removeItemIds: z.array(z.string().uuid().toLowerCase()).optional(),
			}),
			async ({ document, removeItemIds, ...input }, threadId, ctx) => {
				return await service.updatePlan(
					{ ...input, threadId, formatVersion: AGENT_PLAN_FORMAT_VERSION },
					(current) =>
						prepareDocument(mergeDocumentUpdate(current, document, removeItemIds ?? []), current),
					ctx,
				);
			},
		).build(),
		scopedTool(
			AGENT_PLAN_TOOL_NAMES.close,
			'Close the active plan at the expected revision. Preserve its document and release the active-plan slot. ' +
				'This does not cancel work or imply success.',
			writeInput,
			async (input, threadId, ctx) => await service.closePlan({ ...input, threadId }, ctx),
		).build(),
	];
}
