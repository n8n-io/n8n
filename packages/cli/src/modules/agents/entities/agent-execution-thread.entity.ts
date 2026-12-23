import { AGENT_TASK_ID_MAX_LENGTH } from '@n8n/api-types';
import { JsonColumn, Project, User, WithTimestampsAndStringId } from '@n8n/db';
import { Column, Entity, Index, JoinColumn, ManyToOne, type Relation } from '@n8n/typeorm';

import { AgentHistory } from './agent-history.entity';
import { Agent } from './agent.entity';
import type { StoredAgentTaskStop } from '../types/agent-task-stop';
import type { TestChatSimulatorChoice } from '../types/test-chat-simulator';

/**
 * One conversation between a user and an agent. Aggregates per-session
 * counters (token usage, cost, duration) so the sessions list can render
 * without scanning every message.
 *
 * Replaces the unreleased `ExecutionThread` entity (`execution_threads`
 * table). Per-message records live in `AgentExecution` (`agent_execution`
 * table) — see {@link AgentExecution}.
 *
 * Distinct from the SDK memory `AgentThreadEntity` (`agents_threads`),
 * which stores chat-history state owned by the n8n-memory integration.
 * Both use the same `threadId` value but serve different layers.
 */
@Entity({ name: 'agent_execution_threads' })
export class AgentExecutionThread extends WithTimestampsAndStringId {
	@JsonColumn({ nullable: true, comment: 'Latest task stop boundary' })
	taskStop: StoredAgentTaskStop | null;

	/** A test chat: every turn and resume is a test run, also after a restart. */
	@Column({
		name: 'isTestChat',
		type: 'boolean',
		default: false,
		comment: 'True for a test chat: its tool calls go to a simulation, not to real services.',
	})
	testChat: boolean;

	/** A session that a model comparison replayed. The Sessions list can leave it out. */
	@Column({
		type: 'boolean',
		default: false,
		comment: 'True for a session that a model comparison replayed.',
	})
	isReplay: boolean;

	/** Saved when a test chat starts. Later turns use it, also when the flag changes. */
	@JsonColumn({
		nullable: true,
		comment: 'Simulator of a test chat and its AI Gym providers, set when the test chat starts',
	})
	testChatSimulator: TestChatSimulatorChoice | null;

	/** Set when a test chat first has a simulated world. Only such a chat can lose its world. */
	@Column({
		type: 'boolean',
		default: false,
		comment: 'True after a test chat had a simulated world. Only such a chat can lose its world.',
	})
	testChatHadWorld: boolean;

	@ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'ownerId', foreignKeyConstraintName: 'FK_agent_execution_threads_owner' })
	owner: Relation<User> | null;

	@Index()
	@Column({ type: 'uuid', nullable: true, comment: 'User who started this private session' })
	ownerId: string | null;

	@Column({
		type: 'varchar',
		length: 16,
		default: 'user',
		comment: 'user: private session; project: shared integration, workflow, or task session',
	})
	accessScope: 'user' | 'project';

	@ManyToOne(() => Agent, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'agentId' })
	agent: Agent;

	@Index()
	@Column({ type: 'varchar', length: 36 })
	agentId: string;

	/** Denormalized for display — avoids joining agents table when listing threads. */
	@Column({ type: 'varchar', length: 255 })
	agentName: string;

	/** LLM-generated summary of the first user message. */
	@Column({ type: 'varchar', length: 255, nullable: true })
	title: string | null;

	/** Emoji representing the session topic. */
	@Column({ type: 'varchar', length: 8, nullable: true })
	emoji: string | null;

	/**
	 * Parent session thread id that delegated this run, for navigating back to
	 * it. Holds another thread's id, so it matches the id column width (128).
	 */
	@Column({ type: 'varchar', length: 128, nullable: true })
	parentThreadId: string | null;

	/** Saved agent id of the parent that delegated this run. */
	@Column({ type: 'varchar', length: 36, nullable: true })
	parentAgentId: string | null;

	@ManyToOne(() => Project, { onDelete: 'CASCADE' })
	@JoinColumn({ name: 'projectId' })
	project: Project;

	@Index()
	@Column({ type: 'varchar', length: 255 })
	projectId: string;

	/**
	 * Published task ID that triggered this session. Intentionally not a live
	 * FK: published task runs can outlive mutable draft task definition rows.
	 */
	@Column({
		type: 'varchar',
		length: AGENT_TASK_ID_MAX_LENGTH,
		nullable: true,
		comment:
			'Published task ID that triggered this session; not an FK because published runs can outlive draft task definition rows',
	})
	taskId: string | null;

	/**
	 * Published agent version that supplied the task snapshot for this session.
	 * Null for manual draft runs and non-task sessions.
	 */
	@ManyToOne(() => AgentHistory, { onDelete: 'SET NULL' })
	@JoinColumn({ name: 'taskVersionId' })
	taskVersion: AgentHistory | null;

	@Index()
	@Column({
		type: 'varchar',
		length: 36,
		nullable: true,
		comment: 'Published agent_history version that supplied the task snapshot',
	})
	taskVersionId: string | null;

	/**
	 * Draft task that this Preview session tests. A schedule test runs once, so
	 * the session takes no further messages. Not an FK: the test stays read-only
	 * after the task is deleted.
	 */
	@Column({
		type: 'varchar',
		length: AGENT_TASK_ID_MAX_LENGTH,
		nullable: true,
		comment:
			'Task that this Preview session tests. The session takes no further messages. Not an FK: the test stays read-only after the task is deleted',
	})
	testTaskId: string | null;

	/** Stable, project-scoped incrementing counter assigned at creation. */
	@Column({ type: 'int', default: 0 })
	sessionNumber: number;

	@Column({ type: 'int', default: 0 })
	totalPromptTokens: number;

	@Column({ type: 'int', default: 0 })
	totalCompletionTokens: number;

	@Column({ type: 'double precision', default: 0 })
	totalCost: number;

	/** Total generation time across all messages, in milliseconds. */
	@Column({ type: 'int', default: 0 })
	totalDuration: number;
}

export type AgentThreadAccess = Pick<AgentExecutionThread, 'ownerId' | 'accessScope'>;
