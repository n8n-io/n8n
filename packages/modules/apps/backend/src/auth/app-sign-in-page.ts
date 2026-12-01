import { escapeXmlAttribute, escapeXmlText } from '@n8n/utils/string/escape-xml';

// Mirrors the n8n design system tokens (neutral surfaces, brand button, Geist type scale). The page
// is served on the app host, which has no editor styles, so the values are inlined.
const STYLE = `
:root{color-scheme:light dark;
--bg:light-dark(oklch(98.51% 0 89.88),oklch(20.46% 0 89.88));
--card:light-dark(oklch(100% 0 89.88),oklch(26.86% 0 89.88));
--border:light-dark(oklch(0% 0 0 / .1),oklch(100% 0 89.88 / .1));
--text:light-dark(oklch(20.46% 0 89.88),oklch(100% 0 89.88));
--subtle:light-dark(oklch(38.67% 0 89.88),oklch(92.19% 0 89.88));
--subtler:light-dark(oklch(55.55% 0 89.88),oklch(79.21% 0 89.88));
--muted:light-dark(oklch(97.02% 0 89.88),oklch(31.71% 0 89.88));
--danger:light-dark(oklch(58.3% 0.2387 28.48),oklch(70.22% 0.1892 22.23));
--brand:oklch(78.07% 0.136 5.02);--brand-hover:oklch(68.08% 0.148 5.02);
--brand-active:oklch(59.09% 0.1611 5.09)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
padding:3rem 1rem;background:var(--bg);color:var(--text);
font:450 .875rem/1.5 Geist,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
-webkit-font-smoothing:antialiased}
main{width:100%;max-width:22rem;padding:1.5rem;background:var(--card);border:1px solid var(--border);
border-radius:1rem;box-shadow:0 4px 16px rgba(99,77,255,.06)}
h1{margin:0 0 .5rem;font-size:1.25rem;font-weight:600;line-height:1.3}
p{margin:0;color:var(--subtle)}
strong{color:var(--text);font-weight:600}
.note{margin-top:1rem;padding:.5rem .75rem;border-radius:.5rem;background:var(--muted);
color:var(--subtler);font-size:.8125rem}
.button{display:flex;align-items:center;justify-content:center;width:100%;height:2.5rem;
margin-top:1.5rem;padding:0 1rem;border:0;border-radius:.75rem;background:var(--brand);
color:#000;font:inherit;font-weight:500;text-decoration:none;cursor:pointer;
box-shadow:0 1px 2px -1px rgba(0,0,0,.1);transition:background .15s}
.button:hover{background:var(--brand-hover)}.button:active{background:var(--brand-active)}
.button:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.button[hidden]{display:none}
#status{margin-top:1rem;font-size:.8125rem}#status:empty{display:none}
#status.error{color:var(--danger)}`;

function page(title: string, body: string, script = '', cspNonce?: string): string {
	const nonce = cspNonce ? ` nonce="${escapeXmlAttribute(cspNonce)}"` : '';
	return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeXmlText(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main>${script ? `<script${nonce}>${script}</script>` : ''}</body></html>`;
}

/** A message page, such as an error or a finished sign-in, with an optional link button. */
export function messagePage(
	title: string,
	message: string,
	options: {
		closeWindow?: boolean;
		cspNonce?: string;
		action?: { label: string; href: string };
	} = {},
): string {
	const { action } = options;
	const button = action
		? `<a class="button" href="${escapeXmlAttribute(action.href)}">${escapeXmlText(action.label)}</a>`
		: '';
	return page(
		title,
		`<h1>${escapeXmlText(title)}</h1><p>${escapeXmlText(message)}</p>${button}`,
		options.closeWindow ? 'window.close();' : '',
		options.cspNonce,
	);
}

type SignInPageOptions = {
	appName: string;
	provider: string;
	allowedDomains: string[];
	/** Starts a top-level sign-in that redirects to the provider. */
	startUrl: string;
	/** The path where the page sends the visitor after a sign-in in a pop-up. */
	returnPath: string;
};

/**
 * Tells the visitor which provider they sign in with before they leave the app. In a frame, such
 * as the editor preview, the provider runs in a pop-up, because providers refuse to load in a
 * frame. The page then polls until the pop-up finishes, and the poll sets the session cookie.
 */
export function signInPage(options: SignInPageOptions): string {
	const domains = options.allowedDomains.length
		? `<p class="note">Only accounts from ${escapeXmlText(options.allowedDomains.join(', '))} can sign in.</p>`
		: '';
	const body = `<h1>Sign in to ${escapeXmlText(options.appName)}</h1>
<p>You're opening <strong>${escapeXmlText(options.appName)}</strong>. Sign in with
<strong>${escapeXmlText(options.provider)}</strong> to continue.</p>${domains}
<a class="button" id="continue" href="${escapeXmlAttribute(options.startUrl)}"
data-return="${escapeXmlAttribute(options.returnPath)}">Continue with ${escapeXmlText(options.provider)}</a>
<p id="status" role="status" aria-live="polite"></p>`;
	return page(`Sign in to ${options.appName}`, body, POPUP_SCRIPT);
}

const POPUP_SCRIPT = `
(function () {
	var button = document.getElementById('continue');
	var status = document.getElementById('status');
	if (window.self === window.top) return;
	function show(text, error) { status.textContent = text; status.className = error ? 'error' : ''; }
	function fail(text) {
		show(text, true);
		button.hidden = false;
		// The next attempt lets the visitor pick another account at the provider.
		var url = new URL(button.href);
		url.searchParams.set('prompt', 'select_account');
		button.href = url.toString();
	}
	button.addEventListener('click', async function (event) {
		event.preventDefault();
		show('');
		var popup = window.open('about:blank', '_blank');
		if (!popup) return fail('Allow pop-ups for this site, or open the preview in a new tab.');
		button.hidden = true;
		show('Finish signing in in the pop-up window.');
		try {
			var start = await fetch(button.href, { method: 'POST', credentials: 'include' });
			if (!start.ok) throw new Error();
			var flow = await start.json();
			popup.location.href = flow.authorizeUrl;
			for (var i = 0; i < 300; i++) {
				await new Promise(function (resolve) { setTimeout(resolve, 1000); });
				var poll = await fetch(flow.pollUrl, { credentials: 'include' });
				if (poll.status === 204) continue;
				if (poll.ok) return window.location.replace(button.dataset.return);
				var body = await poll.json().catch(function () { return {}; });
				return fail(body.message || 'Sign-in failed. Try again.');
			}
			fail('Sign-in timed out. Try again.');
		} catch (error) {
			popup.close();
			fail('Sign-in failed. Try again.');
		}
	});
})();`;
