import { randomUUID } from 'node:crypto';

import { createTeamProject, testDb, testModules } from '@n8n/backend-test-utils';
import type { Project } from '@n8n/db';
import { Container } from '@n8n/di';
import { DataSource } from '@n8n/typeorm';
import { jsonParse } from 'n8n-workflow';
import { ensureInstanceAgent } from '@test-integration/db/agents';
import { createMember } from '@test-integration/db/users';

import { AgentExecutionThread } from '@/modules/agents/entities/agent-execution-thread.entity';
import {
	AgentMessageEntity,
	type AgentMessageOrigin,
} from '@/modules/agents/entities/agent-message.entity';
import { AgentThreadEntity } from '@/modules/agents/entities/agent-thread.entity';
import { systemChatMemoryResourceId } from '@/modules/agents/utils/agent-memory-scope';

import {
	askUserContent,
	assistantTextContent,
	assistantWorkingContent,
	toolRowContent,
	userContent,
} from '../../__tests__/conversation-history-content.fixtures';
import {
	ASSISTANT_AGENT_ID,
	ASSISTANT_AGENT_NAME,
} from '../../assistant-agent/assistant-turn-options';
import { InstanceAiConversationHistoryService } from '../../instance-ai-conversation-history.service';
import {
	InstanceAiConversationHistoryRepository,
	type ConversationHistoryRow,
	type ConversationThreadRef,
} from '../instance-ai-conversation-history.repository';
import { InstanceAiMessageRepository } from '../instance-ai-message.repository';
import { InstanceAiThreadRepository } from '../instance-ai-thread.repository';

// User ids are UUIDs: the Agents session table types its owner column as one.
const USER_ID = '00000000-0000-4000-8000-000000000001';
const OTHER_USER_ID = '00000000-0000-4000-8000-000000000002';

const legacy = (id: string): ConversationThreadRef => ({ id, source: 'instance-ai' });

describe('InstanceAiConversationHistoryRepository', () => {
	let repository: InstanceAiConversationHistoryRepository;
	// Entity repositories are fixture setup only — the reads under test all
	// belong to the conversation-history repository.
	let messageRepository: InstanceAiMessageRepository;
	let threadRepository: InstanceAiThreadRepository;
	let project: Project;
	let otherProject: Project;
	let currentThreadId: string;

	const base = new Date('2026-01-01T10:00:00.000Z');
	const at = (offsetMs: number) => new Date(base.getTime() + offsetMs);

	beforeAll(async () => {
		// Both runtimes' tables are mapped, so the legacy cases below also run
		// through the merged reads.
		await testModules.loadModules(['instance-ai', 'agents']);
		await testDb.init();
		repository = Container.get(InstanceAiConversationHistoryRepository);
		messageRepository = Container.get(InstanceAiMessageRepository);
		threadRepository = Container.get(InstanceAiThreadRepository);
		project = await createTeamProject();
		otherProject = await createTeamProject();
	});

	beforeEach(async () => {
		await messageRepository.delete({});
		await threadRepository.delete({});
		currentThreadId = await createThread({ title: 'Current conversation' });
	});

	afterAll(async () => {
		await testDb.terminate();
	});

	/** A thread with one opening message, as a thread the user actually sent to. */
	async function createThread(options: {
		resourceId?: string;
		projectId?: string;
		title?: string;
		updatedAt?: Date;
		/** `false` mimics a thread created by the client whose first send never happened. */
		withOpeningMessage?: boolean;
	}): Promise<string> {
		const id = randomUUID();
		await threadRepository.save(
			threadRepository.create({
				id,
				resourceId: options.resourceId ?? USER_ID,
				projectId: options.projectId ?? project.id,
				title: options.title ?? '',
				metadata: null,
				updatedAt: options.updatedAt ?? base,
			}),
		);
		if (options.withOpeningMessage !== false) {
			await createMessage({ threadId: id, role: 'user', content: userContent('opening message') });
		}
		return id;
	}

	async function createMessage(options: {
		threadId: string;
		role: string;
		content: string;
		id?: string;
		createdAt?: Date;
	}): Promise<string> {
		const id = options.id ?? randomUUID();
		await messageRepository.save(
			messageRepository.create({
				id,
				threadId: options.threadId,
				content: options.content,
				role: options.role,
				type: null,
				resourceId: USER_ID,
				createdAt: options.createdAt ?? base,
				updatedAt: options.createdAt ?? base,
			}),
		);
		return id;
	}

	async function search(query: string, limit = 10) {
		return await repository.searchProjectThreadsForUser({
			userId: USER_ID,
			projectId: project.id,
			excludeThreadId: currentThreadId,
			query,
			limit,
		});
	}

	describe('searchProjectThreadsForUser', () => {
		it('returns only threads of this user in this project', async () => {
			const mine = await createThread({ title: 'Slack digest workflow' });
			await createThread({ title: 'Slack alerts', resourceId: OTHER_USER_ID });
			await createThread({ title: 'Slack reports', projectId: otherProject.id });

			const rows = await search('slack');

			expect(rows.map((row) => row.id)).toEqual([mine]);
		});

		it('excludes the thread the user is currently in', async () => {
			await threadRepository.update({ id: currentThreadId }, { title: 'Slack digest' });
			const other = await createThread({ title: 'Slack archive' });

			const rows = await search('slack');

			expect(rows.map((row) => row.id)).toEqual([other]);
		});

		it('excludes sub-agent threads', async () => {
			const subAgentThread = await createThread({
				title: 'Slack sub-agent work',
				resourceId: `instance-ai-subagent:${USER_ID}:run-1`,
			});
			await createMessage({
				threadId: subAgentThread,
				role: 'user',
				content: userContent('post to slack'),
			});

			const rows = await search('slack');

			expect(rows).toEqual([]);
		});

		it('matches on the title', async () => {
			const threadId = await createThread({ title: 'Weekly Slack digest' });
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('summarize my inbox'),
			});

			const rows = await search('slack');

			expect(rows).toEqual([
				expect.objectContaining({ id: threadId, title: 'Weekly Slack digest' }),
			]);
		});

		it('matches on user messages without matching the title', async () => {
			const threadId = await createThread({ title: 'Weekly digest' });
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('post the summary to Slack every Monday'),
			});

			const rows = await search('slack');

			expect(rows).toEqual([expect.objectContaining({ id: threadId })]);
		});

		it('matches ask-user answers but not plain assistant text', async () => {
			const answered = await createThread({ title: 'Timezone setup' });
			await createMessage({
				threadId: answered,
				role: 'assistant',
				content: askUserContent([
					{ question: 'Which timezone?', selectedOptions: ['Europe/Berlin'] },
				]),
			});

			const narrated = await createThread({ title: 'Calendar sync' });
			await createMessage({
				threadId: narrated,
				role: 'assistant',
				content: assistantTextContent('I set the timezone to Europe/Berlin for you.'),
			});

			const rows = await search('berlin');

			expect(rows.map((row) => row.id)).toEqual([answered]);
		});

		it('matches ask-user answers stored under the former tool name', async () => {
			const answered = await createThread({ title: 'Timezone setup' });
			await createMessage({
				threadId: answered,
				role: 'assistant',
				content: askUserContent(
					[{ question: 'Which timezone?', selectedOptions: ['Europe/Berlin'] }],
					{ toolName: 'ask-user' },
				),
			});

			const rows = await search('berlin');

			expect(rows.map((row) => row.id)).toEqual([answered]);
		});

		it('treats wildcards in the query as literal characters', async () => {
			const literal = await createThread({ title: 'Discount 50% off campaign' });
			await createThread({ title: 'Discount 5012 off campaign' });

			const percentMatches = await search('50%');
			expect(percentMatches.map((row) => row.id)).toEqual([literal]);

			const underscore = await createThread({ title: 'Export report_v2 nightly' });
			await createThread({ title: 'Export reportXv2 nightly' });

			const underscoreMatches = await search('report_v2');
			expect(underscoreMatches.map((row) => row.id)).toEqual([underscore]);
		});

		it('ignores a thread that never received a message, even on a title match', async () => {
			const sent = await createThread({ title: 'Slack digest' });
			await createThread({ title: 'Slack digest draft', withOpeningMessage: false });

			const rows = await search('slack');

			expect(rows.map((row) => row.id)).toEqual([sent]);
		});

		it('returns the most recently updated threads first', async () => {
			const oldest = await createThread({ title: 'Slack A', updatedAt: at(0) });
			const newest = await createThread({ title: 'Slack B', updatedAt: at(2000) });
			const middle = await createThread({ title: 'Slack C', updatedAt: at(1000) });

			const rows = await search('slack');

			expect(rows.map((row) => row.id)).toEqual([newest, middle, oldest]);
		});

		it('applies the limit', async () => {
			await createThread({ title: 'Slack A', updatedAt: at(0) });
			const second = await createThread({ title: 'Slack B', updatedAt: at(1000) });
			const first = await createThread({ title: 'Slack C', updatedAt: at(2000) });

			const rows = await search('slack', 2);

			expect(rows.map((row) => row.id)).toEqual([first, second]);
		});
	});

	describe('listRecentProjectThreadsForUser', () => {
		async function listRecent(limit = 5) {
			return await repository.listRecentProjectThreadsForUser({
				userId: USER_ID,
				projectId: project.id,
				excludeThreadId: currentThreadId,
				limit,
			});
		}

		it('returns only this user and project, excluding the current thread', async () => {
			const mine = await createThread({ title: 'Mine' });
			await createThread({ title: 'Other user', resourceId: OTHER_USER_ID });
			await createThread({ title: 'Other project', projectId: otherProject.id });
			await createThread({
				title: 'Sub-agent',
				resourceId: `instance-ai-subagent:${currentThreadId}:builder`,
			});

			const rows = await listRecent();

			expect(rows.map((row) => row.id)).toEqual([mine]);
		});

		it('ignores threads that never received a message', async () => {
			const sent = await createThread({ title: 'Sent' });
			await createThread({ title: 'Never sent', withOpeningMessage: false });

			const rows = await listRecent();

			expect(rows.map((row) => row.id)).toEqual([sent]);
		});

		it('orders by recency and applies the limit', async () => {
			await createThread({ title: 'Oldest', updatedAt: at(0) });
			const middle = await createThread({ title: 'Middle', updatedAt: at(1000) });
			const newest = await createThread({ title: 'Newest', updatedAt: at(2000) });

			const rows = await listRecent(2);

			expect(rows.map((row) => row.id)).toEqual([newest, middle]);
		});
	});

	describe('countProjectThreadsForUser', () => {
		it('counts exactly the threads the listing pages over', async () => {
			await createThread({ title: 'A' });
			await createThread({ title: 'B' });
			await createThread({ title: 'Other user', resourceId: OTHER_USER_ID });
			await createThread({ title: 'Other project', projectId: otherProject.id });
			await createThread({ title: 'Never sent', withOpeningMessage: false });

			await expect(
				repository.countProjectThreadsForUser({
					userId: USER_ID,
					projectId: project.id,
					excludeThreadId: currentThreadId,
				}),
			).resolves.toBe(2);
		});
	});

	// The ownership check behind every `get-messages` read.
	describe('findOwnedThread', () => {
		it('keeps producer messages out of normal chat context, including for the actor', async () => {
			const threadId = await createThread({
				title: 'Slack investigation',
				resourceId: `ia-self-healing:${USER_ID}`,
			});
			const scope = {
				userId: USER_ID,
				projectId: project.id,
				excludeThreadId: currentThreadId,
			};

			expect(await search('Slack')).toEqual([]);
			expect(await repository.listRecentProjectThreadsForUser({ ...scope, limit: 5 })).toEqual([]);
			expect(await repository.countProjectThreadsForUser(scope)).toBe(0);
			for (const userId of [USER_ID, OTHER_USER_ID]) {
				expect(await repository.findOwnedThread(threadId, userId, project.id)).toBeNull();
			}
		});

		it('returns the thread for its owner in its project', async () => {
			const threadId = await createThread({ title: 'Mine' });

			await expect(repository.findOwnedThread(threadId, USER_ID, project.id)).resolves.toEqual(
				expect.objectContaining({ id: threadId }),
			);
		});

		it('is null for another user, another project, and an unknown id', async () => {
			const threadId = await createThread({ title: 'Mine' });

			await expect(
				repository.findOwnedThread(threadId, OTHER_USER_ID, project.id),
			).resolves.toBeNull();
			await expect(
				repository.findOwnedThread(threadId, USER_ID, otherProject.id),
			).resolves.toBeNull();
			await expect(
				repository.findOwnedThread(randomUUID(), USER_ID, project.id),
			).resolves.toBeNull();
		});
	});

	describe('findSearchMatchRows', () => {
		it('returns the newest matching rows per thread, capped', async () => {
			const threadId = await createThread({ title: 'Deploys' });
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('deploy one'),
				createdAt: at(0),
			});
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('deploy two'),
				createdAt: at(1000),
			});
			const newest = await createMessage({
				threadId,
				role: 'user',
				content: userContent('deploy three'),
				createdAt: at(2000),
			});
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('unrelated'),
				createdAt: at(3000),
			});

			const byThread = await repository.findSearchMatchRows([legacy(threadId)], 'deploy', 2);

			const rows = byThread.get(threadId) ?? [];
			expect(rows).toHaveLength(2);
			expect(rows[0].id).toBe(newest);
		});

		it('caps candidates per thread without starving other threads', async () => {
			// A single shared budget would go to the match-heavy thread and leave
			// the quiet thread with no candidate row at all.
			const busy = await createThread({ title: 'Busy' });
			const busyIds: string[] = [];
			for (let n = 0; n < 9; n++) {
				busyIds.push(
					await createMessage({
						threadId: busy,
						role: 'user',
						content: userContent(`deploy ${n}`),
						createdAt: at(n * 1000),
					}),
				);
			}

			const quiet = await createThread({ title: 'Quiet' });
			const onlyMatch = await createMessage({
				threadId: quiet,
				role: 'user',
				content: userContent('deploy once'),
				createdAt: at(0),
			});

			const byThread = await repository.findSearchMatchRows(
				[legacy(busy), legacy(quiet)],
				'deploy',
				2,
			);

			expect(byThread.get(busy)?.map((row) => row.id)).toEqual([busyIds[8], busyIds[7]]);
			expect(byThread.get(quiet)?.map((row) => row.id)).toEqual([onlyMatch]);
		});
	});

	describe('findFirstUserMessages', () => {
		it('returns the earliest user row of each thread', async () => {
			const threadId = await createThread({ title: 'Onboarding', withOpeningMessage: false });
			const first = await createMessage({
				threadId,
				role: 'user',
				content: userContent('build me a workflow'),
				createdAt: at(1000),
			});
			await createMessage({
				threadId,
				role: 'user',
				content: userContent('and add Slack'),
				createdAt: at(2000),
			});
			await createMessage({
				threadId,
				role: 'assistant',
				content: assistantTextContent('on it'),
				createdAt: at(0),
			});
			const emptyThreadId = await createThread({
				title: 'No messages yet',
				withOpeningMessage: false,
			});

			const byThread = await repository.findFirstUserMessages([
				legacy(threadId),
				legacy(emptyThreadId),
			]);

			expect(byThread.get(threadId)?.id).toBe(first);
			expect(byThread.has(emptyThreadId)).toBe(false);
		});
	});

	it('uses the same id tie-break for search, opening messages, and windows', async () => {
		const threadId = await createThread({ withOpeningMessage: false });
		const createdAt = at(9000);
		for (const id of ['msg-bbb', 'msg-ccc', 'msg-aaa']) {
			await createMessage({
				threadId,
				id,
				role: 'user',
				content: userContent('deploy'),
				createdAt,
			});
		}

		const matches = await repository.findSearchMatchRows([legacy(threadId)], 'deploy', 2);
		const first = await repository.findFirstUserMessages([legacy(threadId)]);
		const tail = await repository.getConversationWindow({
			thread: legacy(threadId),
			before: 2,
			after: 0,
			project: (row) => row,
		});
		const head = await repository.getConversationWindow({
			thread: legacy(threadId),
			before: 0,
			after: 2,
			project: (row) => row,
		});

		expect(matches.get(threadId)?.map((row) => row.id)).toEqual(['msg-ccc', 'msg-bbb']);
		expect(first.get(threadId)?.id).toBe('msg-aaa');
		expect(tail.rows.map((row) => row.id)).toEqual(['msg-bbb', 'msg-ccc']);
		expect(head.rows.map((row) => row.id)).toEqual(['msg-aaa', 'msg-bbb']);
	});

	describe('findMessageInThread', () => {
		it('finds a conversation row and ignores rows of other threads', async () => {
			const threadId = await createThread({ title: 'Anchors' });
			const otherThreadId = await createThread({ title: 'Elsewhere' });
			const messageId = await createMessage({
				threadId,
				role: 'user',
				content: userContent('anchor me'),
			});

			await expect(repository.findMessageInThread(legacy(threadId), messageId)).resolves.toEqual(
				expect.objectContaining({ id: messageId }),
			);
			await expect(
				repository.findMessageInThread(legacy(otherThreadId), messageId),
			).resolves.toBeNull();
		});

		it('ignores rows that can never appear in a window', async () => {
			const threadId = await createThread({ title: 'Anchors' });
			const toolMessageId = await createMessage({
				threadId,
				role: 'tool',
				content: toolRowContent(),
			});
			const narrationId = await createMessage({
				threadId,
				role: 'assistant',
				content: assistantWorkingContent('Building the workflow now.'),
			});

			await expect(
				repository.findMessageInThread(legacy(threadId), toolMessageId),
			).resolves.toBeNull();
			await expect(
				repository.findMessageInThread(legacy(threadId), narrationId),
			).resolves.toBeNull();
		});
	});

	describe('getConversationWindow', () => {
		let threadId: string;
		let messageIds: Record<'a' | 'b' | 'c' | 'd' | 'e', string>;

		beforeEach(async () => {
			threadId = await createThread({ title: 'Long conversation', withOpeningMessage: false });
			messageIds = {
				a: await createMessage({
					threadId,
					role: 'user',
					content: userContent('one'),
					createdAt: at(0),
				}),
				b: await createMessage({
					threadId,
					role: 'assistant',
					content: assistantTextContent('two'),
					createdAt: at(1000),
				}),
				c: await createMessage({
					threadId,
					role: 'user',
					content: userContent('three'),
					createdAt: at(2000),
				}),
				d: await createMessage({
					threadId,
					role: 'assistant',
					content: assistantTextContent('four'),
					createdAt: at(3000),
				}),
				e: await createMessage({
					threadId,
					role: 'user',
					content: userContent('five'),
					createdAt: at(4000),
				}),
			};
			await createMessage({
				threadId,
				role: 'tool',
				content: toolRowContent(),
				createdAt: at(2500),
			});
		});

		it('reads the tail when no anchor is given', async () => {
			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 2,
				after: 0,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.d, messageIds.e]);
			expect(window.hasMoreBefore).toBe(true);
			expect(window.hasMoreAfter).toBe(false);
		});

		it('reads the head when only `after` is given', async () => {
			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 0,
				after: 2,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.a, messageIds.b]);
			expect(window.hasMoreBefore).toBe(false);
			expect(window.hasMoreAfter).toBe(true);
		});

		it('returns the whole conversation without more-flags when it fits', async () => {
			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 5,
				after: 0,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([
				messageIds.a,
				messageIds.b,
				messageIds.c,
				messageIds.d,
				messageIds.e,
			]);
			expect(window.hasMoreBefore).toBe(false);
			expect(window.hasMoreAfter).toBe(false);
		});

		it('reads around an anchor, including the anchor row', async () => {
			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				anchor: { createdAt: at(2000), id: messageIds.c },
				before: 1,
				after: 1,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.b, messageIds.c, messageIds.d]);
			expect(window.hasMoreBefore).toBe(true);
			expect(window.hasMoreAfter).toBe(true);
		});

		it('reports no more rows past the ends of the conversation', async () => {
			const fromStart = await repository.getConversationWindow({
				thread: legacy(threadId),
				anchor: { createdAt: at(0), id: messageIds.a },
				before: 2,
				after: 1,
				project: (row) => row,
			});
			expect(fromStart.rows.map((row) => row.id)).toEqual([messageIds.a, messageIds.b]);
			expect(fromStart.hasMoreBefore).toBe(false);
			expect(fromStart.hasMoreAfter).toBe(true);

			const fromEnd = await repository.getConversationWindow({
				thread: legacy(threadId),
				anchor: { createdAt: at(4000), id: messageIds.e },
				before: 1,
				after: 2,
				project: (row) => row,
			});
			expect(fromEnd.rows.map((row) => row.id)).toEqual([messageIds.d, messageIds.e]);
			expect(fromEnd.hasMoreBefore).toBe(true);
			expect(fromEnd.hasMoreAfter).toBe(false);
		});

		it('does not let narration and tool-call rows consume window slots', async () => {
			// Interleave the visible conversation with mid-turn rows a reader
			// never sees: `before` must count visible messages, not storage rows.
			await createMessage({
				threadId,
				role: 'assistant',
				content: assistantWorkingContent('Validating…'),
				createdAt: at(3500),
			});
			await createMessage({
				threadId,
				role: 'assistant',
				content: assistantWorkingContent(''),
				createdAt: at(4500),
			});

			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 2,
				after: 0,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.d, messageIds.e]);
			expect(window.hasMoreBefore).toBe(true);
		});

		it('keeps ask-user rows visible in windows', async () => {
			const askUserId = await createMessage({
				threadId,
				role: 'assistant',
				content: askUserContent([{ question: 'Which channel?', selectedOptions: ['#alerts'] }]),
				createdAt: at(5000),
			});

			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 2,
				after: 0,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.e, askUserId]);
		});

		it('keeps ask-user rows stored under the former tool name visible in windows', async () => {
			const askUserId = await createMessage({
				threadId,
				role: 'assistant',
				content: askUserContent([{ question: 'Which channel?', selectedOptions: ['#alerts'] }], {
					toolName: 'ask-user',
				}),
				createdAt: at(5000),
			});

			const window = await repository.getConversationWindow({
				thread: legacy(threadId),
				before: 2,
				after: 0,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([messageIds.e, askUserId]);
		});

		it('orders rows written in the same millisecond by id', async () => {
			const sameTimestampThread = await createThread({ title: 'Burst', withOpeningMessage: false });
			const sameMoment = at(9000);
			await createMessage({
				threadId: sameTimestampThread,
				role: 'user',
				id: 'msg-aaa',
				content: userContent('first'),
				createdAt: sameMoment,
			});
			await createMessage({
				threadId: sameTimestampThread,
				role: 'assistant',
				id: 'msg-bbb',
				content: assistantTextContent('second'),
				createdAt: sameMoment,
			});

			const tail = await repository.getConversationWindow({
				thread: legacy(sameTimestampThread),
				before: 1,
				after: 0,
				project: (row) => row,
			});
			expect(tail.rows.map((row) => row.id)).toEqual(['msg-bbb']);
			expect(tail.hasMoreBefore).toBe(true);

			const around = await repository.getConversationWindow({
				thread: legacy(sameTimestampThread),
				anchor: { createdAt: sameMoment, id: 'msg-bbb' },
				before: 1,
				after: 1,
				project: (row) => row,
			});
			expect(around.rows.map((row) => row.id)).toEqual(['msg-aaa', 'msg-bbb']);
			expect(around.hasMoreBefore).toBe(false);
			expect(around.hasMoreAfter).toBe(false);
		});

		it("spends window slots only on rows the caller's projector keeps", async () => {
			// The SQL filter cannot tell an internal auto-follow-up from a real user
			// message, so the caller's projector decides what a slot is spent on.
			const mixedThread = await createThread({
				title: 'Auto follow-ups',
				withOpeningMessage: false,
			});
			const project = (row: ConversationHistoryRow) =>
				row.content.includes('(continue)') ? undefined : row;

			await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('(continue)'),
				createdAt: at(0),
			});
			await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('(continue)'),
				createdAt: at(1000),
			});
			const realOne = await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('set up the digest'),
				createdAt: at(2000),
			});
			await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('(continue)'),
				createdAt: at(3000),
			});
			const realTwo = await createMessage({
				threadId: mixedThread,
				role: 'assistant',
				content: assistantTextContent('done'),
				createdAt: at(4000),
			});
			await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('(continue)'),
				createdAt: at(5000),
			});
			const realThree = await createMessage({
				threadId: mixedThread,
				role: 'user',
				content: userContent('now add Slack'),
				createdAt: at(6000),
			});

			const partial = await repository.getConversationWindow({
				thread: legacy(mixedThread),
				before: 2,
				after: 0,
				project,
			});
			expect(partial.rows.map((row) => row.id)).toEqual([realTwo, realThree]);
			expect(partial.hasMoreBefore).toBe(true);

			// Only internal rows are left older than these, and the fetch reached the
			// thread's start: the flags count visible rows, not storage rows.
			const whole = await repository.getConversationWindow({
				thread: legacy(mixedThread),
				before: 3,
				after: 0,
				project,
			});
			expect(whole.rows.map((row) => row.id)).toEqual([realOne, realTwo, realThree]);
			expect(whole.hasMoreBefore).toBe(false);
		});
	});

	// Threads that ran on the Agents runtime: the session row in
	// `agent_execution_threads` holds owner, project and title, and the
	// messages are in `agents_messages`.
	describe('Assistant agent threads', () => {
		let ownerId: string;
		let otherOwnerId: string;
		let dataSource: DataSource;

		const agent = (id: string): ConversationThreadRef => ({ id, source: 'assistant-agent' });

		beforeAll(async () => {
			dataSource = Container.get(DataSource);
			await ensureInstanceAgent(ASSISTANT_AGENT_ID, ASSISTANT_AGENT_NAME);
			await ensureInstanceAgent('other-instance-agent', 'Other agent');
			ownerId = (await createMember()).id;
			otherOwnerId = (await createMember()).id;
		});

		beforeEach(async () => {
			await dataSource.getRepository(AgentMessageEntity).delete({});
			await dataSource.getRepository(AgentThreadEntity).delete({});
			await dataSource.getRepository(AgentExecutionThread).delete({});
		});

		/** A session with one opening message, as the Assistant agent writes it. */
		async function createAgentThread(
			options: {
				ownerId?: string;
				projectId?: string;
				agentId?: string;
				accessScope?: AgentExecutionThread['accessScope'];
				title?: string | null;
				updatedAt?: Date;
				parentThreadId?: string;
				withOpeningMessage?: boolean;
			} = {},
		): Promise<string> {
			const id = randomUUID();
			const owner = options.ownerId ?? ownerId;
			await dataSource.getRepository(AgentExecutionThread).insert({
				id,
				agentId: options.agentId ?? ASSISTANT_AGENT_ID,
				agentName: ASSISTANT_AGENT_NAME,
				projectId: options.projectId ?? project.id,
				accessScope: options.accessScope ?? 'user',
				ownerId: owner,
				title: options.title === undefined ? null : options.title,
				parentThreadId: options.parentThreadId ?? null,
				updatedAt: options.updatedAt ?? base,
			});
			await dataSource.getRepository(AgentThreadEntity).insert({
				id,
				resourceId: systemChatMemoryResourceId(owner),
				title: null,
				metadata: null,
			});
			if (options.withOpeningMessage !== false) {
				await createAgentMessage({
					threadId: id,
					ownerId: owner,
					role: 'user',
					content: userContent('opening message'),
				});
			}
			return id;
		}

		async function createAgentMessage(options: {
			threadId: string;
			/** The session owner. Defaults to the primary owner. */
			ownerId?: string;
			role: string;
			/** Serialized `AgentMessage`, from the shared fixtures. */
			content: string;
			id?: string;
			createdAt?: Date;
			origin?: AgentMessageOrigin | null;
			/** When the runtime consumed the row. Defaults to `createdAt`. */
			modelContextAt?: Date | null;
		}): Promise<string> {
			const id = options.id ?? randomUUID();
			const createdAt = options.createdAt ?? base;
			await dataSource.getRepository(AgentMessageEntity).insert({
				id,
				threadId: options.threadId,
				resourceId: systemChatMemoryResourceId(options.ownerId ?? ownerId),
				role: options.role,
				type: null,
				content: jsonParse(options.content),
				author: null,
				origin: options.origin === undefined ? { source: 'chat' } : options.origin,
				modelContent: null,
				modelContextAt: options.modelContextAt === undefined ? createdAt : options.modelContextAt,
				createdAt,
				updatedAt: createdAt,
			});
			return id;
		}

		async function searchAs(userId: string, query: string, limit = 10) {
			return await repository.searchProjectThreadsForUser({
				userId,
				projectId: project.id,
				excludeThreadId: currentThreadId,
				query,
				limit,
			});
		}

		it('finds a session by a user message and by its title', async () => {
			const byMessage = await createAgentThread({ title: 'Project setup' });
			await createAgentMessage({
				threadId: byMessage,
				role: 'user',
				content: userContent('My project codename is BLUE-HERON-4471.'),
				createdAt: at(1000),
			});
			const byTitle = await createAgentThread({ title: 'Blue-Heron rollout', updatedAt: at(-1) });

			const rows = await searchAs(ownerId, 'blue-heron');

			expect(rows).toEqual([
				{ id: byMessage, title: 'Project setup', updatedAt: base, source: 'assistant-agent' },
				{ id: byTitle, title: 'Blue-Heron rollout', updatedAt: at(-1), source: 'assistant-agent' },
			]);
		});

		it('returns only the top-level private Assistant sessions of this user in this project', async () => {
			const mine = await createAgentThread({ title: 'Slack digest' });
			await createAgentThread({ title: 'Slack alerts', ownerId: otherOwnerId });
			await createAgentThread({ title: 'Slack reports', projectId: otherProject.id });
			await createAgentThread({ title: 'Slack shared', accessScope: 'project' });
			await createAgentThread({ title: 'Slack child', parentThreadId: mine });
			await createAgentThread({ title: 'Slack other agent', agentId: 'other-instance-agent' });
			await createAgentThread({ title: 'Slack not sent', withOpeningMessage: false });

			const rows = await searchAs(ownerId, 'slack');

			expect(rows.map((row) => row.id)).toEqual([mine]);
		});

		it('excludes the session the user is currently in', async () => {
			const current = await createAgentThread({ title: 'Slack current' });
			const other = await createAgentThread({ title: 'Slack other' });

			const rows = await repository.searchProjectThreadsForUser({
				userId: ownerId,
				projectId: project.id,
				excludeThreadId: current,
				query: 'slack',
				limit: 10,
			});

			expect(rows.map((row) => row.id)).toEqual([other]);
		});

		it('does not match hidden machine turns', async () => {
			const threadId = await createAgentThread();
			await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('Stop report: secret-marker'),
				origin: { source: 'chat', hidden: true, stopReport: true },
			});

			expect(await searchAs(ownerId, 'secret-marker')).toEqual([]);
			expect(await repository.findSearchMatchRows([agent(threadId)], 'secret-marker', 5)).toEqual(
				new Map([[threadId, []]]),
			);
		});

		it('matches ask-user answers', async () => {
			const threadId = await createAgentThread({ title: 'Alerts' });
			await createAgentMessage({
				threadId,
				role: 'assistant',
				content: askUserContent([{ question: 'Which channel?', selectedOptions: ['#ops-pager'] }]),
				createdAt: at(1000),
			});

			expect((await searchAs(ownerId, 'ops-pager')).map((row) => row.id)).toEqual([threadId]);
		});

		it('merges both runtimes, most recently updated first, within the limit', async () => {
			const legacyOld = await createThread({
				title: 'Slack legacy old',
				resourceId: ownerId,
				updatedAt: at(1000),
			});
			const agentNew = await createAgentThread({ title: 'Slack agent new', updatedAt: at(3000) });
			const legacyNew = await createThread({
				title: 'Slack legacy new',
				resourceId: ownerId,
				updatedAt: at(4000),
			});
			await createAgentThread({ title: 'Slack agent old', updatedAt: at(0) });
			const scope = { userId: ownerId, projectId: project.id, excludeThreadId: currentThreadId };

			const rows = await searchAs(ownerId, 'slack', 3);
			const recent = await repository.listRecentProjectThreadsForUser({ ...scope, limit: 3 });

			const expected = [
				{ id: legacyNew, source: 'instance-ai' },
				{ id: agentNew, source: 'assistant-agent' },
				{ id: legacyOld, source: 'instance-ai' },
			];
			expect(rows.map(({ id, source }) => ({ id, source }))).toEqual(expected);
			expect(recent.map(({ id, source }) => ({ id, source }))).toEqual(expected);
			expect(await repository.countProjectThreadsForUser(scope)).toBe(4);
		});

		it('finds an owned session and reports its source', async () => {
			const threadId = await createAgentThread({ title: null });

			await expect(repository.findOwnedThread(threadId, ownerId, project.id)).resolves.toEqual({
				id: threadId,
				title: '',
				source: 'assistant-agent',
			});
			await expect(
				repository.findOwnedThread(threadId, otherOwnerId, project.id),
			).resolves.toBeNull();
			await expect(
				repository.findOwnedThread(threadId, ownerId, otherProject.id),
			).resolves.toBeNull();

			const shared = await createAgentThread({ accessScope: 'project' });
			await expect(repository.findOwnedThread(shared, ownerId, project.id)).resolves.toBeNull();
		});

		it('reads candidates, the opening message, anchors and windows from Agents rows', async () => {
			const threadId = await createAgentThread({ withOpeningMessage: false });
			await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('hidden kick-off'),
				createdAt: at(0),
				origin: { source: 'chat', hidden: true },
			});
			const first = await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('deploy the digest'),
				createdAt: at(1000),
			});
			await createAgentMessage({
				threadId,
				role: 'assistant',
				content: assistantWorkingContent('Building now'),
				createdAt: at(2000),
			});
			await createAgentMessage({
				threadId,
				role: 'custom',
				content: JSON.stringify({ type: 'custom', data: { note: 'deploy' } }),
				createdAt: at(2500),
			});
			const reply = await createAgentMessage({
				threadId,
				role: 'assistant',
				content: assistantTextContent('Deployed.'),
				createdAt: at(3000),
			});

			const matches = await repository.findSearchMatchRows([agent(threadId)], 'deploy', 5);
			const opening = await repository.findFirstUserMessages([agent(threadId)]);
			const anchor = await repository.findMessageInThread(agent(threadId), first);
			const window = await repository.getConversationWindow({
				thread: agent(threadId),
				before: 5,
				after: 0,
				project: (row) => row,
			});

			expect(matches.get(threadId)?.map((row) => row.id)).toEqual([first]);
			expect(opening.get(threadId)).toEqual({
				id: first,
				role: 'user',
				createdAt: at(1000),
				content: userContent('deploy the digest'),
			});
			expect(anchor?.id).toBe(first);
			expect(window.rows.map((row) => row.id)).toEqual([first, reply]);
			expect(window.hasMoreBefore).toBe(false);
		});

		// The runtime orders its history by the time it consumed each row, and
		// leaves out inputs it never consumed.
		it('reads Agents rows in runtime order and skips unconsumed inputs', async () => {
			const threadId = await createAgentThread({ withOpeningMessage: false });
			const first = await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('build the digest'),
				createdAt: at(1000),
			});
			// Sent while the first turn ran, consumed after its reply.
			const followUp = await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('also post it to slack'),
				createdAt: at(1500),
				modelContextAt: at(3000),
			});
			const reply = await createAgentMessage({
				threadId,
				role: 'assistant',
				content: assistantTextContent('Built.'),
				createdAt: at(2000),
				origin: null,
			});
			await createAgentMessage({
				threadId,
				role: 'user',
				content: userContent('also post it to discord'),
				createdAt: at(2500),
				modelContextAt: null,
			});

			const window = await repository.getConversationWindow({
				thread: agent(threadId),
				before: 5,
				after: 0,
				project: (row) => row,
			});
			const aroundReply = await repository.getConversationWindow({
				thread: agent(threadId),
				anchor: { createdAt: at(2000), id: reply },
				before: 0,
				after: 1,
				project: (row) => row,
			});

			expect(window.rows.map((row) => row.id)).toEqual([first, reply, followUp]);
			expect(window.rows[2].createdAt).toEqual(at(3000));
			expect(aroundReply.rows.map((row) => row.id)).toEqual([reply, followUp]);
			expect(await searchAs(ownerId, 'discord')).toEqual([]);
			expect(await repository.findSearchMatchRows([agent(threadId)], 'discord', 5)).toEqual(
				new Map([[threadId, []]]),
			);
		});

		// The scenario of the bug report, through the service the tool calls.
		it('lets a new thread recall a fact from an earlier Assistant agent thread', async () => {
			const earlier = await createAgentThread({ title: 'Project codename' });
			await createAgentMessage({
				threadId: earlier,
				role: 'user',
				content: userContent(
					'Remember this for later: my project codename is BLUE-HERON-4471. Reply with exactly NOTED.',
				),
				createdAt: at(1000),
			});
			await createAgentMessage({
				threadId: earlier,
				role: 'assistant',
				content: assistantTextContent('NOTED'),
				createdAt: at(2000),
			});
			const current = await createAgentThread({ title: 'Codename question' });
			const history = Container.get(InstanceAiConversationHistoryService).forContext(
				ownerId,
				project.id,
				current,
			);

			const { hits } = await history.search({ query: 'codename' });
			const transcript = await history.getMessages({ threadId: earlier });

			expect(hits).toHaveLength(1);
			expect(hits[0]).toMatchObject({
				threadId: earlier,
				matchedIn: ['title', 'messages'],
				excerpts: [{ text: expect.stringContaining('BLUE-HERON-4471') }],
			});
			expect(transcript.messages.map(({ role, text }) => ({ role, text }))).toEqual([
				{ role: 'user', text: 'opening message' },
				{
					role: 'user',
					text: 'Remember this for later: my project codename is BLUE-HERON-4471. Reply with exactly NOTED.',
				},
				{ role: 'assistant', text: 'NOTED' },
			]);
			await expect(history.getPastConversationsSection()).resolves.toContain('1 past conversation');
		});
	});
});
