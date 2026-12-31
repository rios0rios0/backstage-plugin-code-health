# AGENTS.md

This file provides guidance to AI coding agents (Claude Code, Codex, Cursor, GitHub Copilot) when working with code in this repository.

## What This Is

A Yarn workspaces monorepo holding the three packages of the Code Health [Backstage](https://backstage.io)
plugin:

| Package | Directory | Role |
|---|---|---|
| `@rios0rios0/backstage-plugin-code-health` | `plugins/code-health` | `frontend-plugin` — the dashboard |
| `@rios0rios0/backstage-plugin-code-health-backend` | `plugins/code-health-backend` | `backend-plugin` — discovery, ingestion, read API |
| `@rios0rios0/backstage-plugin-code-health-common` | `plugins/code-health-common` | `common-library` — the wire contract |

The backend discovers repositories from the **Backstage catalog**, authenticates through the host
application's existing **`integrations`** configuration, ingests a year of history in a rate-limited
background job, and stores it in the Backstage database. The browser talks only to
`/api/code-health` and holds no credential at all.

Six optional integrations enrich that history and are absent unless configured: **Claude Code**
(organization token consumption, explicitly excluded from productivity scoring), **Sonar** (through
the community backend plugin), **WakaTime** (coding time and AI token counts), **Jira** and
**Confluence** (one Atlassian credential lights up both), and **BambooHR** (holidays and approved
leave, which add no figure and come off the days a person's output is divided by). They each
identify people under their own account system, which is why a contributor row is a *person* rather
than an account and why the **Identities** tab exists.

All three packages share one version and are bumped together.

## Commands

```bash
corepack enable        # Enable Yarn Berry via corepack (first time only)
yarn install           # Install dependencies
yarn build             # tsc + backstage-cli repo build --all
yarn typecheck         # One type-check pass over the whole workspace
make lint              # ESLint and knip via pipeline scripts
make test              # Jest across all packages via pipeline scripts
make sast              # CodeQL, Semgrep, Trivy, Hadolint, Gitleaks
```

**Never run `eslint`, `jest`, or SAST tools directly.** Always use `make` targets, which invoke the
[rios0rios0/pipelines](https://github.com/rios0rios0/pipelines) scripts. The `Makefile` defines no
targets itself: it includes `makefiles/common.mk` and `makefiles/javascript.mk` from a pipelines
checkout at `$(SCRIPTS_DIR)`, by default `~/Development/github.com/rios0rios0/pipelines`. Without that
checkout every `make` target is missing.

The root scripts use `backstage-cli repo lint | test | build`, not the per-package commands. That is
load-bearing: `repo test --coverage` writes a merged `coverage/` and `junit-report.xml` at the
repository root, which is exactly where the shared pipeline looks for them.

To exercise the backend alone:

```bash
yarn workspace @rios0rios0/backstage-plugin-code-health-backend start
curl http://localhost:7007/api/code-health/health
```

## Architecture

### Backend (`plugins/code-health-backend`)

Hexagonal: `domain/` holds entities, commands and ports; `infrastructure/` holds the implementations.

| File | Purpose |
|---|---|
| `src/plugin.ts` | `createBackendPlugin`, DI wiring, the three scheduled tasks |
| `migrations/20260810000000_init.js` | The whole schema, portable Knex only |
| `migrations/20260825000000_catalog_facts.js` | The catalog-derived columns on the repository row that the documentation and API grades read, added by discovery |
| `migrations/20260901000000_identities.js` | The person directory and the per-source measures table |
| `migrations/20260915000000_identity_exclusions.js` | The accounts that are measured by nothing, and the reason each one was taken out |
| `migrations/20260909000000_reattribute_merged_work.js` | Sends every tracked repository's cursors back to a fresh install and drops what the walk re-collects, because the rows before it credit the merger |
| `src/domain/entities/merge_attribution.ts` | The one place merged work is credited to whoever did it: squash to the author, merge commit dropped, build to the author of what it built |
| `src/infrastructure/repositories/knex_code_health_store.ts` | Persistence; commits events, fetched days and cursors in one transaction |
| `src/infrastructure/http/provider_gateway.ts` | The single door every provider request passes through |
| `src/domain/commands/discover_repositories.ts` | Catalog → tracked repositories |
| `src/domain/commands/ingest_repository_history.ts` | The two-phase background actor |
| `src/domain/commands/capture_repository_snapshots.ts` | Daily current-state capture — the repositories the last pass never reached first — and every optional enricher's pass, each on its own allowance |
| `src/domain/entities/snapshot_allowances.ts` | One request allowance per source of the snapshot pass — the repository loop, Sonar, BambooHR, WakaTime, Jira, Confluence, Claude Code — with what each spent, which were refused a request, and the setting that sizes each |
| `src/domain/entities/person_directory.ts` | Which person an account belongs to and whether that person is measured, built per request from the link and exclusion tables; `loadPersonDirectory`, `measuredEvents` and `measuredContributorMetrics` are the one way every read applies both |
| `src/domain/commands/reconcile_identities.ts` | The one automatic link: an account whose e-mail matches a catalog `User`. On the discovery pass it also moves the automatic links whose user is gone from the catalog |
| `src/domain/entities/email_domains.ts` | The same address on the domains `codeHealth.identities.equivalentEmailDomains` names, for an organisation that is between two |
| `src/domain/commands/link_identity.ts` / `list_identities.ts` | The Identities screen's read and its two linking writes |
| `src/domain/commands/list_directory_users.ts` | The "like" search behind the link picker: the directory enumerated once per query and filtered by name, address and entity name |
| `src/domain/commands/exclude_identity.ts` | The Identities screen's other two writes: taking an account out of every measurement under a named reason, and putting it back |
| `src/domain/commands/get_contributor_trend.ts` / `get_repository_trend.ts` | One person's and one repository's history, bucketed, each bucket carrying the summary and the score it earns; each also carries the `fleet` mean rates the Averages card compares against |
| `src/domain/commands/list_owned_repositories.ts` | The repositories a person owns, through `spec.owner` and their group ancestry |
| `src/domain/commands/reset_ingestion.ts` | Sends every tracked repository's cursors back over the reach asked for and drops what the walk re-collects |
| `src/domain/commands/authorize_administrator.ts` | The two gates a reset or a scoring change passes: named in `codeHealth.administrators`, *and* allowed by the permission framework — one permission for each, through one private `isAllowed` |
| `src/domain/entities/permissions.ts` | `code-health.ingestion.reset` and `code-health.scoring.manage`, registered by the plugin and exported so a policy or the RBAC plugin can name them |
| `src/domain/commands/assign_contributor_role.ts` | The one write to what a person is scored as: verifies the key names a catalog user or an observed account, then stores the role under the row's key |
| `src/domain/commands/get_productivity_weights.ts` / `update_productivity_weights.ts` | The weights each role is scored on — the stored rows laid over the common package's defaults — and the two writes to them, both logged with who asked |
| `src/domain/entities/contributor_role.ts` / `productivity_weights.ts` | The stored shapes, `accountOfPersonKey` (an account key splits on the first colon only) and `productivityWeightsByRoleOf` |
| `migrations/20260923000000_productivity_scoring.js` | The roles table, keyed by person key, and the weights table, one JSON payload per role |
| `migrations/20260925000000_metric_collection_days.js` | `code_health_metric_collection_days`: which `(source, day)` a complete report was stored for, so a day with no usage is told apart from one never collected |
| `src/domain/commands/collect_claude_usage.ts` | The Claude Code pass: uncollected days first, then the two most recent UTC days repaired |
| `src/infrastructure/services/claude_enricher.ts` / `claude_node.ts` | One day of the Admin API's Claude Code usage report through the gateway, paged, and validated at the boundary rather than read as zeros |
| `src/domain/commands/collect_time_off.ts` | The BambooHR pass: the whole retained history read at once and stored a day at a time, each day replaced whole; a failed pass stores nothing, and an answer with hardly any leave never erases what is stored |
| `src/infrastructure/services/bamboohr_enricher.ts` / `bamboohr_node.ts` | Employees, approved leave, the who's-out calendar and company holidays through the gateway, validated at the boundary; hours turned into a share of a day, and each holiday given to the people it is for |
| `src/domain/entities/bucket.ts` | Where a day's bucket starts and ends — shared by the cadence series and both trends, with the end bounded by the window so no snapshot taken after it is read; a person's trend passes the working time zone, everything else buckets UTC days |
| `src/domain/entities/contributor_aggregation.ts` | The per-person accumulation the contributors list and a trend's every bucket run through, split from the naming and Sonar pass that needs the catalog |
| `src/domain/entities/contributor_activity.ts` | `loadContributorActivity`, the one read behind the contributors list and a person's trend: what people did in a window, loaded in whole weeks and handed out by slice, each slice with everybody's working days and the output counted against them |
| `src/domain/entities/working_calendar.ts` | Who was expected to work on which day: Monday to Friday, less the holidays and approved leave BambooHR reported, in the configured time zone and never past now |
| `src/domain/entities/day_off_work.ts` | `weighDaysOff`, the one place work done on a weekend, a holiday or leave is decided about: counted on top of a full week, left out of any other, and told apart from work that merely landed that day |
| `src/domain/entities/local_days.ts` | The day an instant falls on in a time zone, found by halving, because a year of a fleet is hundreds of thousands of instants |
| `src/domain/entities/repository_summary_builder.ts` | One repository row from a snapshot and a window's events, built once for the table and once per bucket for a trend |
| `migrations/20260910000000_owner.js` | The `owner_ref` column discovery writes the catalog's `spec.owner` to |
| `migrations/20261116000000_declares_no_api.js` | The `declares_no_api` column discovery writes from the entity's `code-health/api-exposure: none` annotation, false for every row already stored |
| `src/infrastructure/services/collectors/` | Azure DevOps and GitHub collectors |
| `src/infrastructure/services/wakatime_enricher.ts` | Coding time and AI tokens, per member per day |
| `src/infrastructure/services/atlassian/` | One client, the Jira enricher and the Confluence enricher |
| `src/infrastructure/controllers/code_health_router.ts` | The read API, the capabilities probe and the identity links |
| `docs/claude.md`, `docs/wakatime.md`, `docs/jira.md`, `docs/confluence.md`, `docs/bamboohr.md` | What each integration measures, and what its provider cannot answer |
| `docs/attribution.md` | Who a commit, a build and a review belong to, per provider field, and what neither provider can answer |

### Frontend (`plugins/code-health`)

5-layer Clean Architecture; dependencies point inward toward Domain.

| File | Purpose |
|---|---|
| `src/plugin.ts` / `src/alpha.tsx` | Legacy and declarative entry points |
| `src/main/apis.ts` / `src/main/api_refs.ts` | `createApiFactory` wiring; one stateless client behind ten data refs (repositories, contributors, coverage, time series, integrations, identities, trends, ownership, administration, scoring), plus a separate config ref |
| `src/presentation/hooks/use_identities.ts` | The Identities screen's read and its four writes, each of which reloads the listing rather than patching a row |
| `src/presentation/hooks/use_directory_search.ts` | The link picker's search: asked once the typing pauses, for two characters or more, with a stale reply never landing on a later query |
| `src/presentation/components/identity_link_cell.tsx` | The likely-match chips and the searching picker behind them; the Link button enables only for a picked user or text that parses as a reference |
| `src/presentation/components/data_table.tsx` | The one table every listing renders through: sorting, a filter row whose selects can carry a label distinct from the value they filter on, `PaginationControls` with the page size every table shares, and `dataTableFeatures`, which is what TanStack Table lets any of them do |
| `src/domain/entities/repository_audit.ts` | The gaps a column filter cannot express — absence, negation, either-of-two — as predicates dispatched by id, with their counts |
| `src/presentation/components/repository_audit_filters.tsx` | The chip row above the repositories table, each chip carrying how many repositories it matches |
| `src/infrastructure/http/code_health_backend_client.ts` | The only thing the browser talks to |
| `src/main/router.tsx` | Page composition, the backend-reachability gate and the capabilities probe; Insights is the root tab |
| `src/presentation/pages/identities_page.tsx` | Attaching an account to a catalog `User`, and deciding whether it is measured at all — the plugin's only writes |
| `src/presentation/components/identity_exclusion_cell.tsx` | The four reasons an account stops being measured, and the one row that can undo it |
| `src/presentation/components/columns/` | One column-group factory per integration, called only when its flag is set |
| `src/presentation/components/columns/filter_options.ts` | The select-filter vocabulary both repository tables read, and `matchesCiFilter` — one list rather than two that agree today |
| `src/presentation/components/insights/` | Three card sets per integration — fleet, people, repositories — each gated on its flag; `detail_links.ts` is the one place a ranked row's link to a detail page is built |
| `src/domain/entities/time_range.ts` | Which windows are offered, bounded by coverage — rolling ranges and calendar months |
| `src/domain/entities/trend_range.ts` | The same two shapes for a detail page, resolving a month through the tables' own `toWindow` so one month cannot mean two windows |
| `src/presentation/components/contributor_rates_card.tsx` | What one person does in a working day, a week and a month — the score's own arithmetic written out — with the team's average under every figure and how far from it the person sits |
| `src/presentation/components/repository_rates_card.tsx` | The same card for a repository's activity, against the fleet's average over its active repositories |
| `src/presentation/components/rate_comparison.tsx` | A figure with its average underneath, and the delta said in words; shared by both averages cards |
| `src/presentation/components/range_picker.tsx` | One control for both, so the two can never disagree; every offered month is in the list by name |
| `src/presentation/hooks/range_selection_context.tsx` | The one selection the tabs share, so a month picked on one is still the month on the next |
| `src/presentation/components/backfill_progress.tsx` | Why wider ranges are not available yet |
| `src/routes.ts` | The route refs, and why a person key travels in the query string rather than a path segment |
| `src/presentation/pages/contributor_detail_page.tsx` / `repository_detail_page.tsx` | One person's and one repository's trend and score, plus — for a person — the repositories they own |
| `src/presentation/components/charts/trend_chart.tsx` | Any column of a summary drawn over the buckets the backend returned |
| `src/presentation/components/score_card.tsx` | A score beside the components it was folded from; the number is never drawn without them |
| `src/presentation/components/trend_range_picker.tsx` | One to six months, bounded by what the backfill reached |
| `src/presentation/hooks/use_trend_window.ts` | The months picked, turned into a window and the bucket `trendBucketFor` implies |
| `src/domain/entities/contributor_trend.ts` | Turns a person's trend points into chart series, with null where a bucket measured nothing, zero where it measured nothing happening, and no point at all for a day off nothing happened on |
| `src/domain/entities/working_days.ts` | What every screen says about the days behind a figure: how many there were, what came off them, what became of work on a day off, and that nobody linked a person's BambooHR account |
| `src/presentation/hooks/use_contributor_trend.ts` / `use_owned_repositories.ts` | The contributor page's two reads |
| `src/presentation/components/owned_repositories_card.tsx` | The repositories a person owns, worst health first, sortable and filterable on every column and paged ten at a time; and what to do when they own none |
| `src/domain/entities/repository_trend.ts` / `src/presentation/hooks/use_repository_trend.ts` | The repository page's series and its one read; a backend 404 reads as "not tracked" rather than as a failure |
| `src/presentation/components/ingestion_reset_button.tsx` | The administrator's reset — the reach and the confirmation; the access it reads is the Router's, asked once for every administrator control |
| `src/presentation/components/productivity_weights_button.tsx` | The administrator's weights editor: every component beside its weight for each role, the share that weight comes to on this install, a restore per role and one save |
| `src/presentation/components/contributor_role_cell.tsx` | What a person is scored as — a chip for everybody, a select for whoever may change it |
| `src/presentation/hooks/use_access.ts` | `/v1/access`, asked once in the Router; unreachable reads as "not an administrator" rather than as an error panel |
| `src/presentation/hooks/use_productivity_weights.ts` | `/v1/productivity/weights`, asked once and again after the editor saves; unreachable reads as the defaults, which is what such a backend scores on |
| `src/domain/entities/reset_reach.ts` | Which reaches a reset offers, in months, each converted to days and bounded by the retention |

### Common (`plugins/code-health-common`)

The wire contract, and the pure functions both sides have to agree on.

| File | Purpose |
|---|---|
| `src/api.ts` | Every request and response shape, and the plugin id both packages register under |
| `src/number_format.ts` | The one place a figure is turned into text — `formatCount`, `formatDecimal`, `formatFixed`, `formatPercent` — in a pinned locale, so the two packages spell one number one way |
| `src/score.ts` | What a score is — a value, the evidence behind it, the components it was folded from — and `combineScore`, which redistributes the weight of anything unmeasured |
| `src/productivity_score.ts` | The per-person components and their nominal weights, which integration each needs, the renormalisation over the configured set, and the fleet's **mean rate per working day** the relative ones are read against; `DEFAULT_PRODUCTIVITY_WEIGHTS` per role, and `parseProductivityWeights`, the one rule a set of weights is accepted by on both sides |
| `src/contributor_role.ts` | The two roles a person can be scored as, their labels and descriptions, and the default — an engineer |
| `src/working_time.ts` | The working days a row's output is divided by, the part of that output held against them (`CountedOutput`), and the sentences both are explained in |
| `src/contributor_rates.ts` | Counted output turned into a rate per working day, per week and per month, null when the window held no working day, and the wording every rate is said in |
| `src/fleet_rates.ts` | The team's mean rate per working day for every row of the person's Averages card, built on `fleetReferenceOf` so the card and the score say one average; and `rateDeltaOf`, how far a rate sits from it |
| `src/repository_rates.ts` | A repository's activity as rates, and the fleet's mean over its active repositories |
| `src/repository_health_score.ts` | The per-repository components, weights and decay constants |
| `src/trend.ts` | The bucketed point shapes, `TREND_MONTHS`, and `trendBucketFor` — day up to 45 days, week beyond |
| `src/ownership.ts` | `OwnershipInfo`, and `ownerEntityRef`, which normalises `spec.owner` exactly as the catalog does |
| `src/identity_exclusion.ts` | The four reasons an account is not a person being measured, with the wording the menu and the chip are built from |
| `src/identity.ts` | Besides the suggestion ranking, `searchDirectoryUsers` — the "like" search the link picker and the backend share, every word matched in any order |
| `src/claude_metrics.ts` | Claude Code token shapes, never a productivity component, and `claudeWindowDays` — the UTC dates a window touches, which every Claude average divides by |

## Decisions worth not re-litigating

- **Claude usage is informational.** `claudeMetrics` never enters productivity components or
  weights. The opt-in `codeHealth.claude` integration uses the organization Admin API, daily UTC
  reports and its own snapshot request budget. Account links and exclusions resolve on read.
  Complete report days replace rows and record collection markers in one database transaction;
  incomplete pagination never overwrites a previous reading. No Claude repository attribution is
  invented. Range reads select UTC dates touched by the range, and Claude averages use that same
  date count rather than dividing a daily report by an hour. See
  `plugins/code-health-backend/docs/claude.md` for the integration contract and limitations.

- **Every figure the plugin prints goes through `number_format.ts`, in a pinned locale.** A figure
  here is read, not parsed: `76604.9` in the monthly column of the Averages card is five digits a
  reader counts before knowing whether it says seventy or seven hundred thousand, and the card
  stacks the team's average under each one, so the comparison it exists for became the counting
  exercise. Grouping is the fix; having one place decide it is what stops the fix drifting, because
  `toFixed`, `toLocaleString` and a bare interpolation were all in use on figures a reader sees
  side by side. The locale is `en-US` rather than the runtime's, and that is the load-bearing half:
  a score component's sentence is built by the **backend** for a trend and by the **browser** for
  the same person's table row, so `toLocaleString()` with no argument lets a server under
  `LANG=de_DE` and a browser under `en-GB` spell one figure two ways on one screen — and every
  noun beside these figures is English anyway. A count is `formatCount`, anything that can carry a
  fraction is `formatDecimal` (throughput, story points, an axis tick at `0.5`), a column that
  wants to align on the point is `formatFixed`, and a percentage is `formatPercent` — grouped too,
  because a share of the team's average has no ceiling and `1110% above the team` is four digits
  nobody reads as eleven times. Durations group their largest unit for the same reason: a
  contributor's summed Sonar debt reaches four figures of working days, and the fleet's coding
  time five figures of hours.

- **The catalog is the only source of repositories.** Nothing is enumerated from a provider API. The
  previous design listed every project and repository in the organisation on every dashboard load,
  which is what produced the Azure DevOps throttling this release exists to fix.
- **Rate-limit headers are read on every response, not only on errors.** Azure DevOps applies
  throttling as *latency on a successful `200`* and sends `Retry-After` and `X-RateLimit-*` before
  it starts delaying. Inspecting them only on failure misses the entire warning.
- **Two Azure DevOps API defaults are overridden explicitly** because both hide most of the data:
  the pull request API returns only *active* requests filtered on *creation* time, and the build
  query's `minTime`/`maxTime` apply to whichever timestamp `queryOrder` names.
- **Azure DevOps branch policies are fetched once per project**, not once per repository. Forty
  repositories in a project used to download one identical payload forty times.
- **The latest Azure DevOps tag is chosen by version comparison.** Its refs API returns tags
  alphabetically with no dates at all, so `$top=1` reliably returned the *oldest* version-like tag.
- **Churn is not comparable across platforms.** GitHub reports added and deleted lines; Azure DevOps
  reports changed files. The line fields stay null there rather than carrying a different unit under
  the same name. Azure DevOps exposes no line count anywhere in its REST API — reconstructing one
  would mean diffing every blob of every commit — so `ContributorSummary.churnUnit` carries the unit
  each row was measured in and the table prints it under the figure. Before that field existed the
  contributors table showed `0 / +0 / -0` for an entire Azure DevOps fleet, which reads as "nobody
  wrote any code" rather than as "the provider never said". The unit is decided by whether the
  provider *reported* the field, never by whether the value came back above zero: a quiet week is a
  real measurement of zero. The unit alone says only that *something* was measured, so the row also
  carries `churnScope` — how many of its commits actually carried a figure in that unit — because an
  unreported commit enters the total as a zero and is indistinguishable from one that changed
  nothing. A window with commits and no surviving figure is therefore scored zero rather than having
  its weight redistributed over the components that were measured, which had made total data loss
  score better than partial loss; and the measured figure is never scaled up to the full commit
  count, since extrapolating from the commits that survived can score above the truth and let
  somebody gain from losing data.
- **Insights is the landing tab.** It is the only tab that answers a question about the fleet rather
  than about one row of it, so it is what someone opening the plugin cold wants first; the two
  tables are the drill-down. Moving it to `/` cost the `insights` sub route, which is the breaking
  change the changelog leads with — an app deep-linking to `/insights` has to move to the plugin
  root, and `codeHealthPlugin.routes.insights` became `routes.repositories`.
- **Documentation and catalog-API grades combine the entity with the repository.** The catalog half
  (`backstage.io/techdocs-ref`, `spec.providesApis`, `spec.type`, `metadata.links`,
  `code-health/api-exposure`) is read by discovery and stored on the repository row, because it
  changes when somebody edits a YAML file rather than on the snapshot's schedule. The repository
  half (a `docs/` tree, an API definition) is read by the daily snapshot. Both fields stay `null`
  until a snapshot exists, because grading on half the evidence reports a gap that is not there.
  `code-health/api-exposure: none` is the owner's word that the component exposes no API of its
  own, and it outranks both inferences — a definition file can be a vendor's, and `spec.type` says
  what a component is rather than whose API it serves — but not `spec.providesApis`, because an API
  the catalog holds is one the entity has.
- **The repository file scan is shallow on purpose** — the root, `docs/` and `api/`. On GitHub the
  three trees ride along in the snapshot's existing GraphQL document and cost no request at all; on
  Azure DevOps it is one listing per repository plus one for each of those directories that exists.
  A recursive walk would be unbounded on a large repository and would cost a different amount on
  each platform, which is exactly what makes a cross-platform metric meaningless.
- **A README does not count as documentation.** Nearly every repository has one, so counting it
  would grade the whole fleet documented. It is still reported as a check, because "has a README and
  nothing else" and "has nothing at all" are different conversations to have with a team.
- **Every source of the snapshot pass spends an allowance of its own.** The enrichers used to draw
  on the ingestion budget before a single repository was captured, and Confluence's caps alone — 500
  version histories, twelve bodies for each of 150 pages, 200 analytics lookups — exceed the default
  500 several times over, so one moderately large space left the repository loop, the only part of
  the pass nothing else can record, with nothing: silently, and for the same tail of repositories
  every night. `SnapshotAllowances` hands the loop and Sonar `ingestion.requestBudgetPerRun` and each
  integration its own `requestBudgetPerRun` (`codeHealth.wakaTime`, `codeHealth.atlassian.jira`,
  `codeHealth.atlassian.confluence`); Confluence's default is derived from its caps (2,700) so the
  caps are reachable rather than nominal. Confluence is two allowances, because its two sweeps' costs
  scale with different things: the per-space reports spend `requestBudgetPerSpace` (40) for each
  space the catalog names, pooled, since their cost scales with the annotation count and a flat
  number sized for the contributor sweep's caps would be spent by twenty annotated spaces before that
  sweep began. The completion line says what each source spent by name,
  and the pass warns — naming the setting — when it left repositories unvisited, when Sonar could not
  be asked about some, or when an integration was *refused* a request. Refused rather than
  exhausted, because an allowance spent to the unit finished, and telling an operator to raise a
  setting that was exactly enough sends them after a problem that is not there.
- **The snapshot loop takes the repositories the last pass never reached first**, ordered by the day
  of each one's most recent snapshot (`listLatestSnapshotDays`): never captured, then oldest capture,
  ties in the store's order. It needs no cursor, because the snapshots record where the last pass got
  to, and it is the same staleness-first rule the ingestion actor follows. The loop also runs
  *before* the WakaTime, Jira and Confluence contributor sweeps: the allowances bound requests, not
  minutes, and the task's timeout is shared, so a sweep that overruns should do so with the day's
  snapshots already stored. Only the per-repository Jira and Confluence figures go ahead of the loop,
  because they ride on the snapshot row itself.
- **Sonar surfaces an exhausted allowance instead of swallowing it.** `SonarqubeEnricher` rethrows
  `BudgetExhaustedError` alone; everything else it still reads as "no Sonar project". The loop then
  stores the snapshot with `sonarMetrics: null`, counts the repository as skipped and warns with the
  count, because a null on a repository that has a project reads as "no project" everywhere else.
- **A Confluence space is queried by the key it was created with, whichever key the annotation or
  `spaceKeys` uses.** Confluence Cloud lets an administrator change a space's key; the new one is the
  space's alias (`currentActiveAlias` in the v2 schema; the parser reads a bare `alias` too), it is
  what the URL shows and so what gets copied into an annotation, and the spaces API resolves it —
  but CQL matches only the original. Whether `keys=` really resolves an alias is the one half of this
  not verifiable from the contract; `docs/confluence.md` lists it among the behaviours to watch on a
  first deployment, and the warning below is its symptom. `resolveSpaces` indexes each answer
  under both keys, every query is built from `keyFor`, and the allow-list is matched by space id
  rather than by spelling. Before this the lookup was indexed by the original key alone, so it missed
  every alias and each count then ran against a key CQL did not know and reported a quiet quarter,
  with nothing said. A key Confluence lists no space for is warned about, with the entities that
  carry it, and still measured in case CQL knows it.
- **Version control measures a person only when an account of theirs came from version control.**
  `commits`, `pullRequestsMerged` and `reviewsGiven` are plain numbers with no way to say "never
  asked", so a row known only to Jira carried `commits: 0`, `meanRate` counted it — it skips null,
  not zero — and the commit mean every real committer was read against sank with each such row.
  `measuredByVersionControl` reads the row's identities, which are the union of the accounts seen in
  the window and everything the directory knows about the person: a linked account that was quiet is
  a measured zero, a quiet window, while a person version control never saw is left out of the
  version-control means and scored unmeasured on commits, pull requests, churn, reviews and the
  pipeline, with "no version-control account is linked to this person" as the reason. The trend's
  zero rows copy the window row's identities, so the rule holds per bucket. Such a person gets
  their components but **no number**: `computeProductivityScore` withholds the value, because
  `combineScore` would otherwise hand the whole version-control weight to whatever else was measured
  — in production a Confluence-only account scored 72 on documentation alone, 8% of the weight, and
  ranked above most engineers. The rule is about the person rather than an evidence floor: a floor
  also blanked a committer's quiet trend buckets, where pull requests and reviews were unmeasured
  for the whole fleet and say nothing about anybody.
- **A day is recorded as fetched only when a window covers it end to end**, so "no activity" and
  "not fetched yet" stay distinguishable and the range picker never offers a period it can only
  answer partially.
- **A cursor moves only after its window is committed.** A failed window is retried rather than
  leaving a hole nothing later would notice.
- **A contributor row is a person, not an account.** Commits arrive under a commit-author address
  or a login, coding time under a WakaTime username, tickets under an Atlassian `accountId`, and
  none of the three matches the others. Keyed by account, one human occupied three rows that each
  held a third of the story. `PersonDirectory` resolves accounts through the link table on *read*,
  never at collection time, which is what makes correcting a link retroactive across every window
  ever collected. An account nobody has linked keys under `<source>:<sourceKey>` and keeps its own
  row — hiding it would hide every bot, every service account and everybody nobody has linked yet,
  which are exactly the rows that show the work is unfinished.
- **An account nobody has linked is not always a person, and the ones that are not are excluded
  rather than hidden.** A fleet carries build services, bots, outside contributors to public
  repositories and people who left last year, and leaving them in is not merely untidy: output is
  scored against the team's *mean* rate in the same window, so an automation that merges two
  hundred pull requests a month drags up the bar every human on the team is then measured against.
  `code_health_identity_exclusions` records `(source, source_key)` with one of four
  reasons — former contributor, open source contributor, automated bot, service or system account —
  and the reason is **required**, because a row disappearing from every table is only reviewable six
  months later if the justification was recorded at the moment somebody decided. The four are a
  closed set for the same reason; free text is not something anybody can audit.
- **An exclusion is a statement about a person, recorded on the account it was made from.**
  `PersonDirectory` keys it by person, so excluding one account of somebody the link table says is
  one human excludes all of them — a leaver's coding time goes with their commits instead of leaving
  a row holding a third of a story, which is the exact failure linking exists to remove. For an
  account nobody has linked the person key *is* the account key, so a bot's exclusion touches
  nothing else. A row that inherited one names the account carrying it and offers no undo, because
  only the row that carries it has anything to undo.
- **An excluded account gets no row rather than a zeroed one.** `accumulateContributors` drops it,
  so it never reaches `fleetReferenceOf`; a row of zeros would still be a name on the contributors
  table and would still take part in the reference everybody is scored against.
- **`measuredEvents` splits the event kinds by what each one measures, and that split is
  load-bearing.** A commit, a pull request and a review are statements about a *person*, so an
  excluded account's are dropped outright — a repository's contributor count is a count of people
  and delivery cadence is a statement about what the team shipped. A build, a release and a tag are
  facts about the repository's machinery that merely carry whoever triggered them, so they **stay**
  and only the credit is stripped (`actorKey`, `actorName`, `actorAvatarUrl` nulled; both
  `aggregateActivity` and `accumulateContributors` already ignore an actorless event). Dropping them
  would do at read time exactly what excluding refuses to do at collection time: a platform
  excluding its build service would zero `builds`, `buildsSucceeded` and `buildsFailed` for every
  repository whose runs are scheduled, release or deployment pipelines — which `attributeMergedWork`
  cannot re-attribute, having no commit to resolve — so `buildSuccessRate` would report "no build
  reached a verdict" and `combineScore` would silently redistribute a tenth of the repository health
  weight, fleet-wide. Excluding an account changes *who is credited*; it must never make a
  repository look like it has no CI.
- **Stored per-person measures need the same rule as the events.** `measuredContributorMetrics`
  filters the WakaTime rows in `list_repository_summaries.ts` and `get_repository_trend.ts`, because
  a repository's coding time is aggregated by *project* rather than by person and so has nowhere
  else to apply it. The contributors path does not need it — `accumulateContributors` resolves every
  row through the directory itself. Without it the two tabs disagree about the same hours: gone from
  the person's row, still on the repository's, and still counted in that project's contributor
  count.
- **Every read that turns events into rows goes through `loadPersonDirectory(store)` and
  `measuredEvents`**; a sixth read that aggregates events without them would leave one view
  measuring a build service that every other view has dropped.
- **Excluding deletes nothing, so including again is retroactive.** The events, the snapshots and
  the per-source measures stay exactly as they were collected and the exclusion is applied when the
  row is built — the same rule the link table follows, and for the same reason. Deleting the rows
  instead would be irreversible, would cost a full re-walk of the provider history to undo, and
  would take the repository counters down with it: a build service's pipeline runs are that
  repository's pipeline runs whoever triggered them. A reset keeps the exclusions, like the links.
- **The Identities screen opens on the accounts nobody has linked.** Those are the only rows that
  need anything done to them, and a fleet's accounts are overwhelmingly already linked — opening on
  the full list means scrolling past ninety rows that need nothing to reach the nine that do.
  Excluded rows are still listed, dimmed: they are the one kind of row that appears nowhere else in
  the plugin, so hiding them here would leave a build service taken out of the figures with nothing
  anywhere able to say it had been, and no way to put it back.
- **An audit exists for a question a column filter cannot ask.** The table's filter vocabulary is a
  substring match or an equality select, and the four columns carrying the facts somebody managing a
  fleet actually asks about are exactly the ones that need something else: "no owner" is the
  *absence* of a value — and `ownerNameOf` returns the empty string there, which no text matches
  and which the filter row converts to `undefined` anyway — "not `main`" is a *negation*,
  "non-compliant" is *either* of two colours, and "no pipeline" was a boolean readable only inside
  the compliance chip's tooltip. Every one of those gaps was already on screen and none of them was
  selectable, so a reader could see sixteen blank owner cells and had no way to list them.
  `REPOSITORY_AUDITS` holds one predicate per gap and `filterByAudits` dispatches through a lookup
  by id, so adding an audit is adding an entry rather than editing the dispatch. The division of
  labour with the columns is the rule to keep: an audit answers "which repositories have this gap",
  a column filter answers "which value does this column have". Absence and negation belong in the
  chips; picking `master` out of the branches the fleet actually uses belongs in the column.
- **The chips intersect, and they reset the page by hand.** Every other filter on the table narrows,
  so a set of chips that widened would make the two kinds of control disagree about what picking
  more of them does — and each chip carries its own count, so the populations are legible one at a
  time without a union. They filter the `data` handed to `useTable` rather than going through
  TanStack's own column filter state, which means nothing resets the page index for them: a reader
  on page three who ticks an audit matching four repositories would be left looking at an empty
  table under "3 / 1". `resetPage` is called from the toggle and from the clear.
- **An audit's count is taken before the audits are applied, and after the archived and fork
  toggles.** Before, so the number beside a chip is the size of that population and does not
  flicker as other chips are picked; after, so an archived repository nobody owns is not reported as
  outstanding work on a screen that is not showing it. The "N of M repositories" line is what
  reports the intersection. A chip nothing matches is still drawn — a zero is a statement about the
  fleet worth having on screen — but disabled, because selecting it could only empty the table; one
  already selected stays enabled whatever its count, so a selection is always undoable by the
  control that made it.
- **A missing `complianceStatus` is never a failing one.** `pipelineExists === false` is a
  measurement and `complianceStatus === null` is the absence of one, so a repository no snapshot has
  reached has an *unknown* pipeline rather than a missing one — the same rule `combineScore` follows
  for an unmeasured component. That is why the `no-pipeline` audit and the CI filter's
  `no-pipeline` option both read `=== false`, and why "Never measured" is its own chip rather than
  folded into the others. On a fresh install it is the whole fleet until the first nightly pass.
- **An unmeasured default branch is the empty string, and it is not a wrong branch.**
  `RepositorySummary.defaultBranch` is typed `string`, but the backend folds an unknown one into
  `""` rather than into null: `TrackedRepository.defaultBranch` starts null at discovery, only
  `ingest_repository_history.ts` fills it in, and `unsnapshotted` in
  `repository_summary_builder.ts` writes `repository.defaultBranch ?? ""`. Both the audit and
  `DefaultBranchCell` therefore have to guard it. Without that, a fresh install reports its entire
  fleet as being on the wrong branch — on the very rows the "Never measured" chip is counting, two
  chips contradicting each other with the one actionable gap buried in a count of everything — and
  the cell draws an amber warning chip with no label in it. A repository whose ingestion never
  learned a branch, an empty one or one whose provider call failed, would stay flagged
  indefinitely. `""` is also kept out of the branch filter's options, since it is not a branch the
  fleet uses.
- **The expected default branch is configuration, not a constant.** It is the one expectation the
  plugin holds that is a convention rather than a measurement, and `"main"` was hardcoded in
  `DefaultBranchCell` — so a fleet standardised on `master` or `trunk` had every row flagged, which
  is an audit nobody reads. `codeHealth.expectedDefaultBranch` is read by `readCodeHealthConfig`,
  threaded through `DashboardPage`, and used by both the column's warning chip and the audit, so the
  two can never disagree. A blank value falls back rather than flagging the whole fleet.
- **A select filter reads in the words its badge uses, and every table reads one list.**
  `FilterOption` lets a select carry a label distinct from the value it filters on, because the
  stored values are colours and state names: the Compliance filter offered `red` and `yellow` while
  the chip one cell away said "Non-compliant" and "Partial", leaving the reader to pair them up.
  Every select that can be blank also offers "Not measured", which needed no new filter logic — the
  accessors folded null to a sentinel all along and the rows were unreachable only because nothing
  offered them. The CI filter's literal `all` option went with this: the filter row already draws a
  blank "All" for every column, so the select was offering "All" and "all".
  The lists live in `columns/filter_options.ts`, not in each table. `repository_table.tsx` and
  `owned_repositories_card.tsx` render the same facts through the same `DataTable`, and while each
  wrote its own options out they agreed only until one was corrected — a reader who filters
  Compliance by "Non-compliant" on the tab and clicks into a person has to find that same word on
  their card. `matchesCiFilter` is shared for the same reason: the duplicated predicate is the
  shape the two drifted apart in, and each table keeping its own chain is how the card ended up
  four values behind. The per-column wording is pinned by a test on both.
- **The Default Branch filter is a select over the branches present, and the Owner filter is not.**
  A branch select is built from the data because free text could only find a branch the reader had
  already guessed at, and the distinct set is four or five names. Owner stays a text field: the
  distinct owners on a large fleet run to dozens, and a select would lose the substring search that
  makes "plat" find "Platform". Absence is the chip's job on both.
- **A cell assertion has to say it means a cell.** Several filters now carry the same words and
  numbers their columns' cells do — a branch name, "Passed", "Compliant" — and every audit chip
  carries a count, so a document-wide `getByText` matches more than one node. `TableBody` carries
  `data-testid="tableBody"` and the table tests query `within` it.
- **Every table pages through one control, and the control is always drawn.** `PaginationControls`
  takes the TanStack table and renders the page size, the page and the two arrows on the
  repositories, contributors and identities tables and on the owned-repositories card. It used to
  appear only past the first page, which on any fleet with more repositories than people read as
  "the repositories table paginates and the contributors table does not", and left nobody a way to
  ask for a shorter page. The sizes are one list, `PAGE_SIZE_OPTIONS`, so a size picked on one table
  is on offer on the next; the card opens on ten rather than twenty-five because it shares its page
  with a dozen charts.
- **`dataTableFeatures` registers two sort functions that no column names, and both are needed.**
  TanStack Table 9 does only what a table registers, and a column that sets no `sortFn` sorts on
  `"auto"`, which looks `alphanumeric` and `text` up in that registry. Leave them out and nothing
  fails: the comparison falls back to character codes, so `repo-10` sorts before `repo-2` and every
  capital before every lowercase letter. The compiler checks only the functions a column names, so
  `data_table.test.tsx` is what holds these two in place.
- **The link picker searches the directory; it never enumerates it into the browser.** The field on
  an unlinked Identities row is an Autocomplete over the row's likely matches plus whatever
  `GET /v1/identities/users?q=` returns for the text typed, asked through `useDirectorySearch` only
  once the typing pauses and only for two characters or more. The backend enumerates the directory
  once per query and filters it with `searchDirectoryUsers` — the catalog's filter API matches whole
  values, not substrings, and the listing already enumerates the directory for its suggestions on
  the same screen — and the route answers an empty query with nobody rather than the first page of
  everybody. The Link button enables only for a picked user or text that parses as a **user**
  reference: a bare name sent to the backend comes back as a refusal the reader cannot act on, and
  a pasted `group:default/platform` parses but names nobody a link can attach to — `LinkIdentity`
  refuses any kind but `user`, and `getUsersByRef` skips any entity that is not a `User` rather
  than dressing a group up as one. The empty-search wording says "no match found" and offers the
  pasted reference, never "nobody in the directory matches": the read behind it is capped at
  `MAX_DIRECTORY_USERS`, so on a very large tenant a person can exist and not be returned. A sort or a filter
  on the identities table resets the page asynchronously (TanStack queues it), so a test that sorts
  and then counts rows has to wait.
- **A numeric column opens on its highest figure, and the unmeasured sit after the measured either
  way.** On the owned-repositories card every nullable column carries `measuredFirst`, a sorting
  function that folds the direction in — TanStack multiplies a sorting function's answer by minus one
  for a descending sort, so "after" has to be said as "before" there. The health column alone sets
  `sortDescFirst: false`: the card opens worst first, and the first click on the heading has to turn
  that around rather than switch the sorting off, which is what the numeric default would do from an
  ascending start.
- **The Averages cards compare against the average the backend sent, never one the browser worked
  out.** `GetContributorTrendResponse.fleet` is `contributorFleetRatesOf(windowRows, days)`, built on
  the very `fleetReferenceOf` the headline score reads, so the team column on the card and the
  sentence behind a score component are one figure printed twice; the two rows the score never
  reads, pull requests opened and pipeline runs, are the only means computed there. A mean taken
  over nobody is `null` on the card where the score's reference folds it to zero, because the card
  has to tell "nobody has WakaTime linked" from "the team never opens an editor".
  `GetRepositoryTrendResponse.fleet` is `repositoryFleetRatesOf` over `ListRepositorySummaries.run`
  for the same window — the table's own rows, archived ones left out — and is `null` when the
  command was built without that reader. The plugin wires that reader **without the catalog**:
  the mean never reads an owner's name, and resolving every distinct owner's profile would be
  the one part of the tab's read a detail page does not already pay for. The rest is the same
  database read the repositories tab performs on every load, and a per-window cache was rejected
  because every read here serves from the database so that a link or an exclusion shows on the
  next request. The client reads an absent `fleet` from an older backend as
  `null`, and both cards then print the figures alone and say no average was sent. The delta is
  `rateDeltaOf`: a signed share of the average, `null` against zero or nothing, and said in words —
  "25% above the team" — so no reader has to remember which way a minus sign points.
- **A native `select` with a label needs `InputLabelProps={{ shrink: true }}`.** It always renders
  whichever option is current, so Material UI reading its empty value as an empty field draws the
  label straight across the option text — which is what put "Source" on top of "All sources" on the
  Identities toolbar. Every `TextField select` with `SelectProps={{ native: true }}` and a `label`
  carries the shrink.
- **Only an e-mail match links automatically.** It is the same rule the catalog itself uses to
  decide who a `User` is. Everything weaker — a shared local part, an identical display name, a
  username resembling a name — is *offered* as a ranked suggestion and applied only when a person
  confirms it, because two people who share a surname would silently become one contributor and a
  merge nobody asked for is far harder to notice than a row that stayed separate. A manual link is
  never overwritten by the automatic rule; the store enforces that rather than trusting callers,
  since reconciliation runs on every ingestion pass.
- **The same name on another domain is the same person only where the operator says so.**
  `codeHealth.identities.equivalentEmailDomains` names the domains, and is empty by default. The
  account's own address is tried first, and the equivalent ones settle it only while they lead to one
  user. It works in both directions, because either side of a domain change can be the one that has
  not moved yet.
- **An automatic link follows a renamed user, and never gives up a link it cannot replace.** A
  directory that names people after their address renames them when it changes, which left their old
  accounts on a row of their own. Discovery looks up the user of every automatic link and moves those
  whose user is gone, but only onto a user the address matches: somebody who left keeps the row their
  work was always on. The person's role is stored under the old name too, so it is assigned under the
  new one first, or a lead would be scored as an engineer from the next read on. The pass after
  ingestion skips all of it, because it runs every few minutes.
- **The catalog is asked about addresses a hundred at a time.** `getEntities` sends its filter in the
  URL, and Node answers 431 once the URL and the headers pass 16 KB, which is between 250 and 300
  addresses. The refusal is of the whole lookup, so in one piece a company of that size had nobody
  linked at all. The test for it runs the real client against a real server.
- **Integration columns are gated on configuration, not on data.** `/v1/capabilities` reports which
  integrations the backend was configured with, and each column group is a *factory* the table calls
  only when its flag is set. Inferring it from whether a row carries a value cannot tell a
  switched-off integration from one that is on and has not collected yet, and it makes a freshly
  configured install look broken until the first nightly pass. The one exception is the WakaTime AI
  column group, which is gated on the data as well — opting out of the AI figures is a supported way
  to run WakaTime, and a screen of em dashes reads as a fault rather than a choice.
- **WakaTime members hang off a dashboard, not off the organisation.** There is no
  `/orgs/{org}/members`; the path is `/users/current/orgs/{org}/dashboards` → `/members` →
  `/members/{memberId}/summaries`, and members are addressed by their **member id** rather than
  their username. Getting that wrong returns empty summaries for everybody rather than failing.
- **WakaTime is stored a day at a time; the whole window is re-read every run.** `summaries` answers
  for an arbitrary span in one request per member, so asking for thirty days costs exactly what
  asking for one costs — and re-reading repairs a day collected while somebody's editor was offline.
  The AI figures come from `durations`, which takes a single date, so they cost one request per
  member per day, are opt-in, and catch up a few days per run. AI history therefore accumulates
  forwards rather than being backfilled, and a chart of it starting in the middle is the design.
- **A repository's coding time is derived on read, never stored on the snapshot.** WakaTime measures
  a person and a *project*; the time a repository received is the sum of what its people logged
  against the matching project, which is a question about a window rather than about the day the
  snapshot was taken.
- **Jira is stored per day, Confluence per window.** Jira's enricher fetches the window's issues
  once and slices them arithmetically, so a per-day breakdown costs nothing. Confluence's written
  volume walks a page's version bodies, so slicing it per day would multiply the walks by the length
  of the window — its figures describe a trailing window, and the columns say so rather than leaving
  a reader to assume. Jira's days are cut in the working time zone, and every stored row names the
  hours it covers. That is all `dropMovedJiraRows` needs when the setting changes: a row whose hours
  the pass counted on another day goes, or its tickets would count twice, once of them on a weekend.
  Nothing else is ever taken off a stored day. A pass speaks only for what it read, and a project
  leaves the passes with the last repository naming it, or is cut short by its budget, while the
  tickets people closed there were closed all the same. So a ticket that changes hands after it was
  counted can stay on the row of whoever had it before. Keeping one part per project in a day does
  not fix that, and was tried: components overlap, projects are renamed, and no ticket can be taken
  back out of a sum. It takes storing the tickets themselves. Each issue is tallied once, since a
  project and a component of it can both be annotated and both searches return the component's.
- **Sonar, compliance and badge history cannot be backfilled.** No provider reports what they looked
  like last March, and the `sonarqube` plugin exposes no measures-history passthrough. Those series
  begin at the first snapshot after installation, and the UI has to say so.
- **Merged work is credited to whoever did it, never to whoever merged it.** Both providers stamp
  the merger on everything a merge produces — the squash commit Azure DevOps authors as whoever
  pressed *Complete*, the merge commit GitHub authors as the merger and loads with the whole pull
  request's diff, the post-merge pipeline run both report as requested by the merger. Read at face
  value, the person who completes most pull requests looks like the author of everything.
  `attributeMergedWork` is the single place the correction lives, and both collectors feed it:
  a squash commit goes to the pull request's author; a merge commit is dropped, whether a pull
  request produced it or a `git merge` did, because its diff is the sum of the commits it joins; a
  rebase is left alone; a build follows the commit it built. These figures are read as a measure
  of people, so a collector that stores what the provider stamped is a bug, not a simplification.
- **The commits a merge commit brought in are fetched from the pull request.** They keep the dates
  they were committed on, so the branch history for the day of the merge never returns them, and
  the day they were committed was fetched before they were on the branch. Dropping the merge
  commit without this would make the work vanish from everybody's row. They are stored under their
  own dates and deduplicated by identifier against the history; a squash or a rebase needs none of
  it.
- **Azure DevOps reports no parent count on any list endpoint**, so a commit no pull request names
  is recognised as a merge commit by its message — only the forms git writes itself. Its own
  `Merged PR 123:` subject is written on squash commits too and proves nothing; the pull request's
  `completionOptions` decides, with no options meaning the plain merge Azure DevOps performs by
  default, and an unrecognised strategy keeping the stamp rather than guessing.
- **A review is a vote on somebody else's pull request.** The author's own vote is not one, and an
  Azure DevOps reviewer who was added and never voted did not review anything.
- **The pipeline success rate divides by the runs that reached a verdict.** A run cancelled because
  a newer push superseded it, or skipped by a path filter, is neither a success nor a failure, and
  under a workflow that cancels in-progress runs it would otherwise be most of the denominator.
- **Sonar on a contributor row sums over the repositories the person committed to or merged into.**
  Sonar measures a project; reviewing or building in a repository does not put a hand on its code,
  and counting either put every repository's bugs on the row of whoever reviews the most — which is
  usually the person who also merges the most. Every Sonar heading on the table says so.
- **Upgrading re-walks the history, once.** The rows stored before the attribution fix are wrong in
  exactly the way it corrects and cannot be repaired in place, because the facts it needs were never
  stored. The migration resets every *tracked* repository's cursors and removes what the walk
  re-collects; releases and tags stay, and a repository that left the catalog keeps its history
  because nothing would ever put it back.
- **A score is never drawn without its components.** A bare `62` on a person's row is an accusation
  with no evidence, and a bare `71` on a repository's is a figure nobody can act on. Every score
  carries what was measured, the share of the total it held and the sentence explaining how it was
  read, and `ScoreCard` renders them beside the number rather than behind it. A view that shows only
  `score.value` is a bug, not a compact rendering.
- **Output is a rate against the fleet's *mean* rate; reliability and quality are absolute.**
  Commits, merged pull requests, churn and reviews are divided by the person's own working days and
  read against the mean rate across the people the component could be measured on, with twice that
  mean scoring full marks — so a quiet month for the whole team is a quiet month rather than
  everybody's failure, and there is no invented "forty commits is a good month" to argue with.

  **The mean, not the maximum.** Against the top figure one person having an extraordinary month
  pushed every colleague down for reasons that had nothing to do with them, and a single automation
  nobody had excluded yet could flatten a whole team at once. Against the mean, keeping pace scores
  half, doubling it scores full, and an outlier moves the reference by its share of the headcount
  rather than setting it outright.

  **A rate over the person's own working days**, neither a total nor a rate over the window. The
  denominator used to be the days the window spans, the same for everybody, so it cancelled out of
  the ratio and every absence landed on the score: a month of leave in a quarter took a third off
  everything the person had done in the other two. `workingDays` is the weekdays the window holds,
  less that person's company holidays and approved leave, and never counts a day that has not
  happened. The days come from a calendar and an HR system, **never from the person's activity**: a
  per-person *active*-day denominator was weighed and stays rejected, because one day worked and two
  commits made would read as twice as productive as a steady month. Tenure is still not corrected
  for and must never be described as though it were — somebody who joined halfway through a window
  is divided by all of its working days. Somebody with no working day in the window has no score
  rather than a zero, and no rates either.

  **An integration's figure is divided by the working days it was read for**, which are not the
  window's: `codingDays`, `ticketDays` and `documentationDays` stand beside `workingDays`. Coding
  time and tickets are stored a day at a time, so the last twenty-four hours, one working day by the
  clock, hold two days of them, and the last hour holds a whole one. The day of the last pass counts
  once more than half of it had passed, and until then a working day leaves the count together with
  what was done on it so far; a day off is never in it, so its work does not wait. A share of the day
  was weighed instead and is wrong: a pass at midnight would put a weekend's coding over the first
  seconds of a Monday. WakaTime leaves a row for every day it answers for, coded on or not, so a
  person's days are the ones with a row in any of their accounts. That holds nobody to the months
  before it was connected, nor to the weeks since they left its dashboard. Jira leaves a row only
  where something happened, so its days run from the start of the window to its last pass.

  The mean is **pooled**: `workingRate` divides everybody's output by everybody's working days
  instead of averaging each person's own rate. The two were one number while everybody was divided
  by the same window. They are not any more, and the average of rates would let one commit made on
  the only day somebody was in weigh as much as a colleague's whole month. It skips rows the
  component was never measured on, days and all, rather than counting them as zeros: a maximum
  ignores a wrong zero, a mean is moved by every one of them. `FleetReference.days` is the window's
  length and stands in only for a row with no `workingTime`, which is a row from an older backend.
  A pipeline success rate and a quality gate mean the same thing whoever else is on the team, so
  those are read against themselves, over everything the person ran and touched. Churn is only ever
  compared inside its own unit — `churnUnit` decides which reference a row is measured against, and
  a lines figure is never held up against a files figure.

  **A bucket's fleet is the window's people.** On a person's trend every bucket is read against the
  mean in that bucket, but the mean is taken over everybody the whole window measured, with a zero
  row for anyone quiet in the bucket — the same zero row the person the page is about is given for
  a bucket they were absent from. Taken over the active only, each bucket's mean sits above the
  headline's and the "Score over time" line sits under the number it claims to be. A zero row keeps
  churn and every integration null, so it is a measured nothing for commits, pull requests and
  reviews and stays out of every mean nothing was recorded for. It carries the working days that
  person had in the bucket, so a colleague on leave for the whole week brings nothing and no days
  to be nothing over, and does not lower the bar for whoever was in.
- **Work on a day off counts on top of a full week, and is left out of any other.** A day off adds
  nothing to the denominator, so counting its work always would pay for moving a Tuesday to a
  Saturday, and never counting it would hide somebody who gave a release their weekend.
  `weighDaysOff` decides per person and per Monday-to-Sunday week: when every working day of the
  week shows activity, all the work of its days off counts and the rate goes up; when one passed
  with nothing to show, the day off stood in for it, its work is left out, and the missed weekday
  stays in the denominator. A week with no working day at all has no full week to come on top of,
  so work done in the middle of a long leave is left out too. A day still going on is not missed
  yet, and neither is one of which leave covers half or more.

  The row's own totals never move: `commits` still says everything that happened.
  `ContributorWorkingTime.counted` carries the part held against the working days beside them, for
  the score, the averages and the fleet's mean, and `extraDaysCounted` and `extraDaysLeftOut` are
  what let a card say where a weekend went.

  The two halves of the rule ask for different proof on purpose. A *weekday* counts as worked on
  any sign at all — a commit, a pull request opened or closed, a review, coding time, a ticket
  touched, a run they started on a branch — because the rule takes work away from somebody, and a
  day is only called missed when no source saw them. A *day off* counts as worked only on their own
  acts. A build of the default branch proves neither: a nightly schedule goes on building
  somebody's last commit through their whole holiday. Nor does a run a colleague started, by tagging
  a release or running it again: it is credited to the author of the commit it built, and the
  collectors keep who asked for it as `requestedBy`. On GitHub that is `triggering_actor`, because
  `actor` stays the same when somebody else runs it again.
- **What lands on a day off was not necessarily done on it.** Both providers date things by the
  merge: a squash or a rebase stamps its commits with the moment of the merge, and Azure DevOps
  reports no time for a vote, so a review carries the moment its pull request closed. Read at face
  value, a colleague merging on a Saturday would put Saturday work on somebody who finished on
  Thursday, and merging during somebody's leave would take their work away. `Closings` finds the
  pull request behind such a date. Opened before that run of days off began, it is work done at
  work and always counts, whatever the week looked like. The same goes for a ticket that somebody
  else moved to done, because Jira credits the assignee. A rebase writes all of its commits anew and
  names only the last, so the others are matched by the minute, and only for a merge that can have
  written them: after a merge commit, a squash or an abandoned pull request, a commit dated on a day
  off was made on it.
- **A person's days are cut in one configured time zone.** `codeHealth.workingTime.timeZone`
  defaults to UTC, and UTC stops being harmless the moment weekends matter: a Friday evening in the
  Americas is already Saturday there. It is one zone for the whole install; a zone per person is
  not modelled. The working calendar, both contributor reads with their buckets, and Jira's day
  rows use it. Repository trends and the fleet cadence stay on UTC days, so their buckets can
  differ from a person's by those hours; Claude reports UTC dates that nothing can cut again; and
  WakaTime's rows keep the day WakaTime put them on. Snapshots and Confluence's rows are stored
  under the UTC date of their pass and are looked up by UTC date, or of an evening in the Americas
  the newest ones would be missing.
- **A person's charts leave out the days off nothing happened on.** Drawn as a zero, a weekend made
  a daily chart fall to the axis every Saturday and a fortnight of leave looked like a collapse.
  `seriesOf` drops such a bucket per chart, so a Saturday with one review stays on the Reviews chart
  and leaves the Commits chart, while a working day with nothing on it stays a real zero. The score
  line drops every bucket without a working day, because it has no score there. Totals are never
  scaled up: a week with two days of leave sits below its neighbours and its tooltip says why. A
  repository's charts leave nothing out, because a repository has no days off.
- **A BambooHR pass stores a whole answer or nothing.** Part of one says that people were at work
  when nobody knows whether they were, so a failed request, a login page or a list that breaks off
  ends the pass and keeps what is stored. BambooHR also leaves out what the key's owner may not see
  instead of refusing, so an answer with leave for one person or nobody never replaces the stored
  leave of more than that, nor does one with leave for fewer than half of the people stored. Where
  it cannot be told who a holiday is for, the day is given: one withheld by mistake is a working
  day somebody is marked down for.
- **Leave is read from the requests and from the who's-out calendar, and both are needed.** A key
  is shown the requests its owner may see, for a manager those of their own reports, and nothing
  says that the rest were left out. The calendar has everybody's, in whole days, without the kind
  and without the people who have left. They share the request's id, so the hours win wherever
  there are any and a kind that is ignored does not come back through the calendar. The newer
  `/api/v1/whos-out` is no replacement: it leaves out the same requests.
- **Of a day off, only its length and whether it was a holiday are kept.** The kind of leave is
  read, because `ignoredTimeOffTypes` could not work otherwise, and dropped on the spot. Reasons,
  notes and approvers are never stored, logged or sent to a browser, and an error's own text is
  logged only when the plugin wrote it, since a provider's error can quote an employee record.
- **The Identities tab counts BambooHR's unlinked accounts instead of listing them.** Every other
  source reports an account because somebody used it, so an unlinked one is work for the screen.
  BambooHR names the whole company, and listing it would bury the rows that need a decision. The
  source filter lists them, and one that was linked or excluded stays.
- **Whole weeks are read around a window, and nothing outside it reaches a row.** Whether a
  Saturday counts is a statement about the five days before it, so a range opening on that Saturday
  has to give the answer a range holding the week gives. `loadContributorActivity` reads from the
  Monday on or before the window to the Sunday on or after it, decides, and clips every slice back.
  Leave alone is read from further back, from the earliest opening of a pull request closed in those
  weeks: whether it was opened before somebody left depends on when they left, not on where the range
  opens.
  A read scoped to one repository carries no `workingTime`: one repository is not where anybody
  spends a whole day, and its events cannot tell a missed weekday from one spent on another.
- **A window's last day is the day before `to` when `to` is midnight.** The events query is
  half-open on instants, but snapshots and the per-day WakaTime and Jira rows are read by inclusive
  day, and a calendar month resolves to a `to` at the first instant of the next month. Converting
  that with `toDay` read the first of October into September — one snapshot and one day of measures
  the window never covered — in the tables, on both detail pages and in the last bucket alike.
  `lastDayOf` in `day.ts` is the one conversion every read uses, and `bucketsInWindow` uses it too.
  Both take the time zone the days are cut in, and midnight means midnight there.
- **The productivity score follows the same integration rule its columns do.** Coding time, tickets
  resolved and documentation written join it on the same relative terms as output, and how much of
  somebody's resolved work stayed resolved joins it as an absolute; each exists only where its
  integration is *configured*, which `computeProductivityScore` is told through
  `IntegrationCapabilities` rather than reading off whether a row carries a value. The weights in
  `PRODUCTIVITY_COMPONENTS` are therefore **nominal** — 1.40 with everything on — and
  `productivityComponentsFor` renormalises them over the enabled set, so commits carry 0.2/1.4 on a
  full install and exactly 0.2 on one with nothing configured. Every sentence that names the
  components or their shares is built from that function, because a heading with "commits 20%" typed
  into it would be wrong on most installs and wrong in a way nobody would notice. Unmeasured is
  still distinct from absent: an account nobody has linked says so by name ("no Jira account is
  linked to this person"), which is the one cause of a missing figure somebody can go and fix.
  Documentation written is the exception to "in the same window": Confluence is stored per window,
  not per day, so that component is divided by the working days of Confluence's trailing window, its
  detail names that window rather than the range picked, and the per-bucket scores on a person's
  page are folded with Confluence switched off — otherwise the "Score over time" line would sit
  permanently below the headline it claims to be.
- **What was not measured is left out, never scored as zero.** A repository with no Sonar project
  has an unknown quality gate, not a failing one; somebody whose pipeline never ran has no success
  rate, not a bad one. `combineScore` drops an unmeasured component and shares its weight among the
  rest, and `evidence` reports how much of the total survived — which is what stops a score resting
  on one component passing for one resting on all of them. Defaulting a missing figure to zero would
  turn "we do not know" into "they did badly", on rows people are evaluated by.
- **Only a configured administrator whom the permission framework also allows may reset the
  ingestion, or change how the score is read.** `codeHealth.administrators` is empty by default, so
  a fresh install is read-only for everybody, and `code-health.ingestion.reset` (the reset) or
  `code-health.scoring.manage` (the weights and the roles), both from
  `@backstage/plugin-permission-common`, registered by the backend and exported from its package,
  can be denied by a policy or the RBAC plugin on top of that. Both must allow: the configuration is
  where the plugin names its administrators, the permission framework is where an organisation
  states a rule about them, and neither stands in for the other. Two permissions rather than one,
  because a reset costs a day of provider requests and changes nothing about what a row says, while
  the weights and the roles cost nothing and change what every row says — an organisation may well
  want the platform team holding the first and an engineering manager the second. The frontend asks
  `/v1/access` once, in the Router, before drawing any control, but every route authorises again on
  every request — a button the browser did not draw is not an access control.
- **A person is scored as an engineer or a lead, and the role decides the weights.** Read on one
  set, a lead who spent the month reviewing looked like an engineer who wrote nothing, which is the
  opposite of what the row is for. `DEFAULT_PRODUCTIVITY_WEIGHTS.engineer` is the set the score
  always had; `.lead` turns it around — reviews 0.40 of a base install's score and output a
  quarter, reliability and quality left where they were because a failing pipeline means the same
  thing whoever's row it lands on, documentation doubled and coding time halved where those are
  on. Both sets add up to 1.00 with no integration and 1.40 with all three, so switching a role
  changes how the score is shared and never how much there is. Everybody is an engineer until an
  administrator says otherwise, because a fleet has far more engineers than leads. The role travels
  on `ContributorSummary.role`, and `computeProductivityScore(summary, reference, capabilities,
  weightsByRole)` folds the row through its own role's set, so the table in the browser and the
  trend on the backend fold the same number as long as both hold the same weights — which is why
  `GET /v1/productivity/weights` answers everybody, not only administrators. The weights are
  nominal, so an administrator's set is renormalised over the configured integrations exactly as
  the defaults are, and a component weighted at zero stays in the workings with no say.
- **A role is stored under the row's key and resolved through the directory on read.** A role is
  a statement about a person, recorded under the person key the row carried when it was assigned
  — a catalog reference for somebody linked, `<source>:<account>` for an account nobody has
  linked. `PersonDirectory.roleOf` resolves an account-keyed subject through the link table, so a
  role given before a link follows the account onto the linked row and a role given to a person
  reaches every account of theirs; newest `assignedAt` wins, unlike an exclusion, because a role
  describes what somebody does *now*. `AssignContributorRole` verifies the key names a catalog
  user or an observed account before writing, for the same reason a link is verified: a role on a
  key nothing carries changes no row and the administrator would have no way to tell. There is no
  "clear" write — making somebody an engineer again is the same statement as never having said
  anything, made the same way. `loadPersonDirectory` reads the roles beside the links and the
  exclusions; a directory built without them scores a lead as an engineer on one screen and not
  the next.
- **A role's weights are stored whole or not at all, and restoring the defaults deletes the row.**
  `parseProductivityWeights` is the one rule on both sides: every component named, every weight a
  finite number of zero or more, at least one above zero. The route refuses anything else with a
  400 rather than filling a gap in, because a partial set stored would be weights the
  administrator never saw; the store skips a row that fails the same rule on the way out, so a
  payload that lost a component reads as that role on its defaults rather than as a score folded
  from half a set. Restoring a role's defaults deletes its row rather than writing the defaults
  back, so a later release's better defaults reach an install that never customised the role.
- **The contributors table opens on the score, highest first, with the unscored last either
  way.** It is the column the table exists to answer, and a reader looking for the strongest
  quarter should not have to find and click it; churn used to lead, which put whoever moved the
  most lines first whatever the rest of their row said. The unscored sort last through
  `sortUndefined: "last"` on an accessor that folds a null score to `undefined` — above the lowest
  score a dash reads as a top ranking, below it as a failing grade, and on the opening column it
  would be the first thing a reader saw.
- **An owner is shown as a person or a team, not as a slug.** `spec.owner` is a reference, and a
  directory that names its users after their address turns the repositories table's owner column
  into a page of `e.silva_example.com`. The owning entity's `spec.profile` — which `Group` entities
  carry as well as `User` ones — is resolved on *read* by `getEntityProfiles`, bounded by the
  *distinct* owners of the tracked set rather than by the rows, so two hundred repositories sharing
  a handful of teams cost one small query per dashboard load. Resolved on read rather than stored by
  discovery, because a name and a photograph change in the directory without anything in the
  repository's YAML moving. The slug stays as the fallback and the column sorts and filters on
  whichever name is actually rendered — a column that filters on a hidden string is one whose
  results nobody can predict.
- **A detail page offers calendar months, through the tables' own resolver.** Somebody who has just
  read "September" on the Contributors tab and clicked into a person has to be able to ask the same
  question about them. `trendWindowOf` delegates a month to `toWindow`, so one month cannot resolve
  to two different windows depending on which screen it was picked from.
- **Ownership comes from `spec.owner`, with group ancestry.** Discovery stores the entity's owner on
  the repository row (`owner_ref`, normalised the way the catalog normalises it, so a bare `team-a`
  and `group:default/team-a` match), and a person owns a repository when its owner is their `User`
  entity or a group they belong to, parents included — `memberOf` then `childOf`. That is how
  Backstage decides ownership everywhere else, and inventing a second answer would make the plugin
  disagree with the catalog page next to it. An account nobody has linked owns nothing, because
  ownership is a fact about the catalog and an unlinked account has no entity there.
- **The person key travels in the query string, the repository id in the path.** A person key is
  `user:default/jane` for somebody linked and `vcs:jane@acme.com` for an account nobody has, and
  both carry characters a path segment has to encode. React Router decodes a segment *before* it
  matches, so an encoded slash splits the key into two segments and the route stops matching
  entirely — the page then 404s for exactly the people who have been linked properly. A query value
  survives the round trip intact.
- **Insights keeps only what is about the fleet; the rankings moved to their tables.** At a glance,
  delivery cadence and fleet test coverage stay, with a section per configured integration. Top
  contributors, review load and most active repositories now sit above the contributors table, and
  documentation, catalog APIs and fleet health above the repositories table. A ranking is a way
  *into* a row, so a tab away from the rows it ranks made a reader carry a name across the screen by
  hand; the entries now link to the plugin's own detail pages. **Every optional integration is split
  on the same line**, into a fleet part, a people part and a repository part: WakaTime's hours by
  person and by repository, Jira's two rankings of people and its three views of a backlog, and
  Confluence's authors and its documentation rot all leave Insights for the tab that lists the rows
  they name, while the KPI cards stay. Each part is still gated on `capabilities.<integration>`
  alone, and each carries its own empty and not-measured wording — the Jira notice in particular is
  written three times rather than once, because a reader on the Contributors tab should not have to
  open Insights to learn that no entity carries a `jira/project-key` annotation.
- **A Backstage bump leaves the `@backstage/*` ranges under `dependencies` where they are.**
  `backstage.json`, the lockfile and the dev dependencies follow the newest release. A runtime range
  is a floor, and it moves only when it cannot reach that release or when the code needs something
  only the new release has. A raised floor makes an app on the previous release install a second copy
  of the framework under the plugin, and extension data refs and React contexts do not reliably cross
  copies, so raising one is a breaking change — which the move to `1.57` was, because the old ranges
  could not reach it. `backstage-cli versions:bump` raises every range to its target: put the runtime
  ones back after running it, then re-resolve the lockfile with `yarn up -R '@backstage/*'`, which
  leaves the manifests alone. `plugin-catalog-node` admits two majors for the same reason; `4.0.0`
  ships the code of `3.0.0`, and only its dependency ranges and `engines` moved.

## Conventions

- **snake_case** for all file names
- **No `any`** — use `unknown` with type narrowing
- TypeScript **6.0**, the newest `@typescript-eslint` accepts. `7` replaces the compiler API that it
  and `rollup-plugin-dts` call, so linting and building both fail under it
- **BDD tests** with `// given`, `// when`, `// then` blocks
- **No mock libraries.** Hand-rolled doubles in `test/doubles/`, builders in `test/builders/`
- Material UI **v4** (`@material-ui/core`), matching `@backstage/core-components`
- React **18** alone. `17` is out because `@backstage/frontend-plugin-api`, which the plugin depends
  on, does not accept it, and because the `InfoCard` of Backstage `1.58` renders through
  `@backstage/ui`, which calls hooks `17` lacks. No Backstage range accepts `19`, which also removed
  the `findDOMNode` that Material UI v4 calls, so no page of the plugin renders on it
- Express **4**, which is what `@backstage/backend-defaults` mounts this router in. The types of
  `httpRouter` and `httpAuth` are Express 4's, so a router built with `5` does not compile against them

## Testing

Coverage thresholds are enforced repo-wide in the root `package.json` at 95% lines/statements, 92%
functions and 88% branches. `backstage-cli repo test` splits the root `jest` block: keys Jest accepts
per project (`collectCoverageFrom`, `roots`) are forwarded to every package and then overridden by
that package's own block; the rest (`coverageThreshold`, `coverageReporters`) stay global. Per-package
exclusions therefore live in each `package.json`, because their paths resolve against `<package>/src`.

Where the interesting tests live:

- **The store** runs against a real database via `TestDatabases`, with the real migrations applied.
- **Collectors and the gateway** run against a real `http.createServer`, so the query strings they
  build are parsed by an actual HTTP stack.
- **The plugin** runs through `startTestBackend` with `supertest`.

Ingestion is held to a **manual trigger** in the plugin tests. Left on a schedule it would start
immediately under `startTestBackend` and issue real requests to `api.github.com`.

Do not add a `collectCoverageFrom` exclusion to make a threshold pass; write the test instead.

### Jobs that skip on purpose

- `code-check > quality:basic-checks` is gated on `github.event_name == 'pull_request'`, so it never
  runs on a push to `main`. On a pull request it does run, and it fails unless the branch is rebased
  on `main` **and** the branch added a changelog fragment under `.changes/unreleased/`. On a
  `bump/*` branch the same check flips and demands an updated `CHANGELOG.md` instead.
- `management > report:sonarqube` is gated on a non-empty `sonar_host` input, which
  `.github/workflows/default.yaml` does not pass. The repository forwards `SONAR_TOKEN` but has no
  SonarCloud project, so enabling the input would turn a skip into a failure.

`tests > test:all` also emits a warning annotation about a missing `vite.config.ts`. That comes from
`davelosert/vitest-coverage-report-action` in the shared workflow, which hardcodes the path; the
action still reads the Jest `coverage-summary.json` correctly and the job passes. Do not add a
`vite.config.ts` to silence it — this project has no Vite in its toolchain.

### The quality gate runs no dependency's build script

The shared workflow installs with `yarn install --immutable --mode=skip-build`, so no dependency's
lifecycle script runs as the CI user, and nothing here needs one. The store tests open a real SQLite
database through `TestDatabases`, and `better-sqlite3` 13, which Backstage `1.58` brings, ships its
native binary for every platform inside the package.

Up to version 12 an install script fetched or compiled it, and this repository passed
`install_run_scripts: true` to the shared workflow for it. If every `KnexCodeHealthStore` test ever
fails with "Could not locate the bindings file", a dependency needs its build script again: that
input appends `yarn rebuild` to the install.

### `trivy.yaml`

Trivy's misconfiguration walk skips `node_modules`. A devDependency chain
(`@backstage/backend-test-utils` → `testcontainers` → `dockerode` → `ssh2` → `cpu-features`) vendors
a C library whose own CI `Dockerfile`s would otherwise be scanned as though this repository wrote
them. Scoping the walk keeps those checks armed for a `Dockerfile` this repository might genuinely
add later, which suppressing the findings by id would not.

## Release

CI runs `rios0rios0/pipelines/.github/workflows/yarn-library.yaml` on every push and pull request.
There is no deployment target — the artifacts are three npm packages.

Releasing is [AutoBump](https://github.com/rios0rios0/autobump)'s job: `autobump .` reads the
pending chlog fragments under `.changes/unreleased/`, derives the version, compiles them into a dated
section of `CHANGELOG.md`, writes that version to all four `package.json` files, regenerates
`yarn.lock`, branches `chore/bump-x.x.x`, and opens the PR.

**Requires AutoBump 3.0.3 or newer** — the first release carrying project-layer refresh
(rios0rios0/autobump#348, merged 2026-09-03). `refresh: true` lives in this repository's
`.autobump.yaml`, under `languages.typescript`, beside the pattern that makes it necessary, and
nothing has to be set in your own `~/.autobump.yaml`. On anything older a project file's
`refresh: true` is warned about and dropped, and the release comes out with the stale lockfile
described below.

That is a change from 3.0.0, where `refresh` was read from a project's own file only when it was
`false` and an enable had to come from your `~/.autobump.yaml`. Releases 2.3.0, 3.0.0 and 4.0.0 all
predate the change and each needed the lockfile repaired by hand.

**If you still carry a `refresh_commands` block in `~/.autobump.yaml`, delete it.** The operator's
configuration is decoded strictly and recognises the removed key by name — leaving it there does not
degrade the release, it aborts every one, with a message naming the replacement. A *project* file,
by contrast, is lenient: an unknown key there is ignored.

1. No `-c` is needed any more. AutoBump reads the operator's configuration from `$HOME` only; the
   working directory is not searched, so this file can no longer be mistaken for it. It is the last
   of four configuration layers and is merged on top of the operator's rather than replacing it.
   Note what that does *not* imply: being last, this file would win an ordering contest, so the
   operator's veto is not an ordering rule. AutoBump records an explicit `refresh: false` in the
   operator's own configuration as a refusal that no later layer may overturn — see
   `rios0rios0/autobump#348`. Writing nothing is not a refusal, which is why the `true` set here
   works by default.
2. `.autobump.yaml` exists because AutoBump's TypeScript defaults know one version file. Here that is
   the private workspace root, which is never published, so `plugins/*/package.json` is appended.
   Without it a release ships three packages still claiming the previous version, and
   `delivery-publish`'s tag-versus-`package.json` guard fails all three.
3. That file's **second** pattern moves the caret range the frontend and the backend declare on
   `-common`, and moving it desynchronises `yarn.lock` — see the section below. The version bumps
   themselves are lockfile-neutral, because Yarn records a workspace as `0.0.0-use.local` and never
   writes its version into the lockfile at all.
4. The bump level comes from the fragments: one created with `chlog new --breaking`
   (`breaking: true`) is major, an `Added` fragment minor, everything else patch. A breaking change
   explained only in the body counts for nothing — the kind alone never makes a major.
5. The merge commit must keep `chore/bump-x.x.x` or `chore(bump): ...version to x.x.x` — that string
   is what the pipeline matches on.
6. On merge, `delivery-release` (from the shared workflow) cuts the tag and GitHub Release, and
   `delivery-publish` (in `.github/workflows/default.yaml`) publishes each package to npm.

### The lockfile the bump desynchronises

The frontend and the backend declare a caret range on `-common`, and `.autobump.yaml` moves it on
every release so the three published packages install as a matched set. That exact string is also a
**resolution descriptor** in `yarn.lock` (the selector for the workspace package):

    "@rios0rios0/backstage-plugin-code-health-common@npm:^X.Y.Z, @rios0rios0/backstage-plugin-code-health-common@workspace:plugins/code-health-common":

AutoBump rewrites version files with regular expressions, and without a refresh it does not run a
package manager, so the lockfile is left behind. Every CI job then starts with
`yarn install --immutable`, which refuses:

```
YN0028: The lockfile would have been modified by this install, which is explicitly forbidden.
```

The whole gate goes red, and so would `delivery-publish` after a merge — the release is blocked, not
merely noisy. `2.3.0`, `3.0.0` and `4.0.0` each hit it before the refresh below was in place;
`3.0.0`, for one, was repaired by a follow-up commit on the bump branch (`96149eb`).

**The fix is `refresh: true` under `languages.typescript` in this repository's `.autobump.yaml`**,
which regenerates `yarn.lock` inside the bump commit:

```yaml
languages:
  typescript:
    refresh: true
```

It is set there rather than in the operator's file because the staleness is a fact about this
workspace's build — caused by the second `version_files` pattern three lines below it — not a
preference of whoever happens to be releasing. Anyone who releases this repository gets it.

AutoBump owns the command: it detects Yarn from `packageManager` in `package.json` and runs
`yarn install --mode=update-lockfile`, which skips the link step entirely, so no package lifecycle
script runs. It also passes `YARN_IGNORE_PATH=1`, because Yarn's launcher would otherwise exec
whatever `yarnPath` in a repository's own `.yarnrc.yml` names.

**It is turned on from this repository's `.autobump.yaml`, and that took two changes to AutoBump.**
The key used to be `refresh_commands` and it carried the argv — an executable run with the release
credentials — so AutoBump could not honour one from a repository it had merely discovered.
`rios0rios0/autobump#338` replaced the argv with a flag and built-in recipes, which closed half of
that: what runs is now a compile-time constant. The other half was *whether* anything runs at all,
and that stayed with the operator — a project file could write `refresh: false` to switch the
refresh **off**, never on.

`rios0rios0/autobump#348` closed the second half by distinguishing *which* restricted layer is
speaking rather than treating all three as one population. The defaults AutoBump fetches over the
network still cannot turn a refresh on; a repository's own committed, reviewed file can, because a
stale lockfile is a fact about that repository's build and the repository is the party that knows
it. The argv stays AutoBump's either way, so the flag says only whether the command runs.

So the setting lives here, beside the `version_files` pattern that makes it necessary, and holds for
everyone who releases this repository rather than only for whoever remembered to configure it. You
keep the veto, though not by ordering — this file is the later layer. AutoBump records an explicit
`refresh: false` in your own configuration as a refusal that no later layer may overturn, so it
holds against the `true` set here. Writing nothing is not a refusal, which is what lets the setting
here work without any action from you.

On an AutoBump that predates `rios0rios0/autobump#348`, or if the refresh is ever turned off, the
lockfile has to be regenerated by hand after AutoBump has opened the PR and checked you back out to
`main`:

```bash
git fetch origin && git checkout chore/bump-X.Y.Z
yarn install --mode=update-lockfile
git add yarn.lock && git commit --amend --no-edit
git push --force-with-lease
```

`--mode=update-lockfile` resolves without linking, and `^X.Y.Z` resolves against the local workspace,
so it does not go looking for a version that is not on npm yet. It is the same command AutoBump runs.

`delivery-publish` is repo-local because publishing to a registry is not part of any of the shared
`*-library.yaml` workflows. It runs as a matrix over the three package directories, only after the
quality gate passes, publishes with `npm publish --provenance` so each tarball is attested to the
workflow run, and no-ops when a version is already on the registry — which is what makes the
tag-push recovery path safe to re-run.

A tag push runs the workflow file **as it exists at that tag**, not the one on `main`. A tag cut
before a change to `.github/workflows/default.yaml` therefore keeps running the old job forever, and
re-pushing it cannot pick the change up. That is why `1.0.0` — cut before OIDC landed, when the job
still read a non-existent `NPM_TOKEN` — was published from a second tag, `v1.0.0`, placed on the
commit that carried the new workflow; the version guard accepts it because it compares `${TAG#v}`
against `package.json`. Both tags are kept: the provenance attestation references `refs/tags/v1.0.0`,
so deleting it would leave the attestation pointing at a ref that no longer exists.

### Authentication — trusted publishing (OIDC)

**There is no `NPM_TOKEN` secret, and there must not be one.** The job authenticates with npm
through OIDC trusted publishing: GitHub mints a short-lived id-token for the run, npm exchanges it
for a credential scoped to this repository and this workflow file, and nothing long-lived is ever
stored. This is not merely preferable, it is the only automated path with a future — npm revoked all
classic tokens in December 2025, capped write-scoped granular tokens at 90 days, and 2FA-bypass
tokens (the only kind usable unattended) lose the ability to publish around January 2027.

**Each package name needs its own trust entry, and the package has to exist before you can create
one.** The endpoint is package-scoped — `POST /-/package/<name>/trust` — so a name npm has never seen
returns `E404`, whatever the credentials. npm has no pending-publisher concept the way PyPI does.
That makes the first publish of a new name a chicken-and-egg problem: CI cannot publish it without a
trust entry, and the trust entry cannot exist without the package. It is broken by publishing once by
hand, then creating the entry, after which every later release comes from CI.

`1.0.1` recorded the opposite ("a package does not need to exist first"). That was wrong, and cost a
release cycle when `-backend` and `-common` both returned `E404` on `2.0.0`.

```bash
npm login                                                  # 2FA, 2-hour session
npm trust github @rios0rios0/backstage-plugin-code-health \
  --file default.yaml \
  --repo rios0rios0/backstage-plugin-code-health \
  --allow-publish
npm trust github @rios0rios0/backstage-plugin-code-health-backend \
  --file default.yaml --repo rios0rios0/backstage-plugin-code-health --allow-publish
npm trust github @rios0rios0/backstage-plugin-code-health-common \
  --file default.yaml --repo rios0rios0/backstage-plugin-code-health --allow-publish
npm trust list @rios0rios0/backstage-plugin-code-health    # verify
```

The workflow is named with `--file`, not `--workflow`, and `--allow-publish` has to be passed or the
entry is created without the permission CI needs. Both `npm trust` and the OIDC exchange require npm
11.5.1 or newer — check `npm --version` before blaming the trust entry, because a version manager's
default npm is easily older than the system one and reports `npm trust` as an unknown command.

The bootstrap publish must drop `--provenance`. Provenance is only generated inside supported CI, so
that flag fails on a workstation; the one hand-published version is therefore unattested, and that is
the price of creating the name. Keep it off the release: publish a throwaway version under a
non-`latest` dist-tag, create the trust entry, let CI publish the real one with provenance, then
deprecate the throwaway. Publishing the release itself by hand would leave the version everybody
installs as the only unattested one there is.

Publishing must be pinned to the `rios0rios0/backstage-plugin-code-health` repository and the
`default.yaml` workflow filename. Both halves of that pin are load-bearing: renaming the workflow
file breaks publishing, and so does renaming the repository, because the OIDC token's `repository`
claim is matched against a stored string that no rename updates. `npm trust` has no update verb —
only `github` to create, `list` and `revoke --id` — so a rename is handled by adding an entry for the
new name and revoking the old one. That is what the `code-health` → `backstage-plugin-code-health`
rename required.

For a stricter posture, a trust relationship can be made **stage-only**: CI then runs
`npm stage publish`, the version is held privately, and a maintainer releases it with
`npm stage approve <stage-id>` under 2FA. That trades the hands-off release for a human checkpoint;
the current setup publishes directly.

<!-- chlog:start -->
## Changelog (chlog) — MANDATORY

If the repository you are working in uses chlog (a `.chlog.yaml` or `.chlog.yml`
config file, or a `.changes/` directory, exists at the project root), the
following is binding and ALWAYS applies: whenever you make ANY change, you MUST
create a changelog fragment as part of the same change — automatically, without
being asked, before committing.

- Do NOT edit CHANGELOG.md directly; it is generated from fragments.
- Create the fragment with:
  `chlog new --kind <Kind> --body '<past-tense description>'`
- Write an apostrophe inside the single-quoted body as `'\''`.
- Valid kinds: Added, Changed, Deprecated, Removed, Fixed, Security
- Choose the kind that best matches the change (e.g., new feature → Added,
  bug fix → Fixed, behavior change → Changed, removal → Removed, security fix → Security).
- If the change is backward-INCOMPATIBLE with the public API (a breaking
  change), you MUST add the `--breaking` flag:
  `chlog new --kind <Kind> --breaking --body '<past-tense description>'`.
  This is the ONLY thing that triggers a major version bump — the kind alone
  never does (per SemVer, major = incompatible change). When unsure whether a
  change breaks compatibility, ask the user instead of guessing.
- Fragments are YAML files in `.changes/unreleased/`; stage them with your commit.
- `chlog check` fails the build when a fragment is missing — never skip it.
<!-- chlog:end -->
