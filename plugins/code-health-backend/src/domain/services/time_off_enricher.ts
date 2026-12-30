import type { Day } from "../entities/day";
import type { TimeOffDay } from "../entities/time_off";
import type { ObservedIdentity } from "./identity_resolver";
import type { EnrichmentContext } from "./snapshot_enricher";

/** Calendar days, both ends included. */
export interface TimeOffWindow {
  readonly from: Day;
  readonly to: Day;
}

/** What an HR system says about everybody it employs, over a whole window. */
export interface TimeOffHarvest {
  /** Everybody employed at some point in the window, away or not. */
  readonly identities: readonly ObservedIdentity[];
  /**
   * How many more employees came with neither a name nor an address.
   *
   * Nobody could tell who one of them is, so nobody could link them and they are
   * left out. They are counted because a key that shows most of a company this
   * way is one that needs more access.
   */
  readonly unrecognisable: number;
  /**
   * How many people the approved leave belongs to, whatever kind it was.
   *
   * An HR system can leave out what the reader may not see instead of refusing.
   * It then answers with nobody's leave, or with nobody's but the reader's own,
   * and nothing but this count gives that away.
   */
  readonly peopleWithLeave: number;
  /**
   * Every day of the window, then the account key, then how much of the day
   * the person was away for. A day nobody was away on is there and empty.
   */
  readonly byDay: ReadonlyMap<Day, ReadonlyMap<string, TimeOffDay>>;
}

/**
 * Reads holidays and approved leave from an HR system.
 *
 * Returns the whole window or throws. Part of an answer says that people were
 * at work when nobody knows whether they were, so it must never be stored.
 */
export interface TimeOffEnricher {
  fetchWindow(window: TimeOffWindow, context: EnrichmentContext): Promise<TimeOffHarvest>;
}

/**
 * Raised when what came back is not an answer about the window: a login page, a
 * list cut short, a field that is not what the contract says it is.
 *
 * The message is always the plugin's own words and never quotes the answer,
 * which is what makes it fit for a log. No other error from a pass is.
 */
export class UnreadableTimeOffError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadableTimeOffError";
  }
}
