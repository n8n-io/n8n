/**
 * Data attributes that `AgentHeldActionsTray.vue` sets on its parts. Focus moves between them
 * after a run, because the button that opened the confirm dialog is gone when the dialog closes.
 */
const HELD_ACTIONS_FOCUS_ATTRS = {
	tray: 'data-held-actions-reply',
	card: 'data-held-action-id',
	runOne: 'data-held-action-run',
	runAll: 'data-held-actions-run-all',
	toggle: 'data-held-actions-toggle',
} as const;

function isFocusable(element: Element | null | undefined): element is HTMLElement {
	return element instanceof HTMLElement && !element.hasAttribute('disabled');
}

/**
 * Where focus goes after a run of held actions: the run button of the next card that is still on
 * hold, then the run-all button of the footer, then the tray toggle.
 */
export function findFocusAfterHeldRun(
	root: ParentNode,
	replyId: string,
	actionIds: readonly string[],
): HTMLElement | undefined {
	const tray = Array.from(root.querySelectorAll(`[${HELD_ACTIONS_FOCUS_ATTRS.tray}]`)).find(
		(element) => element.getAttribute(HELD_ACTIONS_FOCUS_ATTRS.tray) === replyId,
	);
	if (!tray) return undefined;

	const cards = Array.from(tray.querySelectorAll(`[${HELD_ACTIONS_FOCUS_ATTRS.card}]`));
	const ranIndexes = cards
		.map((card, index) =>
			actionIds.includes(card.getAttribute(HELD_ACTIONS_FOCUS_ATTRS.card) ?? '') ? index : -1,
		)
		.filter((index) => index >= 0);
	const start = ranIndexes.length > 0 ? Math.max(...ranIndexes) + 1 : 0;
	for (const card of cards.slice(start)) {
		const runOne = card.querySelector(`[${HELD_ACTIONS_FOCUS_ATTRS.runOne}]`);
		if (isFocusable(runOne)) return runOne;
	}

	const runAll = tray.querySelector(`[${HELD_ACTIONS_FOCUS_ATTRS.runAll}]`);
	if (isFocusable(runAll)) return runAll;

	const toggle = tray.querySelector(`[${HELD_ACTIONS_FOCUS_ATTRS.toggle}]`);
	return isFocusable(toggle) ? toggle : undefined;
}
