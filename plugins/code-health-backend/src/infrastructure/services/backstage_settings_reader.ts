import {
  readSchedulerServiceTaskScheduleDefinitionFromConfig,
  type LoggerService,
  type SchedulerServiceTaskScheduleDefinition,
} from "@backstage/backend-plugin-api";
import { parseEntityRef, stringifyEntityRef } from "@backstage/catalog-model";
import type { Config } from "@backstage/config";
import { IANAZone } from "luxon";
import {
  DEFAULT_BAMBOOHR_REQUEST_BUDGET_PER_RUN,
  type BambooHrSettings,
} from "../../domain/entities/bamboohr_settings";
import type { ConfluenceSettings } from "../../domain/entities/confluence_settings";
import {
  DEFAULT_CONFLUENCE_MAX_ANALYTICS_LOOKUPS,
  DEFAULT_CONFLUENCE_MAX_PAGES_FOR_VOLUME,
  DEFAULT_CONFLUENCE_MAX_PAGES_PER_RUN,
  DEFAULT_CONFLUENCE_REQUEST_BUDGET_PER_RUN,
  DEFAULT_CONFLUENCE_REQUEST_BUDGET_PER_SPACE,
  DEFAULT_CONFLUENCE_STALE_AFTER_DAYS,
} from "../../domain/entities/confluence_settings";
import { parseChunkDays } from "../../domain/entities/day";
import {
  DEFAULT_JIRA_MAX_ISSUES_PER_PROJECT,
  DEFAULT_JIRA_REQUEST_BUDGET_PER_RUN,
  jiraSettingsFrom,
} from "../../domain/entities/jira_settings";
import {
  DEFAULT_ATLASSIAN_HISTORY_DAYS,
  DEFAULT_ATLASSIAN_MAX_RESULTS_PER_RUN,
  DEFAULT_BACKFILL_CHUNK,
  DEFAULT_CONCURRENCY_PER_HOST,
  DEFAULT_DISCOVERY_SCHEDULE,
  DEFAULT_ENTITY_FILTERS,
  DEFAULT_INGESTION_SCHEDULE,
  DEFAULT_REQUEST_BUDGET_PER_RUN,
  DEFAULT_RETENTION_DAYS,
  DEFAULT_SNAPSHOT_SCHEDULE,
  DEFAULT_WAKATIME_AI_DAYS_PER_RUN,
  DEFAULT_WAKATIME_BASE_URL,
  DEFAULT_WAKATIME_HISTORY_DAYS,
  DEFAULT_WAKATIME_REQUEST_BUDGET_PER_RUN,
  DEFAULT_WORKING_TIME_ZONE,
  type CodeHealthSettings,
  type EntityFilter,
} from "../../domain/entities/ingestion_settings";

const readSchedule = (
  config: Config | undefined,
  key: string,
  fallback: SchedulerServiceTaskScheduleDefinition,
): SchedulerServiceTaskScheduleDefinition => {
  const scheduleConfig = config?.getOptionalConfig(key);
  if (!scheduleConfig) return fallback;
  return readSchedulerServiceTaskScheduleDefinitionFromConfig(scheduleConfig);
};

const readPositiveNumber = (
  config: Config | undefined,
  key: string,
  fallback: number,
): number => {
  const value = config?.getOptionalNumber(key);
  if (value === undefined || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.floor(value);
};

/** Trailing slashes are stripped so a path can always be appended verbatim. */
const readBaseUrl = (config: Config | undefined, key: string): string | null => {
  const value = config?.getOptionalString(key)?.trim();
  return value === undefined || value === "" ? null : value.replace(/\/+$/u, "");
};

const readStringList = (config: Config | undefined, key: string): readonly string[] => {
  const value = config?.getOptionalStringArray(key);
  return value === undefined ? [] : value.filter((entry) => entry.trim() !== "");
};

/**
 * The cost caps the Confluence sweep obeys.
 *
 * Read as their own block because they bound work rather than describing a
 * credential: a site with fifty thousand pages and a site with fifty want very
 * different ceilings, and neither wants the Jira ones.
 */
const readConfluenceSettings = (config: Config | undefined): ConfluenceSettings => ({
  staleAfterDays: readPositiveNumber(
    config,
    "staleAfterDays",
    DEFAULT_CONFLUENCE_STALE_AFTER_DAYS,
  ),
  maxPagesPerRun: readPositiveNumber(
    config,
    "maxPagesPerRun",
    DEFAULT_CONFLUENCE_MAX_PAGES_PER_RUN,
  ),
  maxPagesForVolume: readPositiveNumber(
    config,
    "maxPagesForVolume",
    DEFAULT_CONFLUENCE_MAX_PAGES_FOR_VOLUME,
  ),
  maxAnalyticsLookups: readPositiveNumber(
    config,
    "maxAnalyticsLookups",
    DEFAULT_CONFLUENCE_MAX_ANALYTICS_LOOKUPS,
  ),
  requestBudgetPerRun: readPositiveNumber(
    config,
    "requestBudgetPerRun",
    DEFAULT_CONFLUENCE_REQUEST_BUDGET_PER_RUN,
  ),
  requestBudgetPerSpace: readPositiveNumber(
    config,
    "requestBudgetPerSpace",
    DEFAULT_CONFLUENCE_REQUEST_BUDGET_PER_SPACE,
  ),
});

const BAMBOOHR_HOST_SUFFIX = ".bamboohr.com";
const BAMBOOHR_SUBDOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;

/**
 * The company's BambooHR site, from its subdomain or from its address.
 *
 * Both are accepted because the address is what an operator has in front of
 * them: `acme`, `acme.bamboohr.com` and `https://acme.bamboohr.com/` are one
 * company. The site is rebuilt from the subdomain rather than used as typed,
 * so the API key can only ever be sent to BambooHR.
 */
const readBambooHrSite = (
  config: Config | undefined,
  logger: LoggerService | undefined,
): string | null => {
  const entered = config?.getOptionalString("companyDomain")?.trim() ?? "";
  if (entered === "") return null;

  const [host = ""] = entered.toLowerCase().replace(/^https?:\/\//u, "").split("/");
  const subdomain = host.endsWith(BAMBOOHR_HOST_SUFFIX)
    ? host.slice(0, -BAMBOOHR_HOST_SUFFIX.length)
    : host;
  if (BAMBOOHR_SUBDOMAIN.test(subdomain)) return `https://${subdomain}${BAMBOOHR_HOST_SUFFIX}`;

  logger?.warn(
    `ignoring \`codeHealth.bambooHr.companyDomain\` ${entered}: it is not a BambooHR subdomain, ` +
      "so holidays and leave are not collected",
  );
  return null;
};

const readBambooHrSettings = (
  config: Config | undefined,
  logger: LoggerService | undefined,
): BambooHrSettings => ({
  baseUrl: readBambooHrSite(config, logger),
  apiKey: config?.getOptionalString("apiKey")?.trim() || null,
  ignoredTimeOffTypes: readStringList(config, "ignoredTimeOffTypes").map((type) => type.trim()),
  requestBudgetPerRun: readPositiveNumber(
    config,
    "requestBudgetPerRun",
    DEFAULT_BAMBOOHR_REQUEST_BUDGET_PER_RUN,
  ),
});

/**
 * The zone people's days are read in.
 *
 * A name nobody recognises falls back to UTC with a warning rather than
 * stopping the plugin: every figure is still right in UTC, and only the day a
 * late evening belongs to moves.
 */
const readTimeZone = (
  config: Config | undefined,
  logger: LoggerService | undefined,
): string => {
  const entered = config?.getOptionalString("workingTime.timeZone")?.trim() ?? "";
  if (entered === "") return DEFAULT_WORKING_TIME_ZONE;
  if (IANAZone.isValidZone(entered)) return entered;

  logger?.warn(
    `ignoring \`codeHealth.workingTime.timeZone\` ${entered}: it is not an IANA time zone name, ` +
      `so working days are read in ${DEFAULT_WORKING_TIME_ZONE}`,
  );
  return DEFAULT_WORKING_TIME_ZONE;
};

/**
 * The administrators, as full entity references.
 *
 * `spec.owner`-style shorthand is accepted for the same reason the catalog
 * accepts it — an operator writes `jane`, not `user:default/jane` — and
 * defaults to a user rather than a group, because the list names people far
 * more often than teams. A malformed entry is skipped with a warning rather
 * than aborting the plugin's startup: one typo in a list of five must not take
 * the dashboard down for everybody, and the warning is what makes the entry
 * that stopped working findable.
 */
const readAdministrators = (
  config: Config | undefined,
  logger: LoggerService | undefined,
): readonly string[] => {
  const configured = readStringList(config, "administrators");

  return configured.flatMap((entry) => {
    try {
      return [
        stringifyEntityRef(
          parseEntityRef(entry.trim(), {
            defaultKind: "user",
            defaultNamespace: "default",
          }),
        ),
      ];
    } catch {
      logger?.warn(
        `ignoring \`codeHealth.administrators\` entry ${entry}: it is not an entity reference`,
      );
      return [];
    }
  });
};

/** Labels with a dot between them, which is all a name has to be to stand after an `@`. */
const EMAIL_DOMAIN = /^[^\s@.]+(?:\.[^\s@.]+)+$/u;

/**
 * The e-mail domains the organisation uses side by side.
 *
 * `@acme.com` is read as `acme.com`. An entry that is no domain is skipped with
 * a warning, for the reason a malformed administrator is.
 */
const readEquivalentEmailDomains = (
  config: Config | undefined,
  logger: LoggerService | undefined,
): readonly string[] => {
  const domains = readStringList(config, "identities.equivalentEmailDomains").flatMap((entry) => {
    const domain = entry.trim().toLowerCase().replace(/^@/u, "");
    if (EMAIL_DOMAIN.test(domain)) return [domain];

    logger?.warn(
      `ignoring \`codeHealth.identities.equivalentEmailDomains\` entry ${entry}: it is not a domain`,
    );
    return [];
  });
  return [...new Set(domains)];
};

const readEntityFilters = (config: Config | undefined): readonly EntityFilter[] => {
  const filters = config?.getOptional("catalog.entityFilter");
  if (!Array.isArray(filters) || filters.length === 0) return DEFAULT_ENTITY_FILTERS;

  const parsed = filters.filter(
    (filter): filter is EntityFilter =>
      typeof filter === "object" && filter !== null && !Array.isArray(filter),
  );
  return parsed.length > 0 ? parsed : DEFAULT_ENTITY_FILTERS;
};

/**
 * Reads the `codeHealth` block, filling in defaults for everything absent.
 *
 * Provider credentials are intentionally not read here. They come from the host
 * application's `integrations` configuration, so an operator who has already
 * configured Backstage for GitHub or Azure DevOps configures nothing further.
 *
 * The logger is optional so this stays callable from a test that only cares
 * about the numbers; all it reports is a value that was read past because it
 * is malformed.
 */
export const readCodeHealthSettings = (
  rootConfig: Config,
  logger?: LoggerService,
): CodeHealthSettings => {
  const config = rootConfig.getOptionalConfig("codeHealth");
  const ingestion = config?.getOptionalConfig("ingestion");
  const atlassian = config?.getOptionalConfig("atlassian");

  return {
    administrators: readAdministrators(config, logger),
    identities: { equivalentEmailDomains: readEquivalentEmailDomains(config, logger) },
    bambooHr: readBambooHrSettings(config?.getOptionalConfig("bambooHr"), logger),
    workingTime: { timeZone: readTimeZone(config, logger) },
    claude: {
      enabled: config?.getOptionalBoolean("claude.enabled") ?? false,
      apiKey: config?.getOptionalString("claude.apiKey")?.trim() || null,
      historyDays: Math.min(365, Math.max(1, readPositiveNumber(config?.getOptionalConfig("claude"), "historyDays", 90))),
      requestBudgetPerRun: Math.max(1, readPositiveNumber(config?.getOptionalConfig("claude"), "requestBudgetPerRun", 500)),
    },
    ingestion: {
      entityFilters: readEntityFilters(config),
      retentionDays: readPositiveNumber(ingestion, "retentionDays", DEFAULT_RETENTION_DAYS),
      backfillChunkDays: parseChunkDays(
        ingestion?.getOptionalString("backfillChunk") ?? DEFAULT_BACKFILL_CHUNK,
        1,
      ),
      requestBudgetPerRun: readPositiveNumber(
        ingestion,
        "requestBudgetPerRun",
        DEFAULT_REQUEST_BUDGET_PER_RUN,
      ),
      concurrencyPerHost: readPositiveNumber(
        ingestion,
        "concurrencyPerHost",
        DEFAULT_CONCURRENCY_PER_HOST,
      ),
      schedule: readSchedule(ingestion, "schedule", DEFAULT_INGESTION_SCHEDULE),
      discoverySchedule: readSchedule(
        ingestion,
        "discoverySchedule",
        DEFAULT_DISCOVERY_SCHEDULE,
      ),
      snapshotSchedule: readSchedule(ingestion, "snapshotSchedule", DEFAULT_SNAPSHOT_SCHEDULE),
    },
    sonar: {
      enabled: config?.getOptionalBoolean("sonar.enabled") ?? false,
    },
    wakaTime: {
      organization: config?.getOptionalString("wakaTime.organization") ?? null,
      dashboard: config?.getOptionalString("wakaTime.dashboard") ?? null,
      apiKey: config?.getOptionalString("wakaTime.apiKey") ?? null,
      baseUrl: readBaseUrl(config, "wakaTime.baseUrl") ?? DEFAULT_WAKATIME_BASE_URL,
      historyDays: readPositiveNumber(
        config?.getOptionalConfig("wakaTime"),
        "historyDays",
        DEFAULT_WAKATIME_HISTORY_DAYS,
      ),
      includeAiMetrics: config?.getOptionalBoolean("wakaTime.includeAiMetrics") ?? false,
      aiDaysPerRun: readPositiveNumber(
        config?.getOptionalConfig("wakaTime"),
        "aiDaysPerRun",
        DEFAULT_WAKATIME_AI_DAYS_PER_RUN,
      ),
      requestBudgetPerRun: readPositiveNumber(
        config?.getOptionalConfig("wakaTime"),
        "requestBudgetPerRun",
        DEFAULT_WAKATIME_REQUEST_BUDGET_PER_RUN,
      ),
    },
    atlassian: {
      baseUrl: readBaseUrl(config, "atlassian.baseUrl"),
      email: config?.getOptionalString("atlassian.email") ?? null,
      apiToken: config?.getOptionalString("atlassian.apiToken") ?? null,
      maxResultsPerRun: readPositiveNumber(
        atlassian,
        "maxResultsPerRun",
        DEFAULT_ATLASSIAN_MAX_RESULTS_PER_RUN,
      ),
      historyDays: readPositiveNumber(
        atlassian,
        "historyDays",
        DEFAULT_ATLASSIAN_HISTORY_DAYS,
      ),
      jira: {
        // Defaulted on rather than off: configuring the site is the whole of the
        // work, and an operator who pastes an Atlassian token wants both
        // products. Switching one off is the exception, so it is the flag.
        enabled: config?.getOptionalBoolean("atlassian.jira.enabled") ?? true,
        storyPointsField: config?.getOptionalString("atlassian.jira.storyPointsField") ?? null,
      },
      confluence: {
        enabled: config?.getOptionalBoolean("atlassian.confluence.enabled") ?? true,
        spaceKeys: readStringList(config, "atlassian.confluence.spaceKeys"),
      },
    },
    jira: jiraSettingsFrom(
      {
        historyDays: readPositiveNumber(
          atlassian,
          "historyDays",
          DEFAULT_ATLASSIAN_HISTORY_DAYS,
        ),
        jira: {
          enabled: config?.getOptionalBoolean("atlassian.jira.enabled") ?? true,
          storyPointsField:
            config?.getOptionalString("atlassian.jira.storyPointsField") ?? null,
        },
      },
      {
        filter: config?.getOptionalString("atlassian.jira.filter") ?? null,
        maxIssuesPerProject: readPositiveNumber(
          atlassian?.getOptionalConfig("jira"),
          "maxIssuesPerProject",
          DEFAULT_JIRA_MAX_ISSUES_PER_PROJECT,
        ),
        requestBudgetPerRun: readPositiveNumber(
          atlassian?.getOptionalConfig("jira"),
          "requestBudgetPerRun",
          DEFAULT_JIRA_REQUEST_BUDGET_PER_RUN,
        ),
      },
    ),
    confluence: readConfluenceSettings(atlassian?.getOptionalConfig("confluence")),
  };
};
