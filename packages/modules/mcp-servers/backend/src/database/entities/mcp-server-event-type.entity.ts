import type {
	McpServerBuiltinEventKind,
	McpServerEventFilter,
	McpServerEventPayload,
	McpServerEventSource,
} from '@n8n/api-types';
import { JsonColumn, WithTimestamps } from '@n8n/db';
import { Column, Entity, Index, PrimaryColumn } from '@n8n/typeorm';

/**
 * One event type of a server: a thing that happens, which AI clients subscribe to by name.
 * `workflowId` has no foreign key, because the workflow of a trigger event can be deleted
 * while the event type stays in the list as broken.
 */
@Entity({ name: 'mcp_server_event_type' })
@Index(['serverId', 'name'], { unique: true })
export class McpServerEventType extends WithTimestamps {
	@PrimaryColumn('uuid')
	id: string;

	@Column({ type: 'uuid' })
	serverId: string;

	@Column({ type: 'varchar', length: 64 })
	name: string;

	@Column({ type: 'text', default: '' })
	description: string;

	@Column({ type: 'varchar', length: 16 })
	source: McpServerEventSource;

	@Column({ type: 'varchar', length: 32, nullable: true })
	builtinKind: McpServerBuiltinEventKind | null;

	/** The fields of the payload that a subscription can filter on. */
	@JsonColumn({ nullable: true })
	filters: McpServerEventFilter[] | null;

	@JsonColumn({ nullable: true })
	payloadExample: McpServerEventPayload | null;

	/** For a `trigger` event: the workflow that n8n keeps for the trigger node. */
	@Index()
	@Column({ type: 'varchar', length: 36, nullable: true })
	workflowId: string | null;

	@Column({ type: 'varchar', length: 255, nullable: true })
	triggerNodeType: string | null;

	@Column({ type: 'varchar', length: 128, nullable: true })
	triggerNodeName: string | null;
}
