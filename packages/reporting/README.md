# @atmo-dev/reporting

Private TypeScript workspace package for direct Atmo report intake, based on RSVP's group reporting. No Watch, Svelte component, database, app environment or route imports. Another TypeScript bundler can consume this package from a local workspace or packed artifact. It is not published. Use the same `@svelte-atproto/oauth` peer as the app.

## Boundary

- `@atmo-dev/reporting`: `atmo` pins one team and its Space, `publicRecord` parses a DID-based public URI, `recordSubject` requires a canonical DAG-CBOR CID. `intake` constructs an independent target for isolated synthetic fixtures. Never construct a destination from browser input. No app identifier, product filter, fallback destination or private inbox reader.
- `/server`: `submit(target, session, input, confirm)` validates account, exact grant, version, public strong reference and Kit reason. The app supplies `confirm(subject, parsedRecord)` to allow only its supported public collections and verify the current visible revision independently. The callback receives no report details. Only an exact private URI and content CID confirm submission. Errors return safe status codes, never upstream bodies. No logging, public indexing, transport selection or application retries.
- `/client`: `requestAccess` and `resume` manage a ten-minute, tab-local, one-use consent return for an exact account, destination, path and revision. `submissions(send)` adapts server statuses to Kit's `ReportSubmit` result, including an in-memory guard against repeating pending, uncertain or confirmed submissions for the same viewer, target and revision. Make it once on the client. A full reload, another tab or another device does not share the guard. Release a guard only for a definite rejection, never a generic gateway error.

```ts
import { atmo } from '@atmo-dev/reporting';
import { submit } from '@atmo-dev/reporting/server';

// Maximum declaration plus exact granted-only replay policy, NOT the login request.
const metadata = atmo.permissions(maximumOrdinaryScopes);
// Pass ...metadata to createAtprotoAuth, and pass explicit ordinary scopes to startLogin.
// Merge any other replay selectors your app already has. Check the real token with
// atmo.granted(snapshot.grantedScope), never requestedScope.

const result = await submit(
	atmo,
	{ did, session, client, permissions: () => auth.api.getPermissions() },
	input,
	confirmVisibleRevision
);
```

Keep exact replay configured even when intake is off. Multiple Workers need strongly consistent sessions and distributed locking, such as the SDK's `cloudflareD1Sessions` on a dedicated primary. A 401/403 from the PDS prompts sign-in without a second permissions probe.

Use a same-origin, bounded, authenticated, no-store POST. Pass the reporter's unwrapped request-local OAuth client, not a public AppView client. Gate production origins and preview builds independently. Do not copy drafts, receipts or errors to telemetry, URLs, session storage or public caches. Recheck the session after consent. Only **Continue** should initiate consent; only **Send report** may submit. Give users a separate email option and name the receiving team. A submitted report is not proof of host receipt or an enforcement action.

`src/submission.test.ts` uses a different example collection and synthetic team. Run from the containing workspace with `corepack pnpm exec vitest run --project server packages/reporting`. Watch's `src/lib/reporting` and `src/routes/api/reports` demonstrate the app boundary. This version only submits reports about public records, not accounts, private records or appeals.
