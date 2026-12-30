import { shouldIncludeGoogleModel } from '../providers/google';

describe('shouldIncludeGoogleModel', () => {
	const chat = ['generateContent', 'countTokens'];

	const testCases: Array<{
		label: string;
		name: string;
		supportedGenerationMethods?: unknown;
		include: boolean;
	}> = [
		// Included: chat models expose generateContent
		{
			label: 'gemini flash',
			name: 'models/gemini-2.5-flash',
			supportedGenerationMethods: chat,
			include: true,
		},
		{
			label: 'gemini pro',
			name: 'models/gemini-2.5-pro',
			supportedGenerationMethods: chat,
			include: true,
		},
		{
			label: 'gemini preview',
			name: 'models/gemini-3-flash-preview',
			supportedGenerationMethods: chat,
			include: true,
		},

		// Excluded: no generateContent method
		{
			label: 'embedding',
			name: 'models/text-embedding-004',
			supportedGenerationMethods: ['embedContent'],
			include: false,
		},
		{
			label: 'veo',
			name: 'models/veo-2.0-generate-001',
			supportedGenerationMethods: ['predictLongRunning'],
			include: false,
		},
		{
			label: 'imagen',
			name: 'models/imagen-3.0-generate-002',
			supportedGenerationMethods: ['predict'],
			include: false,
		},
		{
			label: 'aqa',
			name: 'models/aqa',
			supportedGenerationMethods: ['generateAnswer'],
			include: false,
		},

		// Excluded: generateContent present but non-text output
		{
			label: 'gemini image',
			name: 'models/gemini-2.5-flash-image',
			supportedGenerationMethods: chat,
			include: false,
		},
		{
			label: 'nano banana',
			name: 'models/gemini-nano-banana-2.1',
			supportedGenerationMethods: chat,
			include: false,
		},
		{
			label: 'gemini tts',
			name: 'models/gemini-2.5-flash-preview-tts',
			supportedGenerationMethods: chat,
			include: false,
		},
		{
			label: 'gemini embedding served through Gateway credits',
			name: 'models/gemini-embedding-001',
			supportedGenerationMethods: chat,
			include: false,
		},

		// Included: proxies such as Bifrost send no methods, or null
		{
			label: 'no methods',
			name: 'models/gemini-x',
			supportedGenerationMethods: undefined,
			include: true,
		},
		{
			label: 'null methods',
			name: 'models/gemini-3-flash-preview',
			supportedGenerationMethods: null,
			include: true,
		},
		{
			label: 'non-array methods',
			name: 'models/gemini-y',
			supportedGenerationMethods: 'generateContent',
			include: true,
		},

		// Excluded: no methods, but the name shows non-text output
		{
			label: 'embedding without methods',
			name: 'models/google/gemini-embedding-001',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'image model without methods',
			name: 'models/google/gemini-3-pro-image-preview',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'veo without methods',
			name: 'models/veo-3.0-generate-preview',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'aqa without methods',
			name: 'models/aqa',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'lyria without methods',
			name: 'models/google/lyria-3-pro-preview',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'live model without methods',
			name: 'models/gemini-3.5-transcribe-live',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'live translate model without methods',
			name: 'models/gemini-3.5-live-translate-preview',
			supportedGenerationMethods: null,
			include: false,
		},
		{
			label: 'native audio model without methods',
			name: 'models/gemini-2.5-flash-native-audio-preview',
			supportedGenerationMethods: null,
			include: false,
		},

		// Included: "live" only as part of a longer word
		{
			label: 'name with "live" inside a word',
			name: 'models/gemini-deliverance-pro',
			supportedGenerationMethods: null,
			include: true,
		},
	];

	const testCasesWithAction = testCases.map((tc) => ({
		...tc,
		action: tc.include ? 'include' : 'exclude',
	}));

	it.each(testCasesWithAction)(
		'should $action "$label"',
		({ name, supportedGenerationMethods, include }) => {
			expect(shouldIncludeGoogleModel({ name, supportedGenerationMethods })).toBe(include);
		},
	);
});
