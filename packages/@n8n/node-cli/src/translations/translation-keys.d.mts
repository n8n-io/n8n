import type { ICredentialType, INodeTypeDescription } from 'n8n-workflow';

/** A key that has more than one English text and no key can keep the texts apart. */
export type TranslationConflict = { key: string; englishTexts: string[] };

export type NodeTranslationContent = {
	header: Record<string, string>;
	nodeView: Record<string, string>;
};

export type CredentialTranslationContent = Record<string, string>;

/** Builds the English file of one node from the descriptions of all its versions. */
export function buildNodeTranslationFile(versions: INodeTypeDescription[]): {
	content: NodeTranslationContent;
	conflicts: TranslationConflict[];
};

/** Builds the English file of one credential type. */
export function buildCredentialTranslationFile(credential: ICredentialType): {
	content: CredentialTranslationContent;
	conflicts: TranslationConflict[];
};
