# Development

## Local development

Contrail 0.41.0 runs inside the SvelteKit Worker, just like RSVP. Server reads go directly to the request's D1 binding; authenticated writes go to the user's PDS and notify the embedded AppView before returning. No separate API, service-auth scope, or `CONTRAIL_URL` is needed.

```sh
pnpm dev                 # web app + embedded local D1
pnpm backfill            # populate the same local Wrangler D1 storage
```

The Cloudflare adapter supplies the local `DB` binding and persists it under `.wrangler/state/`. It never falls back to production. The former `.contrail/dev.sqlite` is no longer used. Dev does not run scheduled events: backfill to populate local data, and invoke `/api/cron` with `X-Cron-Secret` when testing live ingestion. Set `CRON_SECRET` in your untracked `.dev.vars` for local cron testing.

### Atmo Kit

Watch uses published `@atmo-dev/kit` components and Sketchyicons. Keep the movie-specific layouts in Watch; shared controls, login, profiles, and theme tokens come from Kit. The app stays dark zinc/fuchsia, with the theme on `<body>` so portaled dialogs inherit the same color scheme.

The film and show cards (`PosterCard`, `PosterGrid`, `ReviewCard`, `ListCard`), the stars and the record helpers come from `@atmo-dev/kit/watch` and `@atmo-dev/kit/watch-data`. `src/lib/watch-cards.ts` gives them atmo.watch's own paths (`watchLinks('')`) and liking. Kit merges classes with tailwind-merge, so a `class` passed to a Kit component replaces a conflicting default (`class="mt-4"` on `PosterGrid` wins over its `mt-6`).

Kit components set their dark colors with `dark:` utilities (`dark:bg-base-925`). Watch is always dark, so a class that changes a Kit component's colors needs the `dark:` prefix too (`<Modal class="dark:bg-base-950">`); without it, Kit's `dark:` class wins.

Use Corepack to honor the pinned pnpm version. To develop against the sibling checkout, first run Kit's package watcher in another terminal:

```sh
cd ../00-atmo-kit/kit
corepack pnpm install
corepack pnpm exec svelte-package --watch
```

Then, from Watch:

```sh
corepack pnpm kit:local
corepack pnpm dev
```

`kit:local` switches only the installed dependencies to `../00-atmo-kit/kit`, without changing manifests or the committed registry lockfile. `ATMO_KIT_PATH=/path/to/kit corepack pnpm kit:local` selects another built checkout. Imports continue to use the package's `dist` exports; Vite follows its resolved location and deduplicates Svelte and Bits UI.

To switch back:

```sh
corepack pnpm kit:registry
```

Restart the dev server after switching. A frozen install also restores published dependencies; rerun `kit:local` after installing if needed. Local mode is rejected in CI. `kit:local` only selects the UI package; it does not change storage or Contrail.

Run `corepack pnpm test:kit-dev` for offline dependency-switching tests and `corepack pnpm exec vitest run --project client` for browser regressions covering avatar/poster sizing, view selection, filled half-star ratings, navigation, backdrops, the footer, and portaled dark-theme/focus behavior. `corepack pnpm test:e2e` builds the app and runs the Playwright smoke tests in `src/**/*.e2e.ts` against `vite preview` with local Worker bindings and a test-only cookie secret.

### Reports and moderation

Watch uses the unpublished [workspace package](packages/reporting/README.md) for private reporting, and Kit 0.56.0 for the menu and dialog. Reviews, comments and lists are public PopFeed records, regardless of writing app. Only the displayed URI and CID are eligible. The server verifies both against the current visible index, not a second read of the author's PDS. Ingestion can lag. Unknown, changed, hidden, self-authored and optimistic subjects are refused. Bluesky posts and replies link to the original post on Bluesky for reporting there. No report is sent to Atmo for those posts.

**Intake is off by default.** The one live team is `@moderation.atmo.foundation` (`did:plc:yk5bfk7xzezvcoyfr36wv2r3`). Never test against it from local development or previews. Only `WATCH_REPORTING=direct` on a production build served at `ORIGIN=https://atmo.watch` enables the private form and endpoint. Otherwise the native menu offers email. Do not populate this variable for testing. There is no local or public fallback write. Run `corepack pnpm exec vitest run --maxWorkers=2 packages/reporting src/lib/reporting src/lib/atproto` for synthetic receipt, grant, route, Chromium and isolated SQLite enforcement tests. No account, secret or network is needed for those fixtures.

The personal OAuth metadata declares the exact optional Space create token even during staging. Watch's `oauthLogin` selects only ordinary scopes. The generic `POST /oauth/login` is disabled because it defaults to the full metadata scope. Continue requests additional access; a successful return can reopen the same visible revision, never submit it. A changed feed, missing return marker, denied or partial grant can require reopening the menu or signing in again. `POST /api/reports` is same-origin and private. It writes one private `tools.atmo.moderation.report` in the reporter's repo via the authenticated PDS Space API. The declaration includes the appeal collection for compatibility, but appeals here use `reports@atmo.social`. No product field, Mod RPC, public notify, automatic email or replay. The SDK can handle explicit authentication challenges. Timeouts, redirects and unverifiable receipts remain uncertain: check privately with moderators before any repeat. Duplicate cards and reopened dialogs share an in-memory guard for pending, uncertain and confirmed submissions by the same viewer about the same revision. A reload or a different tab or device loses it. Only explicit refusals release the guard, including the access hook's marked pre-dispatch 403/503. Generic gateway failures do not. A receipt means submitted, not indexed or read. Do not log request bodies, grant information, PDS responses or report drafts.

Public enforcement is independent of intake. Contrail trusts only the team's public `tools.atmo.moderation.action` records, with report routes disabled. The existing cron ingests and periodically reconciles those actions. Record hides and takedowns apply to the URI or specified revision. Account hides affect public visibility. Only an unexpired team `!takedown` on the account DID itself also denies signed-in Watch requests, including commands. This is not a PDS ban: credential management and logout remain available, as does anonymous public browsing. Report creation, spam labels, lifecycle state and record actions do not impose an account access ban. A D1 access-check failure returns 503, not an anonymous downgrade. Undo and expiration take effect after ingestion or expiry. Already-rendered pages, external caches and downstream clients cannot be recalled. Existing public community/profile caches may lag by a minute, presence hints by five minutes, and cached aggregates or previews longer. Purge affected external caches when needed.

**Release gates, not deployment instructions:**

1. **Merging deploys.** Follow the [reporting cutover](#reporting-cutover) first. Sign-out, moderation and signed-in access checks ship even with intake off.
2. Stage metadata with intake off. Verify the original client identity, provider metadata cache refresh, ordinary login scopes, denial, partial grants and preservation during unrelated upgrades. Keep an exact-scope-aware build for rollback. Disabling intake must not drop previously granted permissions.
3. Follow Mod `docs/direct-intake.md` and RSVP `docs/group-reporting.md` with the operator. Independently confirm the team, host, verified private reader policy, authorized apps, unpublished schema compatibility, provisioning and actual inbox readiness. Obtain privacy, retention, incident, email and appeal sign-off. Only after separate approval enable intake and verify synthetic end-to-end canaries privately with the operator. Do not resend a missing canary. Disable intake if verification fails.

### Bluesky movie reviews

The production Worker configuration enables Bluesky reviews. Both `BLUESKY_REVIEWS=true` and a valid `BLUESKY_REVIEW_PUBLISHER` DID are required in the Worker environment. With either missing, Watch keeps its native Contrail configuration and hides the Bluesky review UI and optional interaction grant. The optional `BLUESKY_CRITIC_LIST` is a canonical `at://did:…/app.bsky.graph.list/…` curation list URI. Its first 500 public members are cached by DID for ten minutes per isolate. Failed reads are cached for one minute. Calls within one request share the pending read; other requests skip critic features during a cold refresh rather than awaiting another Worker's request-owned I/O. A missing or unavailable list disables critic features.

Only the embedded runtime adds `watch.atmo.movie.mention` with `repos: [publisher]`, no public methods and a strict record predicate. The discovery publisher's contract has **top-level** positive integer `tmdbId`, `subject` (original post URI and CID), `author`, `subjectCreatedAt`, `createdAt`, optional integer `sentiment` from -100 to 100 and optional boolean `containsSpoilers` (true: likely spoiler, false: checked negative, omitted: unknown). No post, follow or engagement collections are added. Five `idx_sky_*` indexes on the new table support movie, author, author/movie, post-URI and recent lookups ordered by original time. The generated public contract and default CLI backfill intentionally remain unchanged.

The movie row previews up to 12 posts in Kit's compact review cards. Show all opens a paged feed with the original rich text and embeds. A spoiler flag or explicit source warning covers the post, including quotes and media. Compact cards receive only a placeholder for protected text. Conversations keep replies behind the original's cover; replies with their own warnings also hide their descendants until revealed. Replies are not independently scored. These are presentation controls for public content, not access restrictions.

The movie section reads up to 50 indexed candidates per page, hydrated in batches of 25. Popular orders each recent window by likes, not all posts ever. Only anonymous counts are reused for a minute; viewer state is never in that cache. Friends first walks followed authors before everyone else. Estimated sentiment counts only scored, visible posts from the initial window (minimum ten); no score is sent with a post or included in Watch ratings. The homepage samples the latest 20 written reviews and 20 associations by follows; popular films require at least two distinct people. Threads load four reply levels and render at most 100 replies, with the original linked for more. Missing or changed posts, moderation labels, blocks and mutes are filtered before rendering. Signed-in reads never fall back to anonymous data.

Every login requests Watch's native grants, create/update for `social.atmo.actor.preferredClient` and the read-only AppView RPCs `app.bsky.feed.getPosts` and `app.bsky.feed.getPostThread` through the viewer's PDS. With review discovery enabled, Kit also offers a single default-on interaction toggle for creating Bluesky posts and likes. Only that boolean crosses the login command boundary; the server assembles the scopes. Existing sessions without read access need a one-time permission upgrade or a fresh login. Never retry signed-in reads anonymously: doing so would ignore viewer mutes and blocks. For opted-out or older sessions, likes and plain-text public replies request missing create permission on demand. Older sessions can also authorize the preferred app when saving Settings. No interaction is retried automatically. Existing sessions may need a fresh login for incremental grants. Do not put these responses or the conversation pages behind shared caches.

Local checks: `pnpm exec vitest run --project server src/lib/server/bluesky.test.ts` uses isolated SQLite and mock AppView/PDS calls. `pnpm exec vitest run --project client src/lib/components/sky/bluesky.svelte.test.ts` uses local fixtures, including a mocked like. No live publisher or credentials are needed.

**The publisher is immutable for a projection database.** Before first activation, independently verify the DID of `atmo.watch` and its record contract. Contrail pins the DID in `_contrail_meta.repository_scopes` even if later disabled. To change it, rebuild into a separate database; never edit the pinned scope in place. If Contrail 0.41 rejects a changed mention scope, Watch logs the mismatch, falls back to native-only initialization and refuses mention reads and interactions. Other initialization failures still propagate. Treat time spent in fallback as a disabled interval.

**First activation starts a publisher-only backfill.** Obtain explicit approval for that remote read before enabling. Initialization seeds a pending `backfills` row for this publisher and collection. The existing minute cron's `retryBackfill` reads the publisher's current mentions via `listRecords`; this does not replay past deletes. The ordinary CLI config does not include mentions. Rehearse both enabling and disabling privately on a backed-up D1 copy: each fingerprint change can run the full schema DDL. Keep one scheduler and avoid serving mixed configurations. Verify the table, indexes, backfill completion, source, epoch, cursor and native counts. Check OAuth consent and proxy routing, moderation, and public AppView rate limits in workerd before launch.

**Disabling is not a reset.** Remove the flag and restart to hide the feature. Stored rows and completed backfill markers remain. Re-enabling with the same DID does not restart a completed backfill. Native ingestion can advance the shared cursor past missed creates, edits and retractions. Before re-enabling, arrange separately approved publisher-only reconciliation against the authoritative repo, including deleting stale associations and covering the cutover interval. Listing current records alone does not remove a retracted association whose original post still exists. Never reset the shared cursor.

### Rating and watchlist writes

Ratings, diary entries, watchlists and favorites use Kit's `watch-data` plans and builders. `src/lib/server/watch-writes.ts` brackets the required PDS collections with `getLatestCommit` and validates full records against the generated Popfeed schemas without dropping extensions. Incompatible metadata on another title or outside the edited favorites list doesn't block the edit. Matching and ambiguous invalid records still block it. Every row still counts for address, owner, revision and duplicate checks. The index is not authoritative. Each command stages one `applyWrites` guarded by `swapCommit` (including list creation, replacement and any cleanup), checks the returned commit and individual results, then explicitly notifies the embedded index. An unrelated repository change can cause a conflict. There is no automatic replay or sequential fallback. An uncertain result triggers notification for the attempted URIs and a fresh read before another edit. Poster uploads and the diary dialog's separate Like toggle are not part of the batch.

Stars send the displayed entry URI and CID (newest rated entry for a clear, newest log for a set). Watchlist removal checks all displayed copies. The favorites editor opens on a PDS draft and submits the original list revision and four distinct visible identities/revisions. `planFavorites` sees **all** ordered film and show items including duplicates. Ordinary lists keep duplicates. Notes, progress or unrecognized fields block automatic disposal of enriched copies.

Each snapshot has a 20-second deadline, 6 seconds per request and a 250-page total limit. Failures cancel sibling reads; no partial library is used. Preparation, submission (at most 100 mutations) and index notification have separate 30-, 15- and 12-second budgets. `watch-writes.server.test.ts` exercises a local fake with 5,000 reviews, 3,800 items and one list: rating takes 91 GETs including two head reads, then creating the first watchlist takes 42 with the new marker present. These are request counts, not network timings or a Worker-limit guarantee.

### App icons

The app icon uses Sketchyicons' hand-drawn camera on fuchsia, matching Watch's accent. Regenerate the SVG favicon, multi-size ICO, PNG favicon, Apple touch icon, regular app icons, maskable icon, and web manifest with:

```sh
corepack pnpm generate:favicons
corepack pnpm test:favicons
```

The generator follows RSVP's setup. Tests check committed copies, SVG geometry, PNG/ICO dimensions, manifest links, opaque home-screen backgrounds, and the maskable safe area.

### Legal pages

`src/lib/legal.ts` owns the Terms, Privacy, and Imprint text. Kit renders those snapshots and the footer; TMDB/JustWatch attribution sits above the legal links. Contact and reports use `reports@atmo.social`.

These documents are drafts and receive `noindex, nofollow`. Review `legalReviewNeeded` before publishing: the imprint needs a full postal address, and legal bases, retention periods, processors/transfers, third-party media/storage requirements, and reporting procedures still need confirmation. Do not invent those details or mark documents published automatically during a package update. After review, update the app-owned text, set `status: 'published'`, and provide its reviewed revision date.

### Contrail contract changes

Edit `src/lib/contrail.config.ts` and the source Lexicons under `lexicons/custom/` or `lexicons/pulled/`, then regenerate:

```sh
pnpm contrail:generate
pnpm contrail:check
pnpm check
```

Commit the generated Lexicons and `src/lib/contrail/types/`. There is no remote provider lock or separate API deployment. The embedded client derives its methods and tracked collections from the bundled contract. Public queries are available at `/xrpc/watch.atmo.*`; HTTP mutations are not exposed. Server-side remote functions use in-process notify instead.

A list's items are the ones its owner wrote. A Popfeed list item names its list only by `listUri`, so anyone can write one that points at someone else's list, and Contrail's `items` relation hydrates and counts by `listUri` alone. `src/lib/server/contrail/list-owner.ts` corrects `list.listRecords` and `list.getRecord` (`items`, `itemsCount`, `itemsCountMin`) and `listItem.listRecords?listUri=` as they are read, for the app and the public endpoints alike; only `sort=itemsCount` still uses Contrail's stored count. Custom queries that join items to lists must match `li.did = l.did` too.

OAuth 0.12.0 uses `cloudflareD1Sessions('OAUTH_DB')` for primary reads and distributed per-account leases. The SDK fences callback commits, refreshes and deletes. Do not wrap the store, add a process-local `requestLock`, use a D1 `withSession()` replica or fall back to KV. The synthetic grant and restore suites exercise the installed SDK against disposable in-memory SQLite, not deployed Workers. The root layout tracks path changes; on tab return and after a title-action 401, Watch rechecks the viewer and invalidates page data on account changes without replaying writes. Viewer changes close open dialogs and clear per-viewer state. Rating, log, list and video submissions also require the displayed account to match the server session before writing. The library now shares metadata caches without a local patch. `src/lib/atproto/session-restore.test.ts` guards that behavior.

`patches/@atmo-dev__contrail@0.41.0.patch` keeps `FutureCursor` fatal via Contrail's history-error path. Do not remove it until upstream rejects ahead-of-source cursors; `src/lib/server/contrail/jetstream-cursor.test.ts` exercises the installed transport against a loopback WebSocket server (`ws` is test-only). Contrail no longer uses PartySocket. Watch still propagates cron failures after attempting bounded retries.

Watch, OAuth and Contrail now use Atcute client 6, lexicons 3 and identity 3. Lex CLI imports the published Bluesky actor schema so OAuth and generated methods use the same ambient declaration. Recheck serialization, PDS routing and notify tests on upgrades. Watch's social queries remain public actor-based methods with their existing SQL, cursors and hydration.

### Validation

```sh
pnpm check
pnpm contrail:check
pnpm exec vitest run --project server
```

The SQL tests use Node's built-in SQLite, including query-plan assertions for identifier index usage.

### Query performance

Watch's own queries (diary, profile films/stats/watchlist, friends' activity) read one person's history at a time. Contrail's `queryable` fields only index single JSON fields across everyone, so `src/lib/server/contrail/indexes.ts` adds per-person indexes (`idx_watch_*`). `ensureInit` applies them right after `contrail.init`: each cold start reads which `idx_watch_*` indexes exist and creates the missing ones, then runs `PRAGMA optimize` so the planner has statistics for them. It never drops an index, so give a changed index a new name and remove retired ones by hand. Query expressions must match the index expressions exactly; use the helpers exported there. `indexes.test.ts` checks that the queries' plans use them.

To measure on a large local dataset (5 imported-scale accounts with 5,000 reviews, 3,000 watched items, 500 watchlist and 300 liked items, plus 2,000 light accounts and 2,500 follows):

```sh
node scripts/bench/seed.ts              # local Wrangler D1 only; ~10 min. --clear removes it
node scripts/bench/bench.ts --direct    # per-query timings on a copy of the local D1 file
node scripts/bench/bench.ts --plans     # through the local D1 binding, with EXPLAIN QUERY PLAN
node scripts/bench/pages.ts http://127.0.0.1:5173   # page loads against `pnpm dev`
```

Synthetic accounts use `did:plc:bench…` DIDs. `BENCH_NO_INDEXES=1` measures without Watch's indexes. CPU time in `--direct` mode is the steadiest number on a busy machine.

Every response has a `Server-Timing` header (browser network panel → Timing): `session` (restoring the OAuth session), `db.<method>` (each embedded Contrail call), `tmdb`, `posters`, `follows` and the loaders' main steps, all in ms. Streamed parts (friends) end after the header is sent; when they take over a second they are logged as `[timing] … (streamed)`. To time client-side navigations signed out and signed in:

```sh
node scripts/bench/signed-in.ts &         # fake session for the bench viewer + mock PDS with its 2,500 follows
node scripts/bench/navigation.ts http://127.0.0.1:5173
node scripts/bench/navigation.ts http://127.0.0.1:5173 --cookie "$(cat .wrangler/bench-cookie.txt)"
```

`navigation.ts` requests each page's `__data.json` as a link click does and prints when the page can render (`first`), when streamed parts arrived (`end`) and the median server steps. Without a cookie it also works against production.

Median time per query for the heaviest account, `main` → with these indexes (2026-12-09, `--direct`): friends' activity over 2,500 follows 1,276 → 49 ms, film page friends over 2,500 follows 408 → 26 ms, profile stats 181 → 18 ms, profile films 144 → 39 ms (page 50 the same), diary 122 → 12 ms (deep page 48 → 9 ms), profile reviews tab 14 → 5 ms. Rating summary with histogram (8 ms), liked (15 ms) and watchlist (15 ms) were already fast. Top rated (≈58 ms, all recent reviews, cached six hours) is unchanged. Wall times through the local D1 proxy are several times higher; local D1 runs one statement at a time, so a page's parallel queries queue.

## Cloudflare deployment

The web app uses `@sveltejs/adapter-cloudflare` and [`wrangler.jsonc`](wrangler.jsonc), with `ORIGIN` set to `https://atmo.watch`.

### Reporting cutover

Keep `WATCH_REPORTING` unset. Workers Builds uploads branch versions but deploys `main`. Do not send preview traffic to production bindings, even for a smoke test: initialization can write to D1.

**Use the existing `DB`, service, epoch and cursor if the following checks still pass immediately before merge.** Contrail does not rebuild history on a trust change. On 2026-12-28 the team's complete public `tools.atmo.moderation.action` listing contained only two calendar event actions, neither a Watch record nor an account. There was no Watch history to apply. The [isolated upgrade test](src/lib/server/contrail/moderation-rollout.test.ts) starts with the deployed schema fingerprint and publisher, preserves an inactive account and review, imports calendar actions, enforces a new Jetstream takedown and repairs a missed undo via PDS reconciliation.

1. Resolve the team's DID to its PDS and list every action page. Stop if a Watch or account action appears, the listing fails or is truncated, or the database differs from the clean baseline below. Investigate and reconcile privately before serving; never reset a cursor to bypass a mismatch.
2. Check `DB` read-only. The applied policy had empty moderators and sources. No action table (`records_moderationAction`), action versions, bootstrap, labels, overrides, actions, sources, dirty rows, snapshots or pending recounts existed. All 22 `moderation_hidden` rows matched distinct inactive `account_state` DIDs one-to-one, kind `account`, empty CID and no time bounds. Preserve these lifecycle hides. Confirm both cursor values agree and advance on the pinned service and epoch.
3. Check the uploaded version's bindings against `wrangler.jsonc`. `OAUTH_DB` is the separate `atmo-watch-oauth` primary (WEUR, replication off). `wrangler d1 info OAUTH_DB --json` and `wrangler d1 migrations list OAUTH_DB --remote` should confirm the UUID and no pending migrations. Only [0001](migrations/oauth/0001_oauth_sessions.sql) was applied, with zero sessions before cutover. Never migrate `DB` for OAuth or inspect session bodies.
4. Announce the one-time sign-out and drain authorizations. Switch all traffic together with one scheduler. OAuth 0.12 rejects 0.5 cookies. Do not copy or reconnect KV sessions. Unbinding does not revoke them or issuer grants; retire separately. Keep `OAUTH_STATES` for callbacks. Verify fresh login without reporting scope, refresh and logout.
5. After the first minute cron, verify the sole enforced moderator, exact PDS URI/CID parity in `records_moderationAction`, corresponding `moderation_actions`, preserved lifecycle hides and advancing `/health/ingestion`. Monitor reconciliation warnings and recheck parity independently: a healthy checkpoint does not catch failed listings or the 10-page / 1,000-record cap. Monitor session pruning at 03:17 UTC (400 idle days, 1,000 rows per pass).

**Recovery:** Watch for signed-in 503s (`DB`), failed restores or lease contention (`OAUTH_DB`), and cron lag. On failed checks or action mismatch, keep intake off and close affected traffic until verified. For the first switch there is no compatible prior release: prepare a maintenance response and fix forward. Do not roll back to the KV Worker, mix trust policies or rewind rotated credentials. For later reversions retain this intake-off version with OAuth 0.12, the same client, current databases, exact grant replay and enforcement. If `DB` recovery is necessary, pause ingestion and writes, recover app-owned data and verify current actions and stream continuity before reopening.

### General deployment reference

Before the first deployment, configure the private runtime values without adding them to `wrangler.jsonc`:

```sh
pnpm exec wrangler secret put COOKIE_SECRET
pnpm exec wrangler secret put CLIENT_ASSERTION_KEY
pnpm exec wrangler secret put CRON_SECRET # required for scheduled ingestion
pnpm exec wrangler secret put TMDB_ACCESS_TOKEN
pnpm exec wrangler secret put OMDB_API_KEY # optional
```

```sh
pnpm build
pnpm preview
pnpm deploy
```

`pnpm deploy` builds the app before deploying it. `pnpm build` also runs `contrail append-scheduled`, which adds a one-minute scheduled handler forwarding to the secret-protected `/api/cron` endpoint. Forwarding uses JSON content type to pass SvelteKit's production CSRF guard and reports non-2xx responses as scheduled failures. Ingestion is bounded to 20 seconds / 250 candidates and runs bounded backfill retries even if ingestion fails.

### Upgrading from Contrail 0.28 to 0.41

**Review before merging: merging deploys.** This historical upgrade procedure concerns only the Contrail `DB`, never `OAUTH_DB`. For first-time moderator activation use the separate cutover above. Initialization can upgrade a populated database, including refreshing moderation views and creating `idx_backfills_pending`. Do not make a public request the migration job, or run mixed versions against one database. A local synthetic rehearsal is not production approval.

1. Independently review the dependency patch, client boundary, moderation history and D1 limits. Verify there is no unfinished legacy bootstrap, changed moderation trust, active legacy override or delayed action requiring a rebuild. Back up the entire database and rehearse recovery, including the Letterboxd import ledger and OG budgets. Record the prior Worker, bindings, service, epoch, cursor, health, counts and pending retries.
2. Prefer an isolated candidate copy during a controlled write/cron pause. Keep the exact service and epoch for a continuous copy; verify cursor retention before and after the pause. For a fresh generation use a new epoch, authoritative backfill and verified snapshot-to-live continuity instead. Preserve app-owned state separately: repository backfill cannot restore `letterboxd_import_keys`, `letterboxd_import_receipts` or OG budgets; `watch_follows` is a cache.
3. Initialize the candidate privately before admitting traffic. Verify all nine `idx_watch_*` indexes and the pending index, unchanged source position on a copy, fresh checkpoints after ingestion, bounded retries, owner-only hydration, hidden records, Social paging and a guarded write/notify. Check `/status`, `/health/ingestion` and scheduled failure logs: a recent checkpoint can still look healthy immediately after a failed tick. Switch only after review, with one active scheduler.
4. Stop the new scheduler before rollback. Restore the prior Worker **and** untouched prior database or a pre-upgrade restore, replay from its own valid cursor, and reconcile intervening writes and app-owned data. Never point 0.28 at the upgraded schema or reset a cursor to bypass a continuity failure.

### Historical cutover from the standalone API

The root `wrangler.jsonc` retains `atmo-watch-contrail-g20261026` (`93dbdac8-57a5-4485-b884-f12899122a69`) and the config retains its ordered-source epoch. Contrail's schema/index upgrades run in place on first initialization; no data/cursor reset or backfill is normally necessary.

1. Back up the existing remote D1 with `pnpm exec wrangler d1 export DB --remote --output /safe/path/watch-before-embedded.sql`.
2. **Stop the old `atmo-watch-api` cron before starting the new version.** Do not run old Contrail code against an upgraded schema. In Cloudflare's dashboard remove the old Worker's cron trigger, or use `wrangler triggers deploy` with a temporary config containing `{"name":"atmo-watch-api","triggers":{"crons":[]}}`.
3. Set `CRON_SECRET` on `atmo-watch`, then run `pnpm deploy`.
4. Check `https://atmo.watch/status`, `https://atmo.watch/health/ingestion`, and `/xrpc/watch.atmo.review.listRecords?limit=1`. Confirm the checkpoint advances after scheduled runs and test a signed-in write.
5. Retire the old `atmo-watch-api` Worker/custom domain after checking any external consumers. Watch no longer calls `api.atmo.watch` or needs its OAuth RPC permission. Existing sessions can keep their old extra permission until reauthorization.

Production cutover completed on 2026-11-01 using the existing D1, with no backfill. The legacy `api.atmo.watch` Worker now has **no database binding or cron**: GET/HEAD requests redirect to the same path on `atmo.watch`, and mutations return 410. Its redirect source/config and cutover metadata are archived alongside the pre-upgrade database export outside the repository.

Do not roll an old Worker back onto an upgraded database. For rollback, restore the backup to a separate database and bind the old Worker to that copy.

### Creating Watch's indexes on production

A cold start that finds an `idx_watch_*` index missing creates it inline. On the production D1 that can take a while and holds up that request, so create new indexes before merging (merging deploys).

**Preflight, read-only, before anything else.** The Worker deployed from index version 1 drops every `idx_watch_*` index it does not know unless `watch_indexes_version` is exactly `1`:

```sh
pnpm exec wrangler d1 execute DB --remote --command "SELECT key, value FROM _contrail_meta WHERE key LIKE 'watch_indexes%'"
pnpm exec wrangler d1 execute DB --remote --command "SELECT name FROM sqlite_master WHERE name LIKE 'idx_watch_%' ORDER BY name"
pnpm exec wrangler d1 execute DB --remote --command "SELECT COUNT(*) FROM records_review"
```

Go on only if `watch_indexes_version` is `1` and the eight version 1 indexes exist. If the key is missing or anything else, stop: the live Worker would drop pre-created indexes on its next cold start, and the new Worker would then rebuild them inline on a request. Do not edit the key by hand while the old Worker is live; deploy first (the new Worker creates what is missing, then sets the key to `1`) and accept the inline build, or schedule it for a quiet time. Use the review count to estimate the build: the `idx_watch_review_written_time` statement reads every review once and writes one row per written review (82,500 read, 12,500 written, about 0.1 s on the 69,000-review local benchmark; unmeasured on production).

```sh
node scripts/watch-indexes-sql.ts > /tmp/watch-indexes.sql   # prints SQL, touches nothing
pnpm exec wrangler d1 execute DB --remote --file /tmp/watch-indexes.sql
pnpm exec wrangler d1 execute DB --remote --command "SELECT name FROM sqlite_master WHERE name LIKE 'idx_watch_%'"
# then merge (or `pnpm deploy`)
```

The file only creates indexes and runs `PRAGMA optimize`; it writes no version key. The live Worker ignores the new indexes (its key is still `1`) and the planner may already use them. No backfill or data change is needed.

How versions share the database (`applyWatchIndexes`):

- `watch_indexes_version` belongs to the version 1 Worker and stays `1`. The current code sets it to `1` if it is anything else and never writes another value. This is only correct while the index list still contains version 1's eight indexes unchanged.
- `watch_indexes_applied_v2` is the current version's own marker. It is never trusted alone: a cold start is finished only when every index exists, so a marker without its indexes is rebuilt on the next cold start instead of staying silently incomplete.
- Old and new cold starts can alternate in any order during a deploy or rollback without dropping or rebuilding anything (`index-rollout.test.ts`).

Cold-start cost: one statement that reads `sqlite_master` and both markers (about 130 rows read on the local schema, 7 ms, against one row before), on every isolate's first request, forever. The first new cold start after a pre-create adds `PRAGMA optimize` and one or two marker writes. A cold start that finds `idx_watch_review_written_time` missing rebuilds it inline (about 0.1 s, 82,500 rows read and 12,500 written on the benchmark, linear in the number of reviews); several isolates starting at once may each run the create, and `IF NOT EXISTS` makes the later ones cheap.

Size: roughly 0.45 KB per review or list item for the per-person indexes (≈37 MB on the 80,000-record benchmark), plus about 0.1 KB per written review for `idx_watch_review_written_time`, which serves `listWrittenRecords` without an actor or title (the home feed). Each written review costs one more row write on ingest; like-count changes cost nothing extra. `node scripts/bench/written.ts` measures rows read per query shape, and `--costs` the build and write costs.

A title's written reviews and its most liked stay on Contrail's `idx_review_identifiers_tmdbId_time_uri`. Two partial indexes for them (by title and time, by title and like count) were built and measured, then left out: those queries read few rows each, and the indexes would add two row writes per written review and one per like-count change, which costs more than the reads they save. Reconsider if single titles collect thousands of written reviews. If so, add both together: with only the like-count one, the planner moves a title's recent listing onto it and sorts.

**Index-only rollback.** This does not apply across the [OAuth and trust cutover](#reporting-cutover). Deploy the previous compatible version. It reads `watch_indexes_version = 1`, does nothing, and leaves the new index in place; its queries work with it present. Nothing is dropped or rebuilt, and deploying forward again is one read. The index keeps costing its writes until removed. To remove it after a rollback, once no Worker of the new version is serving (one that cold starts would rebuild it):

```sh
pnpm exec wrangler d1 execute DB --remote --command "DROP INDEX IF EXISTS idx_watch_review_written_time; DELETE FROM _contrail_meta WHERE key = 'watch_indexes_applied_v2'"
```

Never delete or change `watch_indexes_version` while a version 1 Worker can still cold start: it would drop the indexes it does not know, and the current version would rebuild them inline on its next cold start. Do not drop the eight version 1 indexes either: its friends queries name three of them with `INDEXED BY` and fail without them, and a version 1 Worker that reads `1` does not recreate them.

### Fresh databases and ingestion recovery

For a clean rebuild, create a new D1 (`pnpm exec wrangler d1 create <name>`), update the root binding **and** choose a new ordered-source epoch, then run `pnpm backfill:remote` against that candidate before cutover. Keep the old database for recovery. `pnpm backfill` targets local Wrangler D1; `pnpm backfill:remote` targets production, so double-check the binding before running it.

Monitor `/health/ingestion`: it returns 503 if no checkpoint exists, the checkpoint is older than 30 minutes, or storage fails. `/status` includes the same health result and marks stale ingestion degraded. Never jump/reset an expired or future cursor just to silence an alert; investigate source continuity and rebuild from authoritative repositories if needed.

### Storage and artwork

The Worker keeps sessions in dedicated `OAUTH_DB`, separate from `DB`. Two KV bindings remain:

- `OAUTH_STATES` stores short-lived OAuth callback state only (600 seconds).
- `MEDIA_CACHE` stores the small, slow-changing OMDb ratings dataset and site-wide TMDB artwork overrides.

General TMDB data uses Cloudflare's Cache API with a per-isolate LRU limited to 500 entries and 16 MiB of serialized payloads (not a JS heap limit). Title details and ranked, deduplicated person credits are cached for a week. Expanded TV details supply the first three hours of schedule data, then a short refresh can replace that view; on transient failure the page uses the still-valid weekly snapshot. Confirmed missing or excluded IDs get a two-minute negative entry. A schedule exclusion masks the expanded title, not just its schedule. Never cache transient catalog errors or share in-flight I/O between Worker requests.

Posters on profiles, lists, the diary, reviews and friends' activity come from the records. popfeed.social's own list items (and some of its reviews) carry only the TMDB id, without a poster or title. `fillMissingPosters` (`src/lib/tmdb-posters.server.ts`) looks those up per page in the loaders, at most six at a time within three seconds, and caches each title's poster, title and year for a week. Anything still without a poster shows Kit's `PosterPlaceholder` (title and year). A record's `posterUrl` is used only on `https://image.tmdb.org/` (Kit's `recordPoster`); other hosts count as no poster, so the title gets TMDB's.

Media artwork can be curated at `/movie/[id]/edit` or `/tv/[id]/edit`. Access is restricted by AT Protocol DID; configure additional curators with the comma- or whitespace-separated `MEDIA_CURATOR_DIDS` private runtime value.

## Public response caching

- Preview images (`/movie|tv/[id]/og.jpg` and `/profile/[actor]/review/[rkey]/og.jpg`) are rendered once and stored in R2; see [Preview images](#preview-images). The old `og.png` URLs redirect.
- Public rating summaries, media review pages, the home page's recent reviews and submitted video lists use a **60-second** Cache API + per-isolate memory cache, for everyone. Successful empty results are cached; failures are not. Pagination, media types/IDs, and TV seasons have separate keys. Signed-in pages add the viewer's likes of the shown reviews per request with one small query (`watch.atmo.like.getViewerLikes`); they never enter the shared cache. Review lists no longer hydrate everyone's likes (`hydrateLikes`), which also resolved every liker's profile.
- After a signed-in write reaches the AppView (any `notifyOfUpdate`), the writer gets an HTTP-only `watch_wrote` cookie for five minutes (`src/lib/server/fresh.ts`). While it is set, their catalog and home loads skip the community caches and the presence hint, so they see what they wrote at once. Everyone else sees new community content within a minute (five for a title's first content).
- Anonymous catalog loads first check `watch.atmo.review.getCommunityPresence`, cached for **five minutes** by media type/numeric ID. This avoids unnecessary enrichment calls for empty titles and loads only relevant review/video branches. TV presence includes season/episode videos; video and season subpages use the same hint. First-time community content can take up to five minutes to appear, plus ingestion delay. Only the writer's own loads bypass the hint (see above). Errors fall back to normal enrichment rather than being cached as empty; nonexistent catalog entries fail before community queries.
- Both home views show **Popular this week**. Neither displays top-rated titles or theaters, so the route does not call the legacy `getHomePage` enrichment or ship its data. Trending is one fixed-region TMDB request, cached for six hours plus up to 15 minutes stale. During that window a Worker returns the previous row and refreshes via `waitUntil`, at most once per minute per isolate. Failed or empty refreshes never extend the old lifetime. A cold miss loads directly; requests do not await another Worker request's promise. Viewer state, friends and recent reviews are not part of this cache. The avatar and greeting share a viewer profile read only within one request and freshness mode.

- `/friends/reviews` and `/api/friends/reviews` read the viewer's follows and send `private, no-store`; they page `listWrittenByActors` with Contrail's keyset cursor, which seeks each person's range of the written-reviews index.
- The friends sections (title pages, home, `/friends/reviews`) need the viewer's follows: up to 2,500 `app.bsky.graph.follow` records, read from their PDS 100 at a time (about 3 s for 2,500 at 120 ms per request). They are kept per viewer in this isolate's memory and in the D1 table `watch_follows` (created on first write; one row per viewer with the DIDs as JSON). Only a viewer's first visit waits for their PDS (at most 5 s; if that is not enough, the follows read so far are used and the rest is read after the response). Follows older than ten minutes are still used, and read again after the response (`waitUntil`, up to 15 s, including the write); a refresh that fails or gets only part of the list keeps the stored one.

Cache API storage is best-effort and local to each Cloudflare data center. Cache failures fall back to normal generation/fetching. Outside Cloudflare, public JSON caching still uses memory.

Do not enable blanket shared HTML caching: pages contain viewer-specific likes and country-dependent streaming availability. OAuth/session data never enters public caches. Intentionally random scene reads do not use the community caches.

## Preview images

Code is in `src/lib/server/og/`. Cards are 1200×630 JPEGs rendered by [Takumi](https://takumi.kane.tw) (`@takumi-rs/wasm`, pinned) from the HTML templates in the two `og.jpg` routes. Artwork is downloaded with a 5-second, 2 MiB bound and passed to the renderer as bytes.

A request reads the data-center cache, then the private R2 bucket `atmo-watch-og-images`, and only renders on a miss. Rendering is limited by a global budget in D1 (tables are created on first use):

- `OG_DAILY_GENERATION_LIMIT=300` per UTC day, of which `OG_DAILY_SOCIAL_RESERVE=100` are kept for link unfurlers (Bluesky, Mastodon, Discord, Slack, …).
- `OG_CYCLE_GENERATION_LIMIT=6000` per billing cycle starting on day `OG_BILLING_CYCLE_START_DAY=13`.

Identified crawlers and `HEAD` requests never render. Over budget, on a failed render, or without the bindings, the route serves the static `/og.png` for 60 seconds; there is no unbudgeted rendering path. Attempts count even when they fail, and a failed image is not retried for 10 minutes.

Storage keys hash everything a card shows. Title cards use media type, TMDB ID, artwork revision and the community score, so IMDb, Rotten Tomatoes and TMDB scores only refresh when the stored image expires. Bump `OG_TEMPLATE_VERSION` in `cache.ts` after changing a template or font.

**R2 cost:** the limits are sized to stay inside R2's free tier, which is shared by every bucket on the account (10 GB, 1M writes, 10M reads per month). Cards are 40–150 KB, so a fully used cycle is under 1 GB and 6,000 writes. `scripts/og-images-lifecycle.json` deletes images after 30 days, which bounds storage at about one cycle. Check account-wide R2 usage before raising the limits or the retention.

One-time setup:

```sh
cf r2 buckets create --name atmo-watch-og-images --storage-class Standard
cf r2 buckets lifecycle update atmo-watch-og-images --body="$(cat scripts/og-images-lifecycle.json)" --force
```

The lifecycle command replaces the bucket's whole policy; only apply it to this bucket. Locally, `pnpm dev` uses a simulated bucket under `.wrangler/state/`.

## Loading and availability

The layout preloads code on hover and data on tap, not hover. Horizontal rows opt out of data preload because touchstart also begins swipes. The Kit 0.56 patch removes PosterCard's explicit hover override, forwards the selected social client to PostContent's rich text and video fallback, adds a ReviewCard action slot and makes ReportDialog copy accurate for public content and private submission. A linked local Kit checkout must expose that slot too. Drop each hunk when Kit supports that behavior upstream. Native image lazy loading can fetch a whole horizontal row, so `rowImages` also gates distant images relative to the scroller without removing links.

Search navigation warms shared title code when results appear. Only an unambiguous exact first result (at least four characters, still visible and selected after 350 ms) can preload route data, at most once per opening and once a minute per tab. This runs the actual page loader, including friends for a viewer; no second data cache is maintained. Pickers and connections reporting Save-Data or below 4G skip both hints.

- TMDB GETs use a cancellable direct transport with a **2.5-second** deadline, avoiding the SDK retry loop. ID-based catalog reads include cache lookup in this budget. Optional schedule refreshes get at most **900 ms** of the remaining detail budget. Catalog fills use `waitUntil` for edge persistence. These are not end-to-end page deadlines.
- Contrail server reads execute in-process against D1, with no separate API transport. D1 operations are not cancellable by the page's network deadline.
- OMDb fetches have a **1.8-second** deadline inside a **3.5-second** total enrichment budget. Title pages stream these optional ratings alongside friends; catalog validation and community robots decisions still precede SSR. Failures retain the transient-failure/quota backoff.
- Public cache reads/writes have **750 ms** bounded awaits; artwork KV reads have **one-second** bounded awaits. These platform operations are not cancellable, so the limits stop waiting rather than aborting the operation.

Network deadlines cover response-body transfer, not just headers, and use abort signals. Timers are cleared after completion. Cache, artwork, and session/layout work also take time.

These protections do not repair stalled ingestion. Follow the ingestion recovery guidance above; never reset or jump an expired cursor just to silence a health warning.

## Tools

`/tools` lists small utilities; add new ones as routes under `src/routes/tools/` with a link on the index page.

**Mix** (`/tools/mix?m=603,27205&t=1396`) suggests titles from up to 20 picked movies (`m`) and shows (`t`). It reads each pick's TMDB recommendations from the weekly media cache, so there is no extra TMDB endpoint or cache key. `rankMix` in `src/lib/mix.ts` orders titles by how many picks recommend them, then by their position in those lists. TMDB only recommends movies for movies and shows for shows, so results span both types only when the picks do.

Signed-in viewers do not see titles from their watched lists or titles they have rated, and get up to 40 of their own rated titles (best rating first) as one-click picks. “choose my highest rated” adds the best 15 of those that are not picked yet, or fewer once that would pass the 20-pick limit (`addTopRated`). That lookup (`getActorLibrary`) reads the embedded index per request and is never cached; if it fails, nothing is hidden or offered. Pick URLs are `noindex` and excluded in `robots.txt`.

**Watch together** (`/tools/together?u=alice.example,bob.example`) takes two to six handles or DIDs and reads each person's public lists and ratings from the embedded index (`getActorLibrary`); it needs no sign-in. It first shows titles from their watchlists (`watchlist`, `movie_watchlist`, `tv_show_watchlist`, or an untyped list named like one), with titles on more watchlists first, and hides anything any of them has watched or rated. With fewer than 15 such titles it adds Mix-style suggestions: each person's titles rated 7/10 or higher are taken in turns up to the 20-pick limit (`chooseSeeds`), and `rankMix` puts titles that match more people first. People the local index knows nothing about still resolve but contribute nothing, so results depend on backfilled data in development.

## Letterboxd import

`/import` (signed-in) reads a Letterboxd export `.zip` in the browser (`src/lib/letterboxd/`: a small ZIP/CSV reader, no dependency). Films are matched to TMDB movies and shows on the server (`findTitleByName`, searches cached for a week). Before importing, the page lists films without a match and best guesses; the person can pick the right title or skip it. Picks, skips and the resumable plan in `localStorage` are scoped to the destination DID. Unscoped legacy plans and choices are not adopted. Confirm a fresh preview instead. `planImport` turns the export into records:

- each diary row is a `social.popfeed.feed.review` dated 12:00 UTC on its Watched Date (rating ×2, `isRevisit` from Rewatch, text from `reviews.csv`, tags). An unrated row with text is a review with rating 0; an unrated row without text only marks the film watched.
- a rated film without a diary row is one review dated when it was rated; a watched film with neither is an item in the movie watched list (`completedAt` = watched date).
- the watchlist goes into an existing movie watchlist, or a new `movie_watchlist` list.
- liked films (`likes/films.csv`) go into the Liked list (`listType: "liked"`, unordered; `src/lib/liked.ts`). A popfeed like can't point at a film, so a liked film is a list item. `setLikedStatus` in `list-write.remote.ts` adds or removes one; the profile has a Liked tab and the Liked list is left out of the Lists tab and the add-to-list menu. Liked reviews and lists and comments are not imported.
- the profile's `Favorite Films` (`profile.csv`, `boxd.it` film links) are matched against the film links in `ratings.csv`, `watched.csv`, `watchlist.csv`, `likes/films.csv` and the lists (diary and reviews link to entries instead). They fill the favourites list (`listType: "favorites"`, ordered), only if it is empty; links found nowhere else are listed as skipped. Letterboxd pages are never fetched.
- each `lists/<slug>.csv` becomes an ordered list with its name, description and tags, `itemOrder` in Position order, and each film's note as the item's `description`. Names and descriptions are cut to the lexicon's byte limits (100 and 500 bytes). A list the import made before is found by its record key even if renamed; otherwise a list without a list type (or popfeed's `"default"`) with the same name, compared trimmed and case-insensitive, is reused and only gets the films it is missing, appended to its order. A list holding anything other than films and shows (books, games) is never reused: a new list is made. A list keeps its first 10,000 films (one `itemOrder` URI each); the summary says how many were left out. `deleted/` and `orphaned/` are ignored.

**Release gate (merging deploys):** Branch builds can upload versions with production bindings. Never invoke those previews. Import commands return 503 unless the Worker binding `LETTERBOXD_IMPORTS_ENABLED` is exactly `true`. Leave it unset for rollout. Before the schema change, prepare a paused build of the prior Worker with just the switch and its test (`git show -U1 c690eda | git apply -C1` against `9e3bb41`). Run `pause.server.test.ts` on that build, then have the authorized operator put the paused build in service and drain in-flight batches. An unpatched prior Worker is not a safe pause or rollback target. Verify the original D1 `letterboxd_import_keys` history against trusted backups, take a fresh backup and test restoration on an isolated copy. Apply `scripts/letterboxd/receipts.sql` there twice and check that all original keys survive. Rehearse restoring both tables together, including pending attempts. Only after approval, provision the additive schema before enabling the new client and Worker together. A genuinely fresh development DB also needs `LEDGER_SCHEMA` from `src/lib/letterboxd/ledger.server.ts`. A missing table stops imports. Never replace a missing production ledger with an empty table or infer deletions from current PDS records. Enable imports only on the compatible client and Worker after verification. On rollback first unset the switch, drain writes and keep both tables intact. Use only a tested paused build with the switch still unset. Older code ignores reservations and cannot safely resume them.

Preview reads the PDS and history. Each command checks the original DID. A batch of up to 25 items rechecks deterministic keys, parent lists and import revisions against a PDS head. Legacy keys suppress duplicate creates but never authorize edits. Corrections require the original collection, CID and matching Letterboxd short-link identity in the same source slot. Name/year fallback fingerprints are for suppression only. Replacements and rating changes are atomic with the creates under `applyWrites.swapCommit`. Supporting list creation and existing-list order updates are separate; order updates use `putRecord.swapRecord`. Index notification is best effort.

D1 reserves keys before submission. An explicit PDS refusal (400 including `InvalidSwap`, 401, 403, 413 or 429) releases only that attempt's reservations. On a timeout, lost response, 5xx or failed confirmation, Continue skips the pending keys and their sources, names the skipped titles for review and proceeds with unrelated work. A late success can still confirm its own reservation. Never infer permission to retry from the current head, a missing key or elapsed time. A present key is not proof of the intended revision either. Keep ambiguous reservations pending until independently reconciled; there is no automatic replay or override. Confirmed missing keys and their recorded source identities stay suppressed. Historical rematches without an identifiable source cannot always be linked, especially when the old film is absent from search results. The ledger contains DIDs, keys, collection, revision, source slot and short-link ID or fallback fingerprint, plus attempt ID and repo head for pending writes. Treat it as private, non-rebuildable application data.

A stale preview can still duplicate a manual entry with a different key added after preview: the repository CAS protects the checked keys, not every film/day or list membership. Refresh the preview after editing your library. List ordering and supporting list creation are separate writes. Large jobs still need room for the checkpoint after disposable matches are evicted. The offline dry run lacks receipts and cannot establish edit authority.

Records are built with the same helpers as the log dialog (`src/lib/server/log-records.ts`). Rating 0 means "no rating": rating summaries, top rated and the profile count only 1–10, and a person's rating for a title is their latest rated entry (`src/lib/server/contrail/ratings.ts`).

## Poster quick actions

Signed-in viewers get watched/like/watchlist toggles on every poster card (Kit's `PosterCard` and `PosterGrid`, with `PosterActions` in their `actions` snippet): a bar on hover or keyboard focus (devices that hover), and a sheet on a 450 ms long-press (touch) that also has Log and add to list. The state comes from one batched remote command, `loadPosterStatesFor` (`src/lib/poster-state.remote.ts`, at most 100 titles), which reads the viewer's lists and only the matching list items and reviews through the per-person media indexes (`src/lib/server/poster-states.ts`) and reuses `toMediaListState`. It is a POST per viewer, never cached. On hover devices, posters ask for their state as they scroll into view and share one request; touch devices load nothing until a long-press. `src/lib/poster-state.svelte.ts` keeps the states by film, takes updates from the title page's panel and the log dialog, and writes through the title page's commands with the same rule that a title with diary entries can't be unmarked.

## Catalog crawling and indexing

- [`static/robots.txt`](static/robots.txt) excludes cast filmographies, frontend API routes, artwork editors, and secondary catalog video/season pages. It does not block title pages, profiles, individual community reviews/lists, or individual submitted videos.
- Empty title pages receive `X-Robots-Tag: noindex, nofollow` and matching HTML metadata. Rating-only reviews or submitted TV descendant videos count as community content. Unknown presence/enrichment failures do not de-index titles.
- Cast, season, and catalog-video pages also have `noindex, nofollow` metadata. Cast/recommendation/filmography/season expansion links use selective `rel="nofollow"`; ordinary community/discovery title links remain followable.
- Title canonical links and `og:url` use the numeric ID plus normalized title slug, without alias slugs, leading zeros, or query parameters. Alias URLs still work; canonical tags consolidate indexing rather than preventing fetches.

Robots exclusions are voluntary, not access controls. `noindex` requires a fetch and cannot remove an already-indexed URL while robots blocks fetching it; `nofollow` is a hint. Blocking unwanted bots requires separate Cloudflare edge rules; these application controls do not impose a spending cap.
