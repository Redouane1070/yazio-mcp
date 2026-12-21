# Deploy Yazio MCP on ChatGPT Sites

This adapter is a **single-account, owner-private** deployment. It exposes the same 54 tools as the existing Yazio MCP through Sites' stateless MCP transport. The original CLI/stdio server and package remain supported. Yazio does not provide an official public API; this integration can break if its authentication or endpoints change.

## Requirements

- A ChatGPT account with access to Sites and Site-hosted plugins.
- A Yazio account with working email/password authentication (not only Apple/Google sign-in).
- A private Site that you own. Never make a configured Site public or share it with other users.

## Deploy your own private instance

1. In ChatGPT, ask to create a **private ChatGPT Site hosting the MCP** using this GitHub fork as source. Ask it to use `src/sites.ts`, leave the Site owner-only, and preserve the original stdio server. Do not copy any account credentials into your prompt.
2. In the new Site's private source checkout, copy the public source files (excluding `.git`, `.openai`, `.env*`, `node_modules`, `dist`, and CI workflows; `.env.example` contains names only). Do not use the public GitHub repository as the Site's private deployment repository. Create `.openai/hosting.json` in the private checkout using the Site's **actual project ID**:

   ```json
   {
     "project_id": "YOUR_SITE_PROJECT_ID",
     "capabilities": ["mcp"]
   }
   ```

   The platform must create the Site first. The public fork intentionally ignores `.openai/` to prevent publishing deployment identity. In the private checkout, allow the manifest to be tracked by the Site's own source repository.
3. Install and build with `npm ci` and `npm run build:sites`. The command bundles a Worker-compatible ES module into `dist/server/index.js`; it does not build the stdio process or require a traditional Node server. Deploy the build through the Site publishing workflow. No storage binding, custom domain, separate OAuth server, or traditional VPS is required.
4. Open the private Site's runtime/environment secret settings and set the variables below as secrets. Do not send passwords in chat, add them to files, or put them in the hosting manifest. Publish/redeploy after configuring secrets.
5. In ChatGPT, open Plugins → Personal → Created by you, install/connect the plugin created by your Site. Try a read-only request first, for example "Search my Yazio food database for chicken breast". Only after verifying this should you test creating a recipe and logging food. Verify any writes in the Yazio app.

| Runtime secret | Required | Meaning |
| --- | --- | --- |
| `YAZIO_USERNAME` | Yes | Your Yazio login email |
| `YAZIO_PASSWORD` | Yes | Your Yazio password |
| `YAZIO_OWNER_EMAIL` | Yes | Exact verified email of your ChatGPT account, which may differ from your Yazio login |
| `YAZIO_CLIENT_ID` | No | Optional upstream-compatible client ID override |
| `YAZIO_CLIENT_SECRET` | No | Optional upstream-compatible client secret override |
| `YAZIO_USER_AGENT` | No | Optional upstream API client user agent |

See OpenAI's documentation on [hosting a plugin with ChatGPT Sites](https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites). Availability and pricing depend on your account and may change.

## Design and security

- `src/sites.ts` routes only `server/discover`, `tools/list` and `tools/call` through the same `createServer` and schema validation as the stdio server; it implements the 2026-07-28 JSON-RPC endpoint expected by Sites. Listing metadata requires neither Yazio credentials nor a Yazio API request.
- The Site gateway authenticates the caller and supplies verified identity headers. The adapter requires the Site-scoped user ID and matching configured owner email **before every tool call**. These headers are trustworthy only behind the ChatGPT Sites gateway; do not deploy this adapter directly to a public Worker or another host. Keep each account in its own owner-private Site.
- Tool schemas and read/write annotations are preserved, and all mutations require an explicit user request. Hosted errors suppress upstream response bodies and exception text; they report only an allowlisted failure category or HTTP status. Requests are restricted to the Yazio API origin and redirects are never followed. Requests and tool results are not logged or persisted by this adapter; the runtime and Yazio still process the data. Use the platform's privacy settings appropriately.
- A fresh API client is used on every tool-call request. Authentication may be repeated between tool calls, but no password or token is persisted outside the Site's runtime secrets. If Yazio starts rate-limiting repeated sign-ins, a secure token storage design may be required.
- Upstream already ships app-level API client defaults for compatibility. They are unchanged and are not user credentials; do not add personal credentials or private deployment identifiers to this repository. Optional client overrides belong in runtime secrets.
- Do not retry failed non-idempotent writes blindly; inspect the diary before retrying. The host may have processed the write even if the response was lost.
- `npm run check:sites-public` runs a focused guard against private files, Site IDs and common credential patterns in tracked public files. It is not a comprehensive secret scanner; always review staged changes and enable GitHub secret scanning/push protection where available.

## Local verification

```sh
npm ci
npm run type-check
npm test
npm run build
npm run build:sites
npm run check:sites-public
```

The tests use synthetic data and mocked HTTP requests only. They exercise metadata discovery, access controls, reads, writes, validation and error redaction. Successful tests do not establish that the real Yazio API currently accepts your account or hosting environment.
