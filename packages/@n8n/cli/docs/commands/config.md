# config

Manage CLI configuration (URL, API key, API endpoint).

## `config set-url`

Set the n8n instance URL.

```bash
n8n-cli config set-url https://my-n8n.app.n8n.cloud
n8n-cli config set-url http://localhost:5678
```

## `config set-api-key`

Set the API key for authentication.

```bash
n8n-cli config set-api-key n8n_api_xxxxx
```

The API key is stored in `~/.n8n-cli/config.json` with `0600` file permissions.
It replaces a browser sign-in and ends that session on the instance.

## `config set-api-endpoint`

Set the public API path of the instance. Use the value of `N8N_PUBLIC_API_ENDPOINT`
on the server, without the version. The default is `api`.

```bash
n8n-cli config set-api-endpoint custom-api
# Requests go to <url>/custom-api/v1
```

You can also set the `--api-endpoint` flag or the `N8N_PUBLIC_API_ENDPOINT` environment variable.

## `config show`

Show current configuration.

```bash
n8n-cli config show
# URL:          https://my-n8n.app.n8n.cloud
# API Key:      ****xxxx
# API Endpoint: api (default)
```

The API key is partially masked for security. After a browser sign-in, the command shows
the user, if known, and when the access token expires. The CLI renews the token automatically.
