import { DateTimeColumn, JsonColumn, User } from '@n8n/db';
import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from '@n8n/typeorm';

import { OAuthClient } from './oauth-client.entity';

@Entity('oauth_user_consents')
@Index('IDX_oauth_user_consents_grant', ['userId', 'clientId', 'isPublicApi'], { unique: true })
export class UserConsent {
	@PrimaryGeneratedColumn()
	id: number;

	@ManyToOne(() => User, { onDelete: 'CASCADE' })
	user: User;

	@Index()
	@Column({ type: String })
	userId: string;

	@ManyToOne(
		() => OAuthClient,
		(client) => client.userConsents,
		{ onDelete: 'CASCADE' },
	)
	client: OAuthClient;

	@Index()
	@Column({ type: String })
	clientId: string;

	@Column({ type: 'bigint' })
	grantedAt: number;

	/** OAuth scopes granted on the consent screen. */
	@JsonColumn()
	scope: string[];

	/** Whether the grant is for the public API. One other grant covers all other resources. */
	@Column({ type: Boolean, default: false })
	isPublicApi: boolean;

	/** Last time the client used this grant. `null` if never. */
	@DateTimeColumn({ nullable: true })
	lastUsedAt: Date | null;
}
