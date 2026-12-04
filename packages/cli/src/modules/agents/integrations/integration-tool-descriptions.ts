import { MAX_FILE_MESSAGES_PER_SEND, type FileUploadLimits } from './agent-chat-integration';
import { MAX_BATCH_OPERATIONS } from './integration-tool-schema';
import type { IntegrationToolConnectionDescriptor } from './integration-tool-types';

/** Keep channel capabilities visible when the action schema is deferred. */
export function buildChannelToolInstruction(
	descriptor: IntegrationToolConnectionDescriptor,
): string {
	return [
		`You can use the ${descriptor.integration.type} channel through ${descriptor.contextToolName} and ${descriptor.actionToolName}. Search your tools for these names to read the available channel operations before you decide that an operation is unavailable.`,
		...(descriptor.supportedComponents?.length
			? [
					`This channel supports rich messages with these card components: ${descriptor.supportedComponents.join(', ')}. Use message.card in the channel actions for rich content. Read ${descriptor.actionToolName} for the card format, supported destinations, and how interactive responses are handled.`,
				]
			: []),
	].join('\n');
}

export function buildContextToolDescription(
	descriptor: IntegrationToolConnectionDescriptor,
): string {
	return [
		`Read context from the ${descriptor.integration.type} integration connection.`,
		`Available queries: ${descriptor.contextQueries.join(', ')}.`,
		...(descriptor.contextToolGuidance ?? []),
		'Query inputs:',
		...descriptor.contextToolDefinitions.map((definition) => `- ${definition.description}`),
		`Batch form: pass queries as an array of up to ${MAX_BATCH_OPERATIONS} { query, input } objects to fetch multiple pieces of context in one tool call.`,
		'Use this tool for read-only lookup before choosing an action target.',
	].join('\n\n');
}

export function buildActionToolDescription(
	descriptor: IntegrationToolConnectionDescriptor,
): string {
	const supportsCards = (descriptor.supportedComponents?.length ?? 0) > 0;
	return [
		`Take actions in the ${descriptor.integration.type} integration connection.`,
		`Available actions: ${descriptor.actions.join(', ')}.`,
		...(descriptor.actionToolGuidance ?? []),
		'Action inputs:',
		...descriptor.actionToolDefinitions.map((definition) => `- ${definition.description}`),
		`Batch form: pass actions as an array of up to ${MAX_BATCH_OPERATIONS} { action, input } objects. Batch actions run sequentially and cannot include cards that wait for a user response.`,
		'respond uses the latest message context for this integration connection.',
		'Never state that an action has been performed before its tool call returns. Before calling an action, describe what you intend to do, not a completed outcome. Only report an action as done after the tool returns ok. If a tool fails, report the failure honestly.',
		supportsCards
			? 'If this turn was triggered by an inbound chat message, your final reply text is posted to that conversation automatically — do not duplicate it with a text-only respond. Call respond only with message.card, or after switching to a different target.'
			: 'If this turn was triggered by an inbound chat message, your final reply text is posted to that conversation automatically. Do not duplicate it with respond. Use respond only after switching to a different target.',
		...(descriptor.actions.includes('do_not_respond')
			? [
					'Always reply to direct messages and direct mentions. For messages in subscribed group channels or threads where you have nothing useful to add, or when explicitly asked not to reply, call do_not_respond as your final action and end the turn without writing any text.',
				]
			: []),
		...(supportsCards
			? [
					'Use message.card for cards, images, key-value summaries, and feedback requests. Include components such as section, fields, table, image, divider, button, select, or radio_select.',
					'For fields components, use { type: "fields", fields: [{ label: "Account", value: "Acme" }] }. The key items is also accepted as a fields alias.',
					'For table components, use { type: "table", headers: ["Flag", "Rollout"], rows: [["agent_cards", "10%"]] }. Every row needs one cell for each header, and every cell is a string.',
					...(descriptor.supportedComponents?.includes('table')
						? [
								'As an alternative to message.card, use message.spec for a display-only json-render spec: { root: "card", elements: { card: { type: "Card", props: { title: "Flags" }, children: ["table"] }, table: { type: "Table", props: { headers: ["Flag", "Rollout"], rows: [["agent_cards", "10%"]] }, children: [] } } }. The root element must be a Card. Use Text, Fields with Field, Table, Divider, and Image elements. Never set message.card and message.spec together. A spec has no interactive components, so use message.card for buttons and selects.',
							]
						: []),
					'For button components, use { type: "button", label: "Approve", value: "approve" }. If label is omitted, text is used as the button label.',
					'For radio-style choices, use { type: "radio_select", label: "Next step", options: [{ label: "Approve", value: "approve" }] }.',
					'Use only the generic shape: message.text plus optional message.card. Do not provide platform-native component payloads, formatted text objects, or attachments; rendering is handled internally.',
					...(descriptor.actions.includes('send_channel_message')
						? [
								'To send a card to another channel, use send_channel_message with input.channelId and input.message.card. The card is not limited to the current conversation.',
							]
						: []),
					...buildGenericCardGuidance(),
					'Interactive message.card components (button, select, or radio_select) send the message first, then suspend this action until the user responds.',
					'Display-only message.card components without buttons/selects render the card and let the agent continue immediately.',
				]
			: ['This channel supports text messages. Do not send rich cards.']),
	].join('\n\n');
}

/**
 * A platform that streams the reply posts the queued files after it, so the reply text is not their message.
 * `maxStoredFileBytes` is the largest file that n8n stores, so no file is larger than it.
 */
export function buildFileUploadGuidance(
	limits: FileUploadLimits,
	streamsReply: boolean,
	maxStoredFileBytes: number,
): string {
	const maxFileBytes = Math.min(limits.maxFileBytes, maxStoredFileBytes);
	const maxMegabytes = Math.floor(maxFileBytes / (1024 * 1024));
	const sendLimit = `Send up to ${limits.maxFiles * MAX_FILE_MESSAGES_PER_SEND} files of up to ${maxMegabytes} MB each with one action.`;
	if (streamsReply) {
		return `To send files, add input.fileIds to respond, send_dm or send_channel_message. Use fileIds from tool results or user uploads. In the conversation that you reply to, respond with fileIds posts nothing at once: the files are posted after your final reply as their own message. Other sends post message.text with the files. You can mix file types. The platform can send the files as more than one message. For the other sends, the text goes with the first.${captionGuidance(limits.maxCaptionLength)} ${sendLimit}`;
	}
	return `To send files, add input.fileIds to respond, send_dm or send_channel_message. Use fileIds from tool results or user uploads. In the conversation that you reply to, respond with fileIds posts nothing at once: the files go with your final reply, and your reply text is their message. Other sends post message.text with the files. You can mix file types. The platform can send the files as more than one message, and the text goes with the first.${captionGuidance(limits.maxCaptionLength)} ${sendLimit}`;
}

function captionGuidance(maxCaptionLength: number | undefined): string {
	if (maxCaptionLength === undefined) return '';
	return ` Text longer than ${maxCaptionLength} characters goes as its own message before the files.`;
}

function buildGenericCardGuidance(): string[] {
	return [
		'Generic card examples:',
		[
			'Radio choice card:',
			'```json',
			JSON.stringify(
				{
					action: 'respond',
					input: {
						message: {
							text: 'Acme Executive Briefing — Next Steps',
							card: {
								title: 'Acme Corporation — Executive Briefing Next Steps',
								components: [
									{
										type: 'section',
										text: '30X Expansion Briefing ($3.75M) — Internal owner: Paul G | Briefing contact: Mike D\n\nWhat should happen next?',
									},
									{ type: 'divider' },
									{
										type: 'radio_select',
										id: 'next_step_selection',
										label: 'Next step',
										options: [
											{
												label: 'Schedule exec briefing prep call with Paul G',
												value: 'schedule_prep_call',
											},
											{
												label: 'Draft briefing agenda doc for Mike D',
												value: 'draft_briefing_doc',
											},
										],
									},
								],
							},
						},
					},
				},
				null,
				2,
			),
			'```',
		].join('\n'),
		[
			'Button card:',
			'```json',
			JSON.stringify(
				{
					action: 'respond',
					input: {
						message: {
							text: 'Approve or revise the briefing draft',
							card: {
								components: [
									{ type: 'section', text: 'Review the briefing draft.' },
									{ type: 'button', label: 'Approve', value: 'approve', style: 'primary' },
									{ type: 'button', label: 'Revise', value: 'revise', style: 'default' },
								],
							},
						},
					},
				},
				null,
				2,
			),
			'```',
		].join('\n'),
		'Never send message.blocks, components of type actions, elements arrays, action_id, radio_buttons, or formatted text objects such as { type: "plain_text", text: "..." } or { type: "mrkdwn", text: "..." }.',
	];
}
