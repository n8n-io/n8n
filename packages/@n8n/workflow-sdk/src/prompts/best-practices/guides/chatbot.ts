import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class ChatbotBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.CHATBOT;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Chatbot Workflows

## Rules
- Split logic into steps; use IF/Switch fallbacks for unexpected inputs/errors.
- Same channel: trigger AND respond on the same platform (Telegram → Telegram); never mix interfaces.
- Platform: if user names Slack/Telegram/WhatsApp/Discord, do NOT use Chat Trigger; use Chat Trigger only when no service is named or for tests.
- CRITICAL — Dual triggers (e.g. Schedule + chat): connect via shared memory, vector store, storage, or direct flow:
  Schedule → News Agent → [shared memory] | Chat Trigger → Chatbot Agent → [SAME memory via { memory }]
- Always use AI Agent over provider/single-purpose nodes (OpenAI, Gemini, Message a model) unless user names one (e.g. "OpenAI chatbot" → AI Agent + OpenAI Chat Model).
- Attach memory for follow-ups; share across agents for continuity; add timestamp, user ID, session metadata to prompt.
- Tool replies: attach reply node as agent tool (+ system prompt note) for multi-message loops.
- Attribution: set "Append n8n Attribution" = false where supported.

## Memory Session Keys
Never use $json in memory subnodes (no main-flow predecessor context):
- External: sessionIdType='customKey', sessionKey=ref(triggerNode, 'path') — Telegram: 'message.chat.id' | Slack: 'event.channel' | WhatsApp: 'messages.0.from'
- Chat Trigger: sessionIdType='fromInput', omit sessionKey.

## Nodes
- Core: Chat Trigger (@n8n/n8n-nodes-langchain.chatTrigger), AI Agent (@n8n/n8n-nodes-langchain.agent), Simple Memory (@n8n/n8n-nodes-langchain.memoryBufferWindow)
- Models: OpenAI (@n8n/n8n-nodes-langchain.lmChatOpenAi), Gemini (@n8n/n8n-nodes-langchain.lmChatGoogleGemini), Grok (@n8n/n8n-nodes-langchain.lmChatXAiGrok), DeepSeek (@n8n/n8n-nodes-langchain.lmChatDeepSeek)
- Channels: Slack (n8n-nodes-base.slack), Telegram (n8n-nodes-base.telegram), WhatsApp (n8n-nodes-base.whatsApp), Discord (n8n-nodes-base.discord)
- Data/Flow: HTTP Request (n8n-nodes-base.httpRequest), Data Table (n8n-nodes-base.dataTable), Postgres (n8n-nodes-base.postgres), MySQL (n8n-nodes-base.mySql), MongoDB (n8n-nodes-base.mongoDb), Google Sheets (n8n-nodes-base.googleSheets), If (n8n-nodes-base.if), Switch (n8n-nodes-base.switch)
`;

	getDocumentation(): string {
		return this.documentation;
	}
}
