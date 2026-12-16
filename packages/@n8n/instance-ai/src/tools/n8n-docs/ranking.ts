import { getDocsUrlCandidates, type N8nDocsRegistryEntry } from './registry';
import type { N8nDocsLookupInput, N8nDocsSearchInput } from './schemas';

const CREDENTIAL_SETUP_DOC_PATH = '/build/understand-workflows/create-and-edit-credentials.md';
const MEANINGFUL_TOKEN_WEIGHT = 2;

const STOPWORDS = new Set([
	'an',
	'and',
	'are',
	'as',
	'at',
	'be',
	'by',
	'can',
	'do',
	'does',
	'for',
	'from',
	'get',
	'has',
	'have',
	'how',
	'if',
	'in',
	'into',
	'is',
	'it',
	'its',
	'my',
	'no',
	'not',
	'of',
	'on',
	'or',
	'per',
	'so',
	'that',
	'the',
	'their',
	'them',
	'then',
	'there',
	'these',
	'they',
	'this',
	'those',
	'to',
	'up',
	'use',
	'used',
	'using',
	'via',
	'vs',
	'was',
	'we',
	'what',
	'when',
	'where',
	'which',
	'who',
	'why',
	'will',
	'with',
	'you',
	'your',
]);

// Generic n8n/docs words that should not produce a match on their own when the
// input also carries specific subject tokens (e.g. "ssh", "webhook", "docker").
const GENERIC_DOCS_TOKENS = new Set([
	'api',
	'app',
	'auth',
	'authentication',
	'base',
	'builtin',
	'config',
	'configuration',
	'configure',
	'create',
	'credential',
	'credentials',
	'doc',
	'docs',
	'documentation',
	'edit',
	'guide',
	'help',
	'integration',
	'integrations',
	'key',
	'keys',
	'manage',
	'md',
	'n8n',
	'node',
	'nodes',
	'operation',
	'operations',
	'option',
	'options',
	'overview',
	'page',
	'pages',
	'parameter',
	'parameters',
	'secret',
	'secrets',
	'set',
	'setting',
	'settings',
	'setup',
	'token',
	'tokens',
	'trigger',
	'triggers',
	'url',
	'workflow',
	'workflows',
]);

type LookupLikeInput = Pick<
	N8nDocsLookupInput | N8nDocsSearchInput,
	'query' | 'credentialDisplayName' | 'credentialType' | 'documentationUrl' | 'nodeType'
>;

type RankInput = Pick<
	N8nDocsLookupInput | N8nDocsSearchInput,
	'query' | 'intent' | 'credentialType' | 'credentialDisplayName' | 'documentationUrl' | 'nodeType'
>;

export interface N8nDocsMatch extends N8nDocsRegistryEntry {
	score: number;
	reason: string;
}

type TokenWeights = ReadonlyMap<string, number>;

interface ExtractedInputTokens {
	queryTokens: string[];
	credentialTokens: string[];
	allTokens: string[];
	specificTokens: string[];
	normalizedQuery: string;
	normalizedNodeType: string | undefined;
	documentationUrlCandidates: ReadonlySet<string> | undefined;
}

function normalizeTokenSource(value: string): string {
	return value
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
		.replace(/oauth\s*2/gi, 'oauth2')
		.toLowerCase();
}

function tokenize(...values: Array<string | undefined>): string[] {
	const seen = new Set<string>();
	const tokens: string[] = [];
	const addToken = (token: string) => {
		if (token.length < 2 || STOPWORDS.has(token) || seen.has(token)) return;
		seen.add(token);
		tokens.push(token);
	};

	for (const value of values) {
		if (!value) continue;
		for (const token of normalizeTokenSource(value).match(/[a-z0-9]+/g) ?? []) {
			addToken(token);

			const versionedToken = /^([a-z]+)[0-9]+$/.exec(token);
			if (versionedToken) addToken(versionedToken[1]);
		}
		for (const rawWord of value.match(/[a-zA-Z0-9]+/g) ?? []) {
			const lower = rawWord.toLowerCase();
			addToken(lower);

			const versionedToken = /^([a-z]+)[0-9]+$/.exec(lower);
			if (versionedToken) addToken(versionedToken[1]);
		}
	}
	return tokens;
}

function extractNodeName(nodeType: string | undefined): string | undefined {
	if (!nodeType) return undefined;
	const trimmed = nodeType.trim();
	if (!trimmed) return undefined;
	const lastDot = trimmed.lastIndexOf('.');
	return lastDot >= 0 ? trimmed.slice(lastDot + 1) : trimmed;
}

function normalizeNodeTypeForPath(nodeType: string | undefined): string | undefined {
	if (!nodeType) return undefined;
	const normalized = nodeType
		.trim()
		.replace(/^@[^/]+\//, '')
		.toLowerCase();
	return normalized.length > 0 ? normalized : undefined;
}

function isExactNodeTypePathMatch(
	entry: N8nDocsRegistryEntry,
	normalizedNodeType: string,
): boolean {
	const path = entry.path.toLowerCase();
	const basename = path.slice(path.lastIndexOf('/') + 1);
	return basename === `${normalizedNodeType}.md` || basename === normalizedNodeType;
}

function extractUrlSlug(rawUrl: string | undefined): string | undefined {
	if (!rawUrl) return undefined;
	try {
		const parsed = new URL(rawUrl);
		const segment = parsed.pathname
			.split('/')
			.filter((part) => part.length > 0)
			.at(-1);
		if (!segment) return undefined;
		return extractNodeName(segment.replace(/\.md$/i, ''));
	} catch {
		return undefined;
	}
}

function extractInputTokens(input: RankInput): ExtractedInputTokens {
	const queryTokens = tokenize(input.query);
	const credentialTokens = tokenize(input.credentialType, input.credentialDisplayName);
	const nodeTokens = tokenize(extractNodeName(input.nodeType));
	const fallbackUrlTokens =
		queryTokens.length === 0 && credentialTokens.length === 0 && nodeTokens.length === 0
			? tokenize(extractUrlSlug(input.documentationUrl))
			: [];
	const allTokens = [
		...new Set([...queryTokens, ...credentialTokens, ...nodeTokens, ...fallbackUrlTokens]),
	];
	const specificTokens = allTokens.filter((token) => !GENERIC_DOCS_TOKENS.has(token));

	return {
		queryTokens,
		credentialTokens,
		allTokens,
		specificTokens,
		normalizedQuery: normalizeTokenSource(input.query ?? '').trim(),
		normalizedNodeType: normalizeNodeTypeForPath(input.nodeType),
		documentationUrlCandidates: input.documentationUrl
			? new Set(getDocsUrlCandidates(input.documentationUrl))
			: undefined,
	};
}

function getTokenWeights(entries: N8nDocsRegistryEntry[]): TokenWeights {
	const documentFrequencies = new Map<string, number>();

	for (const entry of entries) {
		const tokens = new Set(tokenize(entry.title, entry.path));
		for (const token of tokens) {
			documentFrequencies.set(token, (documentFrequencies.get(token) ?? 0) + 1);
		}
	}

	const weights = new Map<string, number>();
	for (const [token, count] of documentFrequencies) {
		weights.set(token, Math.log((entries.length + 1) / (count + 1)) + 1);
	}

	return weights;
}

function getTokenWeight(tokenWeights: TokenWeights, token: string): number {
	return tokenWeights.get(token) ?? 1;
}

function getMatchedTokenWeight(
	entryTokens: ReadonlySet<string>,
	tokenWeights: TokenWeights,
	token: string,
): number | undefined {
	if (entryTokens.has(token)) return getTokenWeight(tokenWeights, token);
	if (token.length >= 4) {
		const plural = `${token}s`;
		if (entryTokens.has(plural)) return getTokenWeight(tokenWeights, plural);
		if (token.endsWith('s')) {
			const singular = token.slice(0, -1);
			if (entryTokens.has(singular)) return getTokenWeight(tokenWeights, singular);
		}
	}
	return undefined;
}

function includesAllTokens(
	entryTokens: ReadonlySet<string>,
	tokens: string[],
	tokenWeights: TokenWeights,
): boolean {
	return (
		tokens.length > 0 &&
		tokens.every((token) => getMatchedTokenWeight(entryTokens, tokenWeights, token) !== undefined)
	);
}

function hasMeaningfulTokenMatch(
	entryTokens: ReadonlySet<string>,
	tokens: string[],
	tokenWeights: TokenWeights,
): boolean {
	return tokens.some((token) => {
		const weight = getMatchedTokenWeight(entryTokens, tokenWeights, token);
		return weight !== undefined && weight >= MEANINGFUL_TOKEN_WEIGHT;
	});
}

function pathStartsWith(entry: N8nDocsRegistryEntry, prefix: string): boolean {
	return entry.path.startsWith(prefix);
}

function isCredentialSetupIntent(intent: string | undefined): boolean {
	return intent === 'credential-setup';
}

function isGeneralCredentialSetupDocs(entry: N8nDocsRegistryEntry): boolean {
	return entry.path === CREDENTIAL_SETUP_DOC_PATH;
}

export function getLookupQuery(input: LookupLikeInput): string {
	return (
		input.query ??
		input.credentialDisplayName ??
		input.credentialType ??
		input.nodeType ??
		input.documentationUrl ??
		''
	);
}

function scoreEntry(
	entry: N8nDocsRegistryEntry,
	input: RankInput,
	inputTokens: ExtractedInputTokens,
	tokenWeights: TokenWeights,
): N8nDocsMatch | undefined {
	const reasons: string[] = [];
	let score = 0;
	const isDocumentationUrlMatch = inputTokens.documentationUrlCandidates?.has(entry.url) ?? false;

	if (isDocumentationUrlMatch) {
		score += 500;
		reasons.push('documentation URL match');
	}

	const isNodeTypeMatch =
		inputTokens.normalizedNodeType !== undefined &&
		isExactNodeTypePathMatch(entry, inputTokens.normalizedNodeType);
	if (isNodeTypeMatch && !isCredentialSetupIntent(input.intent)) {
		score += 200;
		reasons.push('node type match');
	}

	const title = normalizeTokenSource(entry.title);
	const titleTokens = new Set(tokenize(entry.title));
	const pathTokens = new Set(tokenize(entry.path));
	const entryTokens = new Set([...titleTokens, ...pathTokens]);

	const isTitlePhraseMatch = Boolean(
		inputTokens.normalizedQuery && title.includes(inputTokens.normalizedQuery),
	);
	const hasSpecificTokenMatch =
		inputTokens.specificTokens.length === 0 ||
		inputTokens.specificTokens.some(
			(token) => getMatchedTokenWeight(entryTokens, tokenWeights, token) !== undefined,
		);
	const isGeneralCredentialCompanion =
		isCredentialSetupIntent(input.intent) && isGeneralCredentialSetupDocs(entry);

	if (
		!isDocumentationUrlMatch &&
		!isNodeTypeMatch &&
		!isTitlePhraseMatch &&
		!hasSpecificTokenMatch &&
		!isGeneralCredentialCompanion
	) {
		return undefined;
	}

	for (const token of inputTokens.allTokens) {
		const titleWeight = getMatchedTokenWeight(titleTokens, tokenWeights, token);
		if (titleWeight !== undefined) score += 12 * titleWeight;

		const pathWeight = getMatchedTokenWeight(pathTokens, tokenWeights, token);
		if (pathWeight !== undefined) score += 5 * pathWeight;
	}

	if (isTitlePhraseMatch) {
		score += 40;
		reasons.push('title phrase match');
	}

	if (
		inputTokens.queryTokens.length > 0 &&
		includesAllTokens(entryTokens, inputTokens.queryTokens, tokenWeights)
	) {
		score += 30;
		reasons.push('query token match');
	}

	if (
		inputTokens.credentialTokens.length > 0 &&
		includesAllTokens(entryTokens, inputTokens.credentialTokens, tokenWeights)
	) {
		score += 30;
		reasons.push('credential token match');
	}

	if (isCredentialSetupIntent(input.intent)) {
		const credentialMatchTokens =
			inputTokens.specificTokens.length > 0 ? inputTokens.specificTokens : inputTokens.allTokens;
		if (
			pathStartsWith(entry, '/integrations/builtin/credentials/') &&
			(isDocumentationUrlMatch ||
				hasMeaningfulTokenMatch(entryTokens, credentialMatchTokens, tokenWeights))
		) {
			score += 90;
			reasons.push('credential docs');
		}

		if (isGeneralCredentialSetupDocs(entry)) {
			score += 55;
			reasons.push('general credential setup docs');
		}

		if (pathStartsWith(entry, '/integrations/builtin/app-nodes/')) {
			score -= 25;
		}

		if (
			inputTokens.credentialTokens.includes('oauth') ||
			inputTokens.credentialTokens.includes('oauth2')
		) {
			if (titleTokens.has('oauth') || pathTokens.has('oauth')) {
				score += 45;
				reasons.push('OAuth docs');
			}
		}
	}

	if (
		!/release-notes|breaking-changes/.test(inputTokens.normalizedQuery) &&
		entry.path.includes('/release-notes/')
	) {
		score -= 30;
	}

	if (score <= 0) return undefined;

	return {
		...entry,
		score,
		reason: reasons.length > 0 ? reasons.join(', ') : 'text match',
	};
}

export function rankN8nDocsEntries(
	entries: N8nDocsRegistryEntry[],
	input: RankInput,
): N8nDocsMatch[] {
	const tokenWeights = getTokenWeights(entries);
	const inputTokens = extractInputTokens(input);

	const ranked = entries
		.map((entry) => scoreEntry(entry, input, inputTokens, tokenWeights))
		.filter((match): match is N8nDocsMatch => match !== undefined)
		.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));

	if (
		isCredentialSetupIntent(input.intent) &&
		inputTokens.specificTokens.length > 0 &&
		ranked.length === 1 &&
		isGeneralCredentialSetupDocs(ranked[0]) &&
		!ranked[0].reason.includes('documentation URL match') &&
		!ranked[0].reason.includes('title phrase match')
	) {
		return [];
	}

	return ranked;
}

export function pickLookupMatches(matches: N8nDocsMatch[], maxPages: number): N8nDocsMatch[] {
	if (matches.length <= maxPages) return matches;

	const generalCredentialSetup = matches.find(isGeneralCredentialSetupDocs);
	if (!generalCredentialSetup || maxPages <= 1) return matches.slice(0, maxPages);

	const firstMatch = matches.find((match) => !isGeneralCredentialSetupDocs(match));
	if (!firstMatch) return matches.slice(0, maxPages);

	const picked = [firstMatch];

	if (generalCredentialSetup && !picked.some((match) => match.url === generalCredentialSetup.url)) {
		picked.push(generalCredentialSetup);
	}

	return picked.slice(0, maxPages);
}
