import { describe, expect, it } from 'vitest';

import { scrubSecretsInText } from './scrub-secrets';

// Build token-shaped strings at runtime so the source file never contains a
// literal that matches GitHub / vendor secret-scanning fingerprints (the
// scanners flag the shape `<prefix><N alphanumeric>` even when the suffix is
// obviously synthetic).
const join = (prefix: string, suffix: string) => prefix + suffix;

describe('scrubSecretsInText', () => {
	it('redacts Bearer/Basic/Token authorization values', () => {
		// The Bearer/Basic/Token-prefix pattern consumes the prefix and value;
		// the generic `authorization: ...` pattern then skips the already-redacted
		// value (idempotency lookahead), keeping the header label.
		expect(scrubSecretsInText('Authorization: Bearer abc.def-ghi_jkl/mno=')).toBe(
			'Authorization: [REDACTED]',
		);
		expect(scrubSecretsInText('header is Basic dXNlcjpwYXNzd29yZA==')).toBe('header is [REDACTED]');
		expect(scrubSecretsInText('header is Basic dXNlcjpwYXNz')).toBe('header is [REDACTED]');
		expect(scrubSecretsInText('header is Token abcdef1234567890')).toBe('header is [REDACTED]');
		expect(scrubSecretsInText('header is Token abc.def-ghi_jkl')).toBe('header is [REDACTED]');
		expect(scrubSecretsInText('Basic ABCDEFGHIJKL and Token abcdefghijkl')).toBe(
			'[REDACTED] and [REDACTED]',
		);
		expect(scrubSecretsInText('Token verification.secret')).toBe('[REDACTED]');
		expect(scrubSecretsInText('Authorization: Basic authentication')).toBe(
			'Authorization: [REDACTED]',
		);
		expect(scrubSecretsInText('Authorization: Bearer short')).toBe('Authorization: [REDACTED]');
		expect(scrubSecretsInText('Authorization: Basic YTpi')).toBe('Authorization: [REDACTED]');
		expect(scrubSecretsInText('Authorization: "Token abc"')).toBe('[REDACTED]');
		expect(scrubSecretsInText('Authorization: "Basic ab\\"cd" next')).toBe('[REDACTED] next');
		expect(scrubSecretsInText('headers: { Authorization: "Bearer short" }')).not.toContain('short');
		// Prose mentioning the scheme stays readable.
		expect(scrubSecretsInText('call it with a Bearer token, then')).toBe(
			'call it with a Bearer token, then',
		);
		// Opaque bearer values (`id|secret`, `user:key`) are redacted whole.
		expect(scrubSecretsInText('Authorization: Bearer 12345|abc:def, next')).toBe(
			'Authorization: [REDACTED], next',
		);
	});

	it('redacts OpenAI and Anthropic API keys', () => {
		expect(scrubSecretsInText(`use ${join('sk-', 'proj-abcdef1234567890XYZ')} as the key`)).toBe(
			'use [REDACTED] as the key',
		);
		expect(scrubSecretsInText(`use ${join('sk-', 'ant-api03-aaaaaaaaaaaaaaaa')}`)).toBe(
			'use [REDACTED]',
		);
		expect(scrubSecretsInText(`use ${join('sk-', 'aaaaaaaaaaaaaaaa')}`)).toBe('use [REDACTED]');
	});

	it('redacts Slack and GitHub tokens', () => {
		expect(scrubSecretsInText('xoxb-1234567890-abcdefghij')).toBe('[REDACTED]');
		expect(scrubSecretsInText('xoxp-9876543210-abcdefghij')).toBe('[REDACTED]');
		expect(scrubSecretsInText(join('ghp', '_abcdefghijklmnopqrstuvwxyz0123456789'))).toBe(
			'[REDACTED]',
		);
		expect(scrubSecretsInText(join('ghs', '_abcdefghijklmnopqrstuvwxyz0123456789'))).toBe(
			'[REDACTED]',
		);
	});

	it('redacts AWS access key ids', () => {
		expect(scrubSecretsInText('AKIAIOSFODNN7EXAMPLE is the key')).toBe('[REDACTED] is the key');
	});

	it('redacts a PEM private-key block', () => {
		const pem = `-----BEGIN PRIVATE KEY-----\n${'FAKEKEYMATERIAL'}\n-----END PRIVATE KEY-----`;
		expect(scrubSecretsInText(`key:\n${pem}\ndone`)).toBe('key:\n[REDACTED]\ndone');
	});

	it('redacts a JWT', () => {
		const jwt = `${join('eyJ', 'hbGciOiJIUzI1NiJ9')}.${join('eyJ', 'zdWIiOiIxMjMifQ')}.${'c2lnbmF0dXJl'}`;
		expect(scrubSecretsInText(`token ${jwt} end`)).toBe('token [REDACTED] end');
	});

	it('redacts Stripe, Google, and GitHub fine-grained tokens', () => {
		expect(scrubSecretsInText(join('sk', '_live_abcdefghijklmnop1234'))).toBe('[REDACTED]');
		expect(scrubSecretsInText(join('AIza', 'B'.repeat(35)))).toBe('[REDACTED]');
		expect(scrubSecretsInText(join('ya29.', 'B'.repeat(20)))).toBe('[REDACTED]');
		expect(scrubSecretsInText(join('github_pat_', 'A'.repeat(30)))).toBe('[REDACTED]');
	});

	it('redacts credentials embedded in a URL, keeping scheme and host', () => {
		const out = scrubSecretsInText('fetch https://alice:s3cretPass@db.example.com/items');
		expect(out).not.toContain('s3cretPass');
		expect(out).toBe('fetch https://[REDACTED]@db.example.com/items');
	});

	it('redacts generic key=value assignments regardless of separator', () => {
		expect(scrubSecretsInText('password=hunter2 and api_key:abc')).toBe(
			'[REDACTED] and [REDACTED]',
		);
		expect(scrubSecretsInText('REFRESH_TOKEN = xyz')).toBe('[REDACTED]');
		expect(scrubSecretsInText('Authorization: secret-value')).toBe('[REDACTED]');
		expect(
			scrubSecretsInText(
				'token=value and client_secret=value and private_key=value and session_cookie=value',
			),
		).toBe('[REDACTED] and [REDACTED] and [REDACTED] and [REDACTED]');
		expect(
			scrubSecretsInText('webhook_secret=whsec_x and account_password=hunter2 and bot_token=abc'),
		).toBe('[REDACTED] and [REDACTED] and [REDACTED]');
		expect(scrubSecretsInText('webhook_secret="alpha beta" next=1')).toBe('[REDACTED] next=1');
		expect(scrubSecretsInText("password='it\\'s a b' rest")).toBe('[REDACTED] rest');
		expect(scrubSecretsInText('max_tokens=500')).toBe('max_tokens=500');
	});

	it('redacts JSON-shaped credential fields with quoted keys and values', () => {
		const input =
			'{"apiKey": "abc123XYZ", "password": "hunter2", "accessToken": "tok-xyz", "client_secret": "value", "webhook_secret": "whsec_x", "slack.token": "xyz"}';
		expect(scrubSecretsInText(input)).toBe(
			'{[REDACTED], [REDACTED], [REDACTED], [REDACTED], [REDACTED], [REDACTED]}',
		);
	});

	it('redacts credential fields inside a JSON-encoded string value', () => {
		// An upstream body serialized into an error message: every quote is `\"`,
		// and the secret itself holds an escaped quote and a backslash.
		const body = JSON.stringify({ api_key: 'hunter2', password: 'hun"t3r\\2', other: 'v' });
		const input = JSON.stringify({ message: `401 from API: ${body}` });
		expect(scrubSecretsInText(input)).toBe(
			'{"message":"401 from API: {[REDACTED],[REDACTED],\\"other\\":\\"v\\"}"}',
		);
	});

	it('redacts a "credentials" field holding a serialized scalar value', () => {
		const out = scrubSecretsInText('user pasted {"credentials": "long-credentials-blob"}');
		expect(out).not.toContain('long-credentials-blob');
		expect(out).toContain('[REDACTED]');
	});

	it('redacts inner secret keys when the outer field is a nested object', () => {
		// The JSON-shaped pattern runs before the loose `key:value` pattern,
		// so the inner "apiKey":"..." gets caught before the outer
		// "credentials" key can greedy-eat it.
		const out = scrubSecretsInText('{"credentials": {"apiKey": "abc123XYZ"}}');
		expect(out).not.toContain('abc123XYZ');
		expect(out).toContain('[REDACTED]');
	});

	it('keeps a secret-named key that opens an object or array, and checks its fields', () => {
		expect(scrubSecretsInText("node({ credentials: { slackApi: newCredential('Slack') } })")).toBe(
			"node({ credentials: { slackApi: newCredential('Slack') } })",
		);
		expect(scrubSecretsInText('credentials: {\n  openAiApi: { id: "1" }\n}')).toBe(
			'credentials: {\n  openAiApi: { id: "1" }\n}',
		);
		expect(scrubSecretsInText('secrets: [ one ]')).toBe('secrets: [ one ]');

		const out = scrubSecretsInText('credentials: { password: hunter2 }');
		expect(out).toBe('credentials: { [REDACTED] }');
	});

	it('redacts compact secret values that start with a brace or bracket', () => {
		for (const text of [
			'spring.security.user.password={noop}hunter2',
			'password=[hunter2]',
			'token={"value":"abc123"}',
		]) {
			expect(scrubSecretsInText(text)).toBe('[REDACTED]');
		}
	});

	it('redacts single-quoted and mixed-quote JS object credential fields', () => {
		const out = scrubSecretsInText("config = {'apiKey': 'abc123XYZ'}");
		expect(out).not.toContain('abc123XYZ');
		expect(out).toContain('[REDACTED]');
		expect(scrubSecretsInText('{"password": \'hunter2\', "user": "it\'s me"}')).toBe(
			'{[REDACTED], "user": "it\'s me"}',
		);
	});

	it('redacts JSON-shaped values containing escaped quotes without leaking the suffix', () => {
		// Raw text with a JSON-escaped quote inside the value. A naive
		// `[^"]*` value matcher would stop at the inner `"` and only redact
		// `"apiKey": "abc\"`, leaving `def\"ghi"` exposed.
		const input = '{"apiKey": "abc\\"def\\"ghi", "other": 1}';
		const out = scrubSecretsInText(input);
		expect(out).not.toContain('abc');
		expect(out).not.toContain('def');
		expect(out).not.toContain('ghi');
		expect(out).toBe('{[REDACTED], "other": 1}');
	});

	it('leaves already-redacted JSON placeholder values untouched (idempotent with object walkers)', () => {
		// Upstream object-aware redaction (e.g. langsmith trace payloads)
		// produces `"apiKey": "[redacted]"`; running this scrubber over the
		// stringified result must not corrupt that structure.
		const walkerOutput = '{"ok":true,"items":[{"name":"Slack account","apiKey":"[redacted]"}]}';
		expect(scrubSecretsInText(walkerOutput)).toBe(walkerOutput);
		const ownOutput = '{"apiKey":"[REDACTED]"}';
		expect(scrubSecretsInText(ownOutput)).toBe(ownOutput);
	});

	it('matches a quoted value with many escapes in linear time', () => {
		// A quoted secret value made of many backslashes with no closing quote.
		// The value body must have a single, unambiguous parse so matching stays
		// fast regardless of the input shape.
		const input = '{"password": "' + '\\'.repeat(200);
		const start = performance.now();
		const out = scrubSecretsInText(input);
		const elapsedMs = performance.now() - start;
		expect(elapsedMs).toBeLessThan(50);
		// No closing quote, so the JSON-shaped pattern can't match; the value is
		// left as-is and matching returns promptly.
		expect(out).toContain('password');
	});

	it('scrubs a long hyphenated non-secret token in linear time', () => {
		// The compound-key prefix must not backtrack through every separator at
		// every start position; unbounded, this input took seconds.
		const input = 'ab-'.repeat(32_000);
		const start = performance.now();
		expect(scrubSecretsInText(input)).toBe(input);
		expect(performance.now() - start).toBeLessThan(500);
	});

	it('redacts a quoted field whose compound key has a long prefix', () => {
		const key = 'a'.repeat(200) + '_password';
		expect(scrubSecretsInText(`{"${key}": "hunter2"}`)).toBe('{[REDACTED]}');
		// Quote-anchored, so scanning a long non-secret key stays linear.
		const input = ('"' + 'ab-'.repeat(2_000) + '": "x", ').repeat(50);
		const start = performance.now();
		expect(scrubSecretsInText(input)).toBe(input);
		expect(performance.now() - start).toBeLessThan(500);
	});

	it.each([
		['private-key headers with no END line', '-----BEGIN PRIVATE KEY-----\n'.repeat(40_000)],
		['a dash-joined run of JWT starts', 'eyJ-'.repeat(32_000)],
		['a dash-joined run of Discord token starts', 'M-'.repeat(32_000)],
		['quoted secret fields with an open placeholder', '"token":"[REDACTED:\n'.repeat(12_000)],
		[
			'escaped secret fields with an open placeholder',
			'\\"token\\":\\"[REDACTED:\n'.repeat(10_000),
		],
	])('scrubs %s in linear time', (_name, input) => {
		const start = performance.now();
		scrubSecretsInText(input);
		expect(performance.now() - start).toBeLessThan(500);
	});

	it('redacts a cut-off key before a full one, and tokens that follow a dash', () => {
		const key = `-----BEGIN PRIVATE KEY-----\n${'FAKEKEYMATERIAL'}\n-----END PRIVATE KEY-----`;
		const out = scrubSecretsInText(`-----BEGIN RSA PRIVATE KEY-----\nCUTOFFMATERIAL\n${key}`);
		expect(out).not.toContain('CUTOFFMATERIAL');
		expect(out).not.toContain('FAKEKEYMATERIAL');

		const jwt = `${join('eyJ', 'hbGciOiJIUzI1NiJ9')}.${join('eyJ', 'zdWIiOiIxMjMifQ')}.${'c2lnbmF0dXJl'}`;
		expect(scrubSecretsInText(`id-${jwt}`)).toBe('id-[REDACTED]');
		expect(scrubSecretsInText(join('sk-', jwt))).toBe('sk-[REDACTED]');
		expect(scrubSecretsInText(join('id-eyJ', 'hbGci-OiJIUzI1NiJ9.eyJzdWIi.c2ln'))).toBe(
			'id-[REDACTED]',
		);

		const discord = join('MTI', '3NDU2Nzg5MDEyMzQ1Njc4.Gh1jKl.abcdefghijklmnopqrstuvwxyz1');
		expect(scrubSecretsInText(`bot-${discord}`)).toBe('bot-[REDACTED]');
	});

	it('leaves typed redaction markers untouched instead of nesting them', () => {
		expect(scrubSecretsInText('[REDACTED:secret:1]')).toBe('[REDACTED:secret:1]');
		expect(scrubSecretsInText('[REDACTED:password:2]')).toBe('[REDACTED:password:2]');
		const out = scrubSecretsInText('button "Copy [REDACTED:secret:1]" and [REDACTED:secret:2]');
		expect(out).not.toContain('[REDACTED:[REDACTED');
		expect(out).toContain('[REDACTED:secret:1]');
		expect(out).toContain('[REDACTED:secret:2]');
	});

	it('leaves typed redaction markers untouched inside serialized JSON/JS fields', () => {
		const json = '{"password":"[REDACTED:secret:1]","apiKey":"[REDACTED:anthropic_api_key:2]"}';
		expect(scrubSecretsInText(json)).toBe(json);
		const js = "{'password': '[REDACTED:secret:1]'}";
		expect(scrubSecretsInText(js)).toBe(js);
	});

	it('leaves opaque strings alone to avoid false positives', () => {
		expect(scrubSecretsInText('feedback about the workflow plan')).toBe(
			'feedback about the workflow plan',
		);
		expect(scrubSecretsInText('Token exchange failed')).toBe('Token exchange failed');
		expect(scrubSecretsInText('Token verification failed')).toBe('Token verification failed');
		expect(scrubSecretsInText('Access token verification failed')).toBe(
			'Access token verification failed',
		);
		expect(scrubSecretsInText('Changing the Git host URL requires token authentication.')).toBe(
			'Changing the Git host URL requires token authentication.',
		);
		expect(scrubSecretsInText('Basic usage of the node')).toBe('Basic usage of the node');
		expect(scrubSecretsInText('Basic authentication required.')).toBe(
			'Basic authentication required.',
		);
		expect(scrubSecretsInText('TOKEN AUTHENTICATION FAILED')).toBe('TOKEN AUTHENTICATION FAILED');
		expect(scrubSecretsInText('/var/lib/n8n/data/some-id-1234')).toBe(
			'/var/lib/n8n/data/some-id-1234',
		);
	});

	it('returns the input unchanged when no patterns match', () => {
		const input = 'this is a normal sentence with no secrets in it';
		expect(scrubSecretsInText(input)).toBe(input);
	});

	it('redacts a Discord bot token', () => {
		const token = join('MTI', '3NDU2Nzg5MDEyMzQ1Njc4.Gh1jKl.abcdefghijklmnopqrstuvwxyz1');
		expect(scrubSecretsInText(`login failed for ${token}`)).toBe('login failed for [REDACTED]');
	});

	it('redacts Linear API keys and OAuth tokens', () => {
		expect(scrubSecretsInText(`key ${join('lin_api_', 'abcdefghij0123456789')}`)).toBe(
			'key [REDACTED]',
		);
		expect(scrubSecretsInText(`using ${join('lin_oauth_', 'abcdefghij0123456789')}`)).toBe(
			'using [REDACTED]',
		);
	});

	it('redacts a bare Databricks personal access token, with or without a suffix', () => {
		const token = join('dapi', '0123456789abcdef0123456789abcdef');
		expect(scrubSecretsInText(`workspace rejected ${token}`)).toBe('workspace rejected [REDACTED]');
		expect(scrubSecretsInText(`workspace rejected ${token}-2`)).toBe(
			'workspace rejected [REDACTED]',
		);
	});

	it('redacts a Telegram bot token, including inside a /bot… URL', () => {
		const url = join(
			'https://api.telegram.org/bot',
			'123456789:AAEabcDEFghiJKLmnoPQRstuVWX01234567/sendMessage',
		);
		expect(scrubSecretsInText(url)).toBe('https://api.telegram.org/[REDACTED]/sendMessage');
	});

	it('skips already-redacted generic assignments (idempotent, incl. URL-safe form)', () => {
		expect(scrubSecretsInText('api_key=[REDACTED] and password=[redacted]')).toBe(
			'api_key=[REDACTED] and password=[redacted]',
		);
		expect(scrubSecretsInText('?X-Amz-Credential=REDACTED&X-Amz-Signature=abc')).toBe(
			'?X-Amz-Credential=REDACTED&X-Amz-Signature=abc',
		);
	});

	it('redacts AWS secret access key assignments', () => {
		expect(scrubSecretsInText('aws_secret_access_key=wJalrXUtnFEMI')).toBe('[REDACTED]');
		expect(scrubSecretsInText('"aws_secret_access_key": "wJalrXUtnFEMI"')).toBe('[REDACTED]');
		expect(scrubSecretsInText('access_key=wJalrXUtnFEMI')).toBe('[REDACTED]');
	});
});
