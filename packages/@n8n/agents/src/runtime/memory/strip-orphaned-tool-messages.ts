import { isLlmMessage } from '../../sdk/message';
import type { BuiltMemory } from '../../types/sdk/memory';
import type { AgentMessage, ContentToolCall, MessageContent } from '../../types/sdk/message';

const PENDING_BACKGROUND_ACTION = 'pending_background_action';

export function hasSyntheticBackgroundOutcome(message: AgentMessage): boolean {
	return (
		isLlmMessage(message) &&
		message.content.some(
			(block) =>
				block.type === 'tool-call' &&
				block.state === 'resolved' &&
				typeof block.output === 'object' &&
				block.output !== null &&
				'status' in block.output &&
				block.output.status === PENDING_BACKGROUND_ACTION,
		)
	);
}

/**
 * Settle pending tool-call blocks in loaded thread history by rejecting them
 * with an explanation that the call never completed.
 *
 * A pending block in *history* means a previous turn suspended on the call
 * (usually awaiting a user confirmation) and was never resumed — the user
 * typed a new message instead, the confirmation timed out, or the process
 * restarted. Silently dropping the block (what `stripOrphanedToolMessages`
 * does for the mid-run path) erases the only evidence the action was ever
 * attempted, so the model may describe the action as done or blindly re-fire
 * it. Rejecting it with an explicit "did not take effect" record keeps the
 * model's view of the world truthful (INS-1223).
 *
 * Only for history loads. The mid-run serialization path must keep using
 * `stripOrphanedToolMessages`: there a pending block is the *current* turn's
 * live suspension, which receives its real result on resume.
 */
export function settleOrphanedToolMessages<T extends AgentMessage>(
	messages: T[],
	backgroundToolCallIds?: ReadonlySet<string>,
): T[] {
	return messages.map((message) => settlePendingToolCalls(message, backgroundToolCallIds, true));
}

function settlePendingToolCalls<T extends AgentMessage>(
	message: T,
	backgroundToolCallIds: ReadonlySet<string> | undefined,
	showBackgroundStatus: boolean,
): T {
	if (!isLlmMessage(message)) return message;
	let changed = false;
	const content = message.content.map((block: MessageContent) => {
		if (block.type !== 'tool-call' || block.state !== 'pending') return block;
		const isBackground = backgroundToolCallIds?.has(block.toolCallId);
		if (isBackground && !showBackgroundStatus) return block;
		changed = true;
		const { suspension, ...rest } = block;
		return {
			...rest,
			...(isBackground
				? {
						state: 'resolved' as const,
						output: {
							status: PENDING_BACKGROUND_ACTION,
							message:
								'The background action is pending or its outcome has not been recorded. Do not repeat the call.',
						},
					}
				: { state: 'rejected' as const, error: buildAbandonedSuspensionError(block) }),
		};
	});
	return changed ? { ...message, content } : message;
}

/**
 * Persist the settled form of every pending tool-call block in a thread.
 *
 * `settleOrphanedToolMessages` settles only the in-memory copy at load time, so the
 * stored block stays `pending`. The Observer never observes past a stored pending
 * call, so compaction would stop for the thread. Call this only when no suspension
 * in the thread can resume, e.g. after the host cancels the thread's suspended run.
 *
 * Returns the number of messages rewritten.
 */
export async function settleAbandonedToolCallsInMemory(
	memory: Pick<BuiltMemory, 'getMessages' | 'saveMessages'>,
	args: { threadId: string; resourceId: string },
): Promise<number> {
	const messages = await memory.getMessages(args.threadId, { resourceId: args.resourceId });
	const { changed } = settleOrphanedToolMessagesWithChanges(messages);
	if (changed.length === 0) return 0;

	await memory.saveMessages({ ...args, messages: changed });
	return changed.length;
}

/** `settleOrphanedToolMessages`, plus the messages that it changed. */
export function settleOrphanedToolMessagesWithChanges<T extends AgentMessage>(
	messages: T[],
	backgroundToolCallIds?: ReadonlySet<string>,
): { settled: T[]; changed: T[] } {
	const settled = settleOrphanedToolMessages(messages, backgroundToolCallIds);
	// Persist abandoned calls without replacing pending background calls in the same message.
	const persisted = backgroundToolCallIds?.size
		? messages.map((message) => settlePendingToolCalls(message, backgroundToolCallIds, false))
		: settled;
	const changed = persisted.filter((message, index) => message !== messages[index]);
	return { settled, changed };
}

function buildAbandonedSuspensionError(
	block: Extract<ContentToolCall, { state: 'pending' }>,
): string {
	const card = block.suspension?.message
		? ` The user was shown a confirmation ("${block.suspension.message}") and never answered it.`
		: " It was awaiting the user's confirmation (or the session was interrupted) and was never resumed.";
	return (
		`INTERRUPTED — this ${block.toolName} call never completed.${card}` +
		' Its action did NOT take effect: nothing was saved, executed, or applied by this call.' +
		' Do not describe this action as done. If it is still needed, explain to the user that it' +
		' requires their approval and what approving will do, then re-issue it once.'
	);
}

/**
 * Strip pending tool-call blocks from a message list before sending to the LLM.
 *
 * This function:
 *  1. Drops any tool-call block whose state is 'pending'.
 *  2. If a message becomes empty after stripping, drops the message entirely.
 *  3. Preserves all other content (text, reasoning, files, resolved/rejected
 *     tool-call blocks, and non-LLM custom messages).
 */
export function stripOrphanedToolMessages<T extends AgentMessage>(messages: T[]): T[] {
	const result: T[] = [];

	for (const msg of messages) {
		if (!isLlmMessage(msg)) {
			result.push(msg);
			continue;
		}

		const filtered = msg.content.filter((block: MessageContent) => {
			if (block.type === 'tool-call' && block.state === 'pending') {
				return false;
			}
			return true;
		});

		if (filtered.length === 0) continue;

		result.push({ ...msg, content: filtered });
	}

	return result;
}
