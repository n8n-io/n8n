import { useI18n, type BaseTextKey } from '@n8n/i18n';

import type {
	EngineCompatibilityReason,
	EngineCompatibilityReasonCode,
	EngineCompatibilityReasonKind,
} from './engineV2Check';

/** The editor's text for a reason and an optional fix. */
interface ReasonKeys {
	reason: BaseTextKey;
	fix?: BaseTextKey;
	/** The name that both texts put in `{setting}`. */
	setting?: BaseTextKey;
}

/** Codes with more than one meaning have separate keys for each kind. */
type ReasonText = ReasonKeys | Partial<Record<EngineCompatibilityReasonKind, ReasonKeys>>;

const UNSUPPORTED_NODE: ReasonKeys = {
	reason: 'engineV2Compatibility.reason.unsupportedNode',
	fix: 'engineV2Compatibility.fix.removeNode',
};

/** A node setting that engine v2 can't run yet. The texts use its name from the node settings. */
function unsupportedNodeSetting(setting: BaseTextKey): ReasonKeys {
	return {
		reason: 'engineV2Compatibility.reason.nodeSetting',
		fix: 'engineV2Compatibility.fix.nodeSetting',
		setting,
	};
}

/**
 * A setting on a sub-node that engine v2 can't run yet. The node settings hide
 * these settings on tools and chat models, so the user can't turn them off there.
 */
function unsupportedSubNodeSetting(setting: BaseTextKey): ReasonKeys {
	return {
		reason: 'engineV2Compatibility.reason.nodeSetting',
		fix: 'engineV2Compatibility.fix.subNodeSetting',
		setting,
	};
}

/** Translate every known code. The checker only supplies counts and other node names in English prose. */
const REASON_TEXT_KEYS: Record<EngineCompatibilityReasonCode, ReasonText> = {
	REDACTION_POLICY: {
		reason: 'engineV2Compatibility.reason.redactionPolicy',
		fix: 'engineV2Compatibility.fix.redactionPolicy',
	},
	END_USER_CREDENTIALS: {
		reason: 'engineV2Compatibility.reason.endUserCredentials',
		fix: 'engineV2Compatibility.fix.endUserCredentials',
	},
	TRIGGER_EXTERNAL_IDENTITY: {
		reason: 'engineV2Compatibility.reason.triggerExternalIdentity',
		fix: 'engineV2Compatibility.fix.temporary',
	},

	AI_NODE: {
		reason: 'engineV2Compatibility.reason.aiNode',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	AI_AGENT_VERSION: {
		reason: 'engineV2Compatibility.reason.aiAgentVersion',
		fix: 'engineV2Compatibility.fix.aiAgentVersion',
	},
	AI_MEMORY_NODE: {
		reason: 'engineV2Compatibility.reason.aiMemoryNode',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	AI_OUTPUT_PARSER: {
		reason: 'engineV2Compatibility.reason.aiOutputParser',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	AI_TOOL_NOT_SUPPORTED: {
		reason: 'engineV2Compatibility.reason.aiToolNotSupported',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	AI_WORKFLOW_TOOL: {
		reason: 'engineV2Compatibility.reason.aiWorkflowTool',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	AI_TOOL_ERROR_SETTING: {
		reason: 'engineV2Compatibility.reason.aiToolErrorSetting',
		fix: 'engineV2Compatibility.fix.subNodeSetting',
	},
	SUB_NODE_EXECUTE_ONCE: unsupportedSubNodeSetting('nodeSettings.executeOnce.displayName'),
	SUB_NODE_RETRY_ON_FAIL: unsupportedSubNodeSetting('nodeSettings.retryOnFail.displayName'),
	SUB_NODE_INVALID: {
		reason: 'engineV2Compatibility.reason.subNodeInvalid',
		fix: 'engineV2Compatibility.fix.subNodeInvalid',
	},
	COMMUNITY_NODE: {
		reason: 'engineV2Compatibility.reason.communityNode',
		fix: 'engineV2Compatibility.fix.removeNode',
	},
	CHAT_NODE: UNSUPPORTED_NODE,
	EVALUATION_NODE: UNSUPPORTED_NODE,
	EXECUTION_DATA_NODE: UNSUPPORTED_NODE,
	FORM_NODE: UNSUPPORTED_NODE,
	MCP_SERVER_TRIGGER: UNSUPPORTED_NODE,
	MESSAGE_AN_AGENT_NODE: UNSUPPORTED_NODE,
	MICROSOFT_AGENT365_TRIGGER: UNSUPPORTED_NODE,
	TIME_SAVED_NODE: UNSUPPORTED_NODE,
	TRIGGER_WAITS_FOR_RUN: UNSUPPORTED_NODE,

	CONTINUE_ERROR_OUTPUT: {
		reason: 'engineV2Compatibility.reason.continueErrorOutput',
		fix: 'engineV2Compatibility.fix.continueErrorOutput',
	},
	RETRY_ON_FAIL_WITH_CONTINUE: {
		reason: 'engineV2Compatibility.reason.retryOnFailWithContinue',
		fix: 'engineV2Compatibility.fix.retryOnFailWithContinue',
	},
	MERGE_CHOOSE_BRANCH: {
		reason: 'engineV2Compatibility.reason.mergeChooseBranch',
		fix: 'engineV2Compatibility.fix.mergeChooseBranch',
	},
	MERGE_MODE_EXPRESSION: {
		reason: 'engineV2Compatibility.reason.mergeModeExpression',
		fix: 'engineV2Compatibility.fix.mergeModeExpression',
	},
	SPLIT_IN_BATCHES_VERSION: { reason: 'engineV2Compatibility.reason.splitInBatchesVersion' },
	SPLIT_IN_BATCHES_ALWAYS_OUTPUT_DATA: unsupportedNodeSetting(
		'nodeSettings.alwaysOutputData.displayName',
	),
	SPLIT_IN_BATCHES_EXECUTE_ONCE: unsupportedNodeSetting('nodeSettings.executeOnce.displayName'),
	SPLIT_IN_BATCHES_RETRY_ON_FAIL: unsupportedNodeSetting('nodeSettings.retryOnFail.displayName'),
	SPLIT_IN_BATCHES_OPTIONS_EXPRESSION: {
		reason: 'engineV2Compatibility.reason.splitInBatchesOptionsExpression',
		fix: 'engineV2Compatibility.fix.splitInBatchesOptionsExpression',
	},
	SPLIT_IN_BATCHES_RESET: {
		reason: 'engineV2Compatibility.reason.splitInBatchesReset',
		fix: 'engineV2Compatibility.fix.splitInBatchesReset',
	},
	SPLIT_IN_BATCHES_BATCH_SIZE: {
		permanent: {
			reason: 'engineV2Compatibility.reason.splitInBatchesBatchSize.expression',
			fix: 'engineV2Compatibility.fix.splitInBatchesBatchSize.expression',
		},
		invalid: {
			reason: 'engineV2Compatibility.reason.splitInBatchesBatchSize.invalid',
			fix: 'engineV2Compatibility.fix.splitInBatchesBatchSize.invalid',
		},
	},
	NON_MAIN_CONNECTION: { reason: 'engineV2Compatibility.reason.nonMainConnection' },
	SUB_WORKFLOW_FOR_EACH_ITEM: {
		reason: 'engineV2Compatibility.reason.subWorkflowForEachItem',
		fix: 'engineV2Compatibility.fix.subWorkflowForEachItem',
	},
	SUB_WORKFLOW_NOT_IN_DATABASE: {
		reason: 'engineV2Compatibility.reason.subWorkflowNotInDatabase',
		fix: 'engineV2Compatibility.fix.subWorkflowNotInDatabase',
	},

	CYCLE_WITHOUT_SPLIT_IN_BATCHES: {
		reason: 'engineV2Compatibility.reason.cycleWithoutSplitInBatches',
		fix: 'engineV2Compatibility.fix.cycleWithoutSplitInBatches',
	},
	LOOP_ENTERED_MID_BODY: {
		reason: 'engineV2Compatibility.reason.loopEnteredMidBody',
		fix: 'engineV2Compatibility.fix.loopEnteredMidBody',
	},
	LOOP_MULTIPLE_ENTRIES: { reason: 'engineV2Compatibility.reason.loopMultipleEntries' },
	LOOP_MULTIPLE_RETURNS: { reason: 'engineV2Compatibility.reason.loopMultipleReturns' },
	NESTED_LOOP: { reason: 'engineV2Compatibility.reason.nestedLoop' },
	LOOP_EXITS_MID_BODY: { reason: 'engineV2Compatibility.reason.loopExitsMidBody' },
	INPUT_SLOT_CONVERGENCE: {
		reason: 'engineV2Compatibility.reason.inputSlotConvergence',
		fix: 'engineV2Compatibility.fix.inputSlotConvergence',
	},
	NODE_REACHED_ONLY_THROUGH_DISABLED_NODE: {
		reason: 'engineV2Compatibility.reason.nodeReachedOnlyThroughDisabledNode',
		fix: 'engineV2Compatibility.fix.nodeReachedOnlyThroughDisabledNode',
	},
	LOOP_DONE_OUTPUT_FEEDS_BODY: {
		reason: 'engineV2Compatibility.reason.loopDoneOutputFeedsBody',
		fix: 'engineV2Compatibility.fix.loopDoneOutputFeedsBody',
	},
	LOOP_INPUT_NOT_FIRST: {
		reason: 'engineV2Compatibility.reason.loopInputNotFirst',
		fix: 'engineV2Compatibility.fix.loopInputNotFirst',
	},
	LOOP_OUTPUT_NOT_DONE_OR_LOOP: {
		reason: 'engineV2Compatibility.reason.loopOutputNotDoneOrLoop',
		fix: 'engineV2Compatibility.fix.loopOutputNotDoneOrLoop',
	},
	LOOP_WITHOUT_RETURN: {
		reason: 'engineV2Compatibility.reason.loopWithoutReturn',
		fix: 'engineV2Compatibility.fix.loopWithoutReturn',
	},
};

function textKeys({ code, kind }: EngineCompatibilityReason): ReasonKeys | undefined {
	const text = REASON_TEXT_KEYS[code];
	if (!text) return undefined;
	return 'reason' in text ? text : text[kind];
}

type Finding = {
	severity: EngineCompatibilityReason['severity'];
	text: string;
	fix?: string;
};

/** Use the package message only for a code or kind the editor does not know. */
function describeCompatibilityReason(reason: EngineCompatibilityReason): Finding {
	const keys = textKeys(reason);
	if (!keys) return { severity: reason.severity, text: reason.message };

	const i18n = useI18n();
	const options = keys.setting
		? { interpolate: { setting: i18n.baseText(keys.setting) } }
		: undefined;
	return {
		severity: reason.severity,
		text: i18n.baseText(keys.reason, options),
		fix: keys.fix ? i18n.baseText(keys.fix, options) : undefined,
	};
}

/** Different inputs on one node can produce the same translated finding. */
export function describeCompatibilityReasons(reasons: EngineCompatibilityReason[]): Finding[] {
	const seen = new Set<string>();
	return reasons.map(describeCompatibilityReason).filter(({ severity, text, fix }) => {
		const key = JSON.stringify([severity, text, fix]);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}
