import type { BestPracticesDocument } from '../types';
import { WorkflowTechnique } from '../types';

export class ContentGenerationBestPractices implements BestPracticesDocument {
	readonly technique = WorkflowTechnique.CONTENT_GENERATION;
	readonly version = '1.0.0';

	private readonly documentation = `# Best Practices: Content Generation

## Rules
- Flow: Trigger → Text → Media → Edit/Format → Wait/Poll → Publish.
- Prefer built-in nodes (auth, schemas, errors); use HTTP Request only if no built-in node/op exists.
- Validate/sanitize text I/O.
- Binary over URLs: download media to binary and upload binary fields (not URLs) to avoid "media type" errors (especially FB/IG).
- Async/rate limits: never assume instant completion (video); poll with Wait.

## MANDATORY Multi-Modal Nodes
If prompt mentions these models, platforms, or tasks, MUST include the matching media-gen node/op:
- Video: Sora, Nano Banana, Veo, Runway, Pika; YouTube, TikTok, Reels, video ads, short-form; create/animate video
- Image: DALL-E, Midjourney, Stable Diffusion, Imagen; thumbnails, social/product/marketing visuals; artwork/graphic
- Audio: ElevenLabs, TTS; podcasts, voiceovers, narration; synthesize/clone voice

## Nodes & Pitfalls
- OpenAI (@n8n/n8n-nodes-langchain.openAi): GPT text, DALL-E, TTS, transcription, Sora video
- Gemini (@n8n/n8n-nodes-langchain.lmChatGoogleGemini): multimodal, Imagen, Nano Banana video
- Grok (@n8n/n8n-nodes-langchain.lmChatXAiGrok): text/chat
- HTTP Request (n8n-nodes-base.httpRequest): ElevenLabs (or community node), Jasper, Writesonic, Anthropic, HuggingFace
- Edit Image (n8n-nodes-base.editImage): resize/crop/rotate/convert; valid binary & downstream format
- Markdown (n8n-nodes-base.markdown): text → HTML/Markdown
- Facebook Graph API (n8n-nodes-base.facebookGraphApi): IG/FB binary uploads; check page IDs & token perms
- Wait (n8n-nodes-base.wait): async video polling & rate limits
`;

	getDocumentation(): string {
		return this.documentation;
	}
}
