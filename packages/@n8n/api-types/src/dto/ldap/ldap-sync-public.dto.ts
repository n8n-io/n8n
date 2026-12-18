import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import {
	ldapSyncFieldDocs,
	ldapSyncHistoryFieldDocs,
	ldapSyncHistoryListFieldDocs,
} from './ldap-sync-public.openapi';

const ldapSyncHistoryFields = {
	id: z.number().int().meta(ldapSyncHistoryFieldDocs.id),
	runMode: z.enum(['dry', 'live']).meta(ldapSyncHistoryFieldDocs.runMode),
	status: z.string().meta(ldapSyncHistoryFieldDocs.status),
	startedAt: isoDateTime().meta(ldapSyncHistoryFieldDocs.startedAt),
	endedAt: isoDateTime().meta(ldapSyncHistoryFieldDocs.endedAt),
	scanned: z.number().int().meta(ldapSyncHistoryFieldDocs.scanned),
	created: z.number().int().meta(ldapSyncHistoryFieldDocs.created),
	updated: z.number().int().meta(ldapSyncHistoryFieldDocs.updated),
	disabled: z.number().int().meta(ldapSyncHistoryFieldDocs.disabled),
	error: z.string().meta(ldapSyncHistoryFieldDocs.error),
};

const ldapSyncHistoryPublicSchema = z.object(ldapSyncHistoryFields).meta({
	description: 'LDAP synchronization history record.',
	additionalProperties: false,
});

export class LdapSyncHistoryPublicDto extends Z.class(ldapSyncHistoryPublicSchema.shape) {
	static schema = ldapSyncHistoryPublicSchema;
}

const ldapSyncHistoryListPublicSchema = z.object({
	data: z.array(ldapSyncHistoryPublicSchema),
	nextCursor: z.string().nullable().meta(ldapSyncHistoryListFieldDocs.nextCursor),
});

export class LdapSyncHistoryListPublicDto extends Z.class(ldapSyncHistoryListPublicSchema.shape) {
	static schema = ldapSyncHistoryListPublicSchema;
}

const runLdapSyncPublicSchema = z
	.object({
		type: z.enum(['live', 'dry']).meta(ldapSyncFieldDocs.type),
	})
	.strict()
	.meta({
		description: 'Request body for triggering an LDAP synchronization.',
		additionalProperties: false,
	});

export class RunLdapSyncPublicDto extends Z.class(runLdapSyncPublicSchema.shape, { strict: true }) {
	static schema = runLdapSyncPublicSchema;
}

export { RunLdapSyncPublicDto as LdapSyncDto };

export class ListLdapSyncHistoryQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}
