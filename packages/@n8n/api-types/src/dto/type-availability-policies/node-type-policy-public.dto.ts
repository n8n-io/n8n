import '../../openapi-extend';

import { z } from 'zod';
import { isoDateTime } from '../../schemas/iso-date-time.schema';

import {
	credentialTypePolicyRuleSchemas,
	nodeTypePolicyRuleSchemas,
	policyActionSchema,
} from './policy-rule.schema';
import { Z } from '../../zod-class';
import { publicApiPaginationSchema } from '../pagination/pagination.dto';
import { ARRAY_MAX_LENGTH } from '../../schemas/array-limits';

/**
 * Response shapes for the public policy routes, one set per policy `kind` because each kind
 * accepts different selectors. Request bodies reuse the internal DTOs (`PutInstancePolicyDto`,
 * `PutCredentialTypeInstancePolicyDto`, …), so validation is identical on both surfaces.
 */

/**
 * A saved rule worth a second look: `shadowed` when an earlier rule in the same list already
 * covers it, so it never matches. `notLoaded` when it names a package or type this instance
 * has not loaded, so nothing here uses it yet. `NODES_EXCLUDE` and `NODES_INCLUDE` count too.
 * `blockedByInstance` when a project `allow` rule is denied by the instance policy for every
 * type it is the first match for, so it changes nothing. The instance policy is not readable
 * by a project admin, so the warning carries no instance rule id. Only project-scope responses
 * return it. A policy document write never does, but this schema is shared with it.
 */
const ruleWarningSchema = z.discriminatedUnion('kind', [
	z
		.object({ kind: z.literal('shadowed'), ruleId: z.string(), shadowedByRuleId: z.string() })
		.openapi('PolicyRuleShadowedWarning'),
	z
		.object({ kind: z.literal('notLoaded'), ruleId: z.string() })
		.openapi('PolicyRuleNotLoadedWarning'),
	z
		.object({ kind: z.literal('blockedByInstance'), ruleId: z.string() })
		.openapi('PolicyRuleBlockedByInstanceWarning'),
]);

/** Plain rule arrays on purpose: a response never re-runs the duplicate-id refinement. */
function publicSchemasFor<Rule extends z.ZodType>(rule: Rule) {
	const rules = z.array(rule).max(ARRAY_MAX_LENGTH);

	const effectivePolicy = z.object({
		// `null` until the scope is first written; the scope then reports `version: 0`.
		scopeId: z.string().nullable(),
		rules,
		defaultAction: policyActionSchema,
		version: z.number().int().nonnegative(),
		warnings: z.array(ruleWarningSchema).max(ARRAY_MAX_LENGTH),
	});

	const policyDocument = z.object({
		id: z.string(),
		kind: z.string(),
		rules,
		version: z.number().int().positive(),
		/** A user id, or the literal `environment` for env-bootstrap writes. */
		updatedBy: z.string(),
		createdAt: isoDateTime(),
		updatedAt: isoDateTime(),
	});

	const attachment = z.object({
		policyId: z.string(),
		rules,
		priority: z.number().int(),
		isFloor: z.boolean(),
	});

	return {
		effective: effectivePolicy.shape,
		document: policyDocument.shape,
		documentWriteResult: {
			policy: policyDocument,
			warnings: z.array(ruleWarningSchema).max(ARRAY_MAX_LENGTH),
		},
		documentList: {
			data: z.array(policyDocument).max(ARRAY_MAX_LENGTH),
			nextCursor: z.string().nullable(),
		},
		// The scope's version after a replace, which always bumps it.
		attachments: {
			attachments: z.array(attachment).max(ARRAY_MAX_LENGTH),
			version: z.number().int().positive(),
		},
	};
}

const nodeType = publicSchemasFor(nodeTypePolicyRuleSchemas.rule);
const credentialType = publicSchemasFor(credentialTypePolicyRuleSchemas.rule);

/** `GET` and `PUT` of a scope's composed node type policy, plus rule warnings. */
export class PolicyEffectivePublicDto extends Z.class(nodeType.effective) {}

/** One reusable node type policy document. */
export class PolicyDocumentPublicDto extends Z.class(nodeType.document) {}

/** Create or update of a node type policy document, plus rule warnings. */
export class PolicyDocumentWriteResultPublicDto extends Z.class(nodeType.documentWriteResult) {}

export class PolicyDocumentListPublicDto extends Z.class(nodeType.documentList) {}

/** The attachments on one node type scope after a replace. */
export class PolicyAttachmentsPublicDto extends Z.class(nodeType.attachments) {}

export class CredentialTypePolicyEffectivePublicDto extends Z.class(credentialType.effective) {}

export class CredentialTypePolicyDocumentPublicDto extends Z.class(credentialType.document) {}

export class CredentialTypePolicyDocumentWriteResultPublicDto extends Z.class(
	credentialType.documentWriteResult,
) {}

export class CredentialTypePolicyDocumentListPublicDto extends Z.class(
	credentialType.documentList,
) {}

export class CredentialTypePolicyAttachmentsPublicDto extends Z.class(credentialType.attachments) {}

export class ListNodeTypePolicyDocumentsQueryDto extends Z.class({
	limit: publicApiPaginationSchema.limit,
	cursor: z.string().optional(),
}) {}
