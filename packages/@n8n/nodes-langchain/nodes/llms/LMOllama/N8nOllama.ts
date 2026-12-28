import { Ollama, type OllamaInput } from '@langchain/ollama';

/**
 * Keeps the thinking of the model out of the generated text.
 *
 * Unless `think` is `false`, `Ollama` puts the `thinking` and the `response` that the API
 * returns separately into one text, without a separator. So the base class always gets
 * `false`, and only the request to the API has the value that the user set.
 */
export class N8nOllama extends Ollama {
	private readonly requestedThink: OllamaInput['think'];

	constructor(fields?: OllamaInput) {
		super(fields);
		this.requestedThink = fields?.think;
		this.think = false;
	}

	override invocationParams(options?: this['ParsedCallOptions']) {
		return { ...super.invocationParams(options), think: this.requestedThink };
	}
}
