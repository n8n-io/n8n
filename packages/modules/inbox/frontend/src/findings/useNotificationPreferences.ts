/**
 * DESIGN PREVIEW ONLY. The notification preferences of the viewer, shared by the Notifications
 * dialog and the "in Slack" row of an item. They stay in this browser. Nothing is sent.
 */
import { ref, watch } from 'vue';

import {
	loadPreferences,
	savePreferences,
	type InboxFinding,
	type NotificationPreferences,
	type SlackRule,
	type SlackRuleKind,
	type SlackRuleScope,
} from './inboxFindings';

// Module state, so the dialog and the detail pane show the same rules.
const preferences = ref<NotificationPreferences>(loadPreferences());
watch(preferences, savePreferences, { deep: true });

export function isSlackRuleKind(kind: InboxFinding['kind']): kind is SlackRuleKind {
	return kind === 'fix' || kind === 'improvement' || kind === 'spend';
}

/** The rule that one scope of an item makes. */
function ruleFor(finding: InboxFinding, kind: SlackRuleKind, scope: SlackRuleScope): SlackRule {
	if (scope === 'source' && finding.source) {
		return {
			id: `${kind}:source:${finding.source.id}`,
			kind,
			scope,
			name: finding.source.name,
			targetId: finding.source.id,
			sourceType: finding.source.type,
		};
	}
	if (scope === 'project') {
		return {
			id: `${kind}:project:${finding.projectId}`,
			kind,
			scope,
			name: finding.projectName,
			targetId: finding.projectId,
		};
	}
	return { id: `${kind}:all`, kind, scope: 'all' };
}

export function useNotificationPreferences() {
	/** The rule that already covers this item, from its narrowest scope. */
	function ruleOf(finding: InboxFinding): SlackRule | undefined {
		if (!isSlackRuleKind(finding.kind)) return undefined;
		const kind = finding.kind;
		const ids = (['source', 'project', 'all'] as const).map(
			(scope) => ruleFor(finding, kind, scope).id,
		);
		return preferences.value.slackRules.find((rule) => ids.includes(rule.id));
	}

	/** Saves one scope for this item. It replaces the rule that this item had. */
	function setRule(finding: InboxFinding, scope: SlackRuleScope) {
		if (!isSlackRuleKind(finding.kind)) return;
		const previous = ruleOf(finding);
		const next = ruleFor(finding, finding.kind, scope);
		preferences.value.slackRules = [
			...preferences.value.slackRules.filter(
				(rule) => rule.id !== previous?.id && rule.id !== next.id,
			),
			next,
		];
	}

	function removeRule(id: string) {
		preferences.value.slackRules = preferences.value.slackRules.filter((rule) => rule.id !== id);
	}

	return { preferences, ruleOf, setRule, removeRule };
}
