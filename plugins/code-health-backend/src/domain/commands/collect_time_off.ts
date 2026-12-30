import type { LoggerService } from "@backstage/backend-plugin-api";
import { addDays, toDay } from "../entities/day";
import { ProviderRequestError } from "../entities/provider_errors";
import { BudgetExhaustedError } from "../entities/request_budget";
import type { TimeOffDay } from "../entities/time_off";
import type { CodeHealthStore } from "../repositories/code_health_store";
import type { IdentityObserver } from "../services/identity_resolver";
import type { EnrichmentContext } from "../services/snapshot_enricher";
import {
  UnreadableTimeOffError,
  type TimeOffEnricher,
  type TimeOffHarvest,
  type TimeOffWindow,
} from "../services/time_off_enricher";

export interface CollectTimeOffOptions {
  readonly store: CodeHealthStore;
  readonly enricher: TimeOffEnricher;
  readonly identities: IdentityObserver;
  /** How far back to read, which is as far as any other history is kept. */
  readonly retentionDays: number;
  /** IANA name of the zone people's days are read in. It decides what day it is. */
  readonly timeZone: string;
  readonly logger: LoggerService;
}

/**
 * How many people a key can see that may not see anybody else: its owner.
 *
 * BambooHR leaves out what the owner may not see instead of refusing, so an
 * answer about one person, or about nobody, is what a missing permission looks
 * like.
 */
const OWNER_ALONE = 1;

/** Everybody the harvest is about, those nobody could tell apart included. */
const employeesIn = ({ identities, unrecognisable }: TimeOffHarvest): number =>
  identities.length + unrecognisable;

/**
 * Why a pass failed, in words that cannot carry anything out of an answer.
 *
 * An error is described only when its text is known to be the plugin's own. A
 * provider error holds the response, and a database error quotes the row it
 * could not write, name and e-mail included.
 */
const reasonFor = (error: unknown): string => {
  if (error instanceof ProviderRequestError) {
    const { status } = error;
    return status === 401 || status === 403
      ? `BambooHR answered HTTP ${status}, so check the API key and what its owner may see`
      : `BambooHR answered HTTP ${status}`;
  }
  if (error instanceof BudgetExhaustedError) return "the request allowance ran out";
  if (error instanceof UnreadableTimeOffError) return error.message;
  return "BambooHR could not be reached, or its answer could not be stored";
};

/**
 * Stores who was away on which day, so that nobody is measured against days
 * they were not there to work.
 *
 * The whole retained window is read on every pass. It costs the same few
 * requests as reading one day would, and leave is seldom settled when it is
 * first seen: it is approved after the fact, moved, or called off. Every day is
 * replaced whole, which is what makes leave that was called off go away.
 *
 * The window ends tomorrow, because the pass runs once a day and by the time
 * the next one does, people are already reading a day this one had yet to see.
 *
 * A pass that fails leaves everything as it was. It says so in the log and
 * never throws, because the sweeps after it have nothing to do with it.
 */
export class CollectTimeOff {
  constructor(private readonly options: CollectTimeOffOptions) {}

  async run(now: Date, context: EnrichmentContext): Promise<void> {
    if (context.signal?.aborted) return;

    const { store, enricher, identities, retentionDays, timeZone, logger } = this.options;
    const today = toDay(now, timeZone);
    const window = { from: addDays(today, -retentionDays), to: addDays(today, 1) };

    try {
      const harvest = await enricher.fetchWindow(window, context);
      await identities.observe(harvest.identities, now);
      this.reportUnlinkable(harvest);
      if (await this.wouldEraseLeave(harvest, window)) return;

      for (const [day, metrics] of harvest.byDay) {
        if (context.signal?.aborted) return;
        await store.saveContributorMetrics({
          source: "bamboohr",
          day,
          capturedAt: now,
          metrics,
          complete: true,
        });
      }
      const { identities: employees, peopleWithLeave, unrecognisable } = harvest;
      logger.info(
        `stored holidays and leave from ${window.from} to ${window.to}: ` +
          `${employees.length} employees, ${peopleWithLeave} of them with approved leave${ 
          unrecognisable === 0
            ? ""
            : `. ${unrecognisable} more came with neither a name nor a work e-mail and were left out`}`,
      );
    } catch (error) {
      const reason = context.signal?.aborted ? "the pass was stopped" : reasonFor(error);
      logger.warn(
        `holidays and leave were not collected: ${reason}. What is stored is kept, and the next ` +
          "pass reads the whole window again",
      );
    }
  }

  /**
   * Says so when hardly anybody can be linked, because nothing else would.
   *
   * Days off reach a person through the e-mail on their employee record. A key
   * that cannot read it collects everything and changes nothing.
   */
  private reportUnlinkable(harvest: TimeOffHarvest): void {
    const employees = employeesIn(harvest);
    const linkable = harvest.identities.filter(({ email }) => email !== null).length;
    if (linkable > OWNER_ALONE || linkable === employees) return;

    this.options.logger.warn(
      `BambooHR gave a work e-mail for ${linkable} of ${employees} employees. The API ` +
        "key's owner probably cannot see the rest, whose days off count for nobody until each " +
        "is linked on the Identities screen",
    );
  }

  /**
   * Whether storing the answer would erase leave that is already stored, because
   * the key no longer shows it.
   *
   * A company where nobody else was away all year reads exactly like a key
   * whose owner may not see other people's time off. Once more people's leave
   * has been seen, a permission that was taken away is far likelier. The same
   * goes for a year of leave that is down to fewer than half of the people it
   * was about the day before, which is what losing the who's-out calendar does.
   */
  private async wouldEraseLeave(
    harvest: TimeOffHarvest,
    { from, to }: TimeOffWindow,
  ): Promise<boolean> {
    const { store, logger } = this.options;
    const { peopleWithLeave } = harvest;
    const employees = employeesIn(harvest);
    const isHardlyAny = peopleWithLeave <= OWNER_ALONE && peopleWithLeave !== employees;

    const stored = await store.listContributorMetrics<TimeOffDay>({ source: "bamboohr", from, to });
    const known = new Set(
      stored.filter(({ payload }) => payload.leave > 0).map(({ contributorKey }) => contributorKey),
    ).size;
    const erases = peopleWithLeave < (isHardlyAny ? known : known / 2);
    if (!isHardlyAny && !erases) return false;

    const found =
      `BambooHR returned approved leave for ${peopleWithLeave} of ${employees} ` +
      `employees since ${from}`;
    logger.warn(
      erases
        ? `${found}, though leave for ${known} is stored. The API key's owner can probably ` +
            "no longer see other people's time off, so what is stored is kept"
        : `${found}. Unless nobody else was away, the API key's owner may not see other ` +
            "people's time off, which then counts as working days",
    );
    return erases;
  }
}
