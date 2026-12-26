import { JsonColumn, Project, User, WithCreatedAt } from '@n8n/db';
import {
	Column,
	Entity,
	Index,
	JoinColumn,
	ManyToOne,
	PrimaryGeneratedColumn,
	type Relation,
} from '@n8n/typeorm';

/**
 * What happened. The column has no CHECK, so a new type needs no migration.
 *
 * - `message-sent`: the user sent a message.
 * - `card-answered`: the user answered a card of the Assistant. `data` has the
 *   tool of the card and whether the user approved.
 * - `response-rated`: the user rated a response. `resourceId` is the agent
 *   execution of the response, and `data` has the rating.
 * - `action-auto-approved`: Auto mode approved an action of the Assistant, so the
 *   user saw no card. `data` has the tool and whether a rule or the judge decided.
 * - `resource-created`: the Assistant created the resource that
 *   `resourceType` and `resourceId` name.
 * - `resource-modified`: the Assistant changed the resource that `resourceType`
 *   and `resourceId` name. One row for each thread, at the first change.
 * - `tokens-used`: model calls of the Assistant used tokens. The token
 *   columns have them, for one model.
 *
 * The usage page reads only `message-sent`, `resource-created` and `tokens-used`.
 * The other types are recorded on purpose, so that new stats have the full
 * history when they are added. Do not remove them because nothing reads them yet.
 */
export type AssistantUsageEventType =
	| 'message-sent'
	| 'card-answered'
	| 'response-rated'
	| 'action-auto-approved'
	| 'resource-created'
	| 'resource-modified'
	| 'tokens-used';

/** Details of an event. Flat values, and no user content. */
export type AssistantUsageEventData = Record<string, string | number | boolean>;

/**
 * One thing that a user did with the n8n Assistant, or that the Assistant did
 * for the user. The row outlives the thread and the resource that it names.
 */
@Entity({ name: 'assistant_usage_event' })
@Index(['createdAt'])
@Index(['projectId', 'createdAt'])
@Index('IDX_assistant_usage_event_resource', ['resourceType', 'resourceId'], {
	unique: true,
	where: '"type" = \'resource-created\'',
})
@Index('IDX_assistant_usage_event_modified', ['resourceType', 'resourceId', 'threadId'], {
	unique: true,
	where: '"type" = \'resource-modified\'',
})
export class AssistantUsageEvent extends WithCreatedAt {
	@PrimaryGeneratedColumn()
	id: number;

	@Column({ type: 'varchar', length: 64 })
	type: AssistantUsageEventType;

	@Index()
	@Column({ type: 'uuid', nullable: true })
	userId: string | null;

	@ManyToOne(() => User, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'userId' })
	user?: Relation<User> | null;

	@Index()
	@Column({ type: 'varchar', length: 128 })
	threadId: string;

	@Column({ type: 'varchar', length: 36, nullable: true })
	projectId: string | null;

	@ManyToOne(() => Project, { nullable: true, onDelete: 'SET NULL' })
	@JoinColumn({ name: 'projectId' })
	project?: Relation<Project> | null;

	@Column({ type: 'varchar', length: 32, nullable: true })
	resourceType: string | null;

	@Column({ type: 'varchar', length: 64, nullable: true })
	resourceId: string | null;

	@JsonColumn({ nullable: true })
	data: AssistantUsageEventData | null;

	/** The token columns are set only on `tokens-used` rows. */
	@Column({ type: 'varchar', length: 128, nullable: true })
	model: string | null;

	/** Input tokens, cache reads and writes included. */
	@Column({ type: 'int', nullable: true })
	inputTokens: number | null;

	@Column({ type: 'int', nullable: true })
	outputTokens: number | null;

	@Column({ type: 'int', nullable: true })
	cacheReadTokens: number | null;

	@Column({ type: 'int', nullable: true })
	cacheWriteTokens: number | null;
}
