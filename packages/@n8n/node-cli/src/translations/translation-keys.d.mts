import type { ICredentialType, INodeTypeDescription } from 'n8n-workflow';

/** A key with different English texts in different places that no specific key can separate. */
export type TranslationConflict = { key: string; englishTexts: string[] };

export type NodeTranslationContent = {
	header: Record<string, string>;
	nodeView: Record<string, string>;
};

export type CredentialTranslationContent = Record<string, string>;

export function buildNodeTranslationFile(versions: INodeTypeDescription[]): {
	content: NodeTranslationContent;
	conflicts: TranslationConflict[];
};

export function buildCredentialTranslationFile(credential: ICredentialType): {
	content: CredentialTranslationContent;
	conflicts: TranslationConflict[];
};
