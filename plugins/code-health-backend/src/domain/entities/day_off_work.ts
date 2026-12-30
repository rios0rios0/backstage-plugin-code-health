import type {
  JiraContributorMetrics,
  WakaTimeMetrics,
} from "@rios0rios0/backstage-plugin-code-health-common";
import type { ContributorMetricRow } from "../repositories/code_health_store";
import { bucketStart } from "./bucket";
import type { CodeHealthEvent } from "./code_health_event";
import { addDays, daysInRange, type Day } from "./day";
import type { LocalDays } from "./local_days";
import {
  actorIdentityOf,
  PERSON_SCOPED_KINDS,
  type PersonDirectory,
} from "./person_directory";
import type { WorkingCalendar } from "./working_calendar";

/** A day off somebody worked, and whether it came on top of a full week. */
export interface WorkedDayOff {
  readonly day: Day;
  readonly counted: boolean;
}

/** What became of the work everybody did on their days off. */
export interface DayOffWork {
  /** Everything a day off held that is not held against anybody's working days. */
  readonly leftOut: {
    readonly events: readonly CodeHealthEvent[];
    readonly wakaTime: readonly ContributorMetricRow<WakaTimeMetrics>[];
    readonly jira: readonly ContributorMetricRow<JiraContributorMetrics>[];
  };
  /** The days off each person worked, for saying so beside their figures. */
  readonly workedDaysOff: ReadonlyMap<string, readonly WorkedDayOff[]>;
}

/** What the rule is decided from: whole weeks, Monday to Sunday. */
export interface DayOffWorkInput {
  readonly events: readonly CodeHealthEvent[];
  readonly wakaTime: readonly ContributorMetricRow<WakaTimeMetrics>[];
  readonly jira: readonly ContributorMetricRow<JiraContributorMetrics>[];
  readonly calendar: WorkingCalendar;
  readonly days: LocalDays;
  readonly people: PersonDirectory;
  /** The branch each repository builds on its own, keyed by repository. */
  readonly defaultBranches: ReadonlyMap<string, string | null>;
}

/** Below this much of a day at work, a day with nothing to show is no absence. */
const EXPECTED_AT_WORK = 0.5;

const MINUTE_MS = 60 * 1000;

/** Days grouped by person. */
class DaysByPerson {
  private readonly days = new Map<string, Set<Day>>();

  add(person: string, day: Day): void {
    const known = this.days.get(person);
    if (known === undefined) this.days.set(person, new Set([day]));
    else known.add(day);
  }

  has(person: string, day: Day): boolean {
    return this.days.get(person)?.has(day) ?? false;
  }

  entries(): IterableIterator<[string, Set<Day>]> {
    return this.days.entries();
  }
}

/** Something dated on a day somebody had off. */
interface OnDayOff<T> {
  readonly item: T;
  readonly person: string;
  readonly day: Day;
}

/** When a pull request that is closed by now was opened, and when it closed. */
interface Closing {
  readonly openedAt: number;
  readonly closedAt: number;
}

/** Whether an event is the end of a pull request, merged or not. */
export const isClosing = ({ kind, outcome }: CodeHealthEvent): boolean =>
  kind === "pull_request" && outcome !== "open";

/**
 * When the pull request that an event closes was opened, in milliseconds.
 *
 * Unknown reads as opened when it closed, which claims nothing about it.
 */
export const openedAtOf = ({ occurredAt, payload }: CodeHealthEvent): number => {
  const openedAt =
    typeof payload?.createdAt === "string" ? Date.parse(payload.createdAt) : Number.NaN;
  return Number.isNaN(openedAt) ? occurredAt.getTime() : openedAt;
};

/**
 * The ways to merge that write one commit, which the pull request names, and
 * leave the dates of all the others alone.
 *
 * Null is Azure DevOps not saying how: it merged the way it does by default, or
 * squashed before there was a name for it.
 */
const WRITES_ONE_COMMIT: ReadonlySet<unknown> = new Set([
  null,
  "noFastForward",
  "merge_commit",
  "squash",
]);

/** The pull request an event belongs to, under whichever name its provider uses. */
const pullRequestKeyOf = ({ repositoryId, payload }: CodeHealthEvent): string =>
  `${repositoryId}:${String(payload?.pullRequestId ?? payload?.pullRequestNumber)}`;

/**
 * Finds the pull request whose closing gave an event its date.
 *
 * A squash or a rebase stamps the commits it writes with the moment of the
 * merge, and Azure DevOps reports no time for a vote, so a review there carries
 * the moment its pull request closed. None of those says the person was at work
 * that day: whoever pressed the button was.
 */
class Closings {
  private readonly byPullRequest = new Map<string, Closing>();
  private readonly byMergeCommit = new Map<string, Closing>();
  private readonly byMinute = new Map<string, Closing>();

  add(event: CodeHealthEvent, person: string | null): void {
    const { repositoryId, occurredAt, outcome, payload } = event;
    const closing: Closing = { openedAt: openedAtOf(event), closedAt: occurredAt.getTime() };

    this.byPullRequest.set(pullRequestKeyOf(event), closing);
    // One that was abandoned wrote nothing, whatever commit it names.
    if (outcome !== "merged") return;
    this.byMergeCommit.set(`${repositoryId}:${String(payload?.mergeCommitSha)}`, closing);
    if (!WRITES_ONE_COMMIT.has(payload?.mergeStrategy)) {
      this.byMinute.set(this.minuteKey(event, person), closing);
    }
  }

  behind(event: CodeHealthEvent, person: string): Closing | undefined {
    if (event.kind === "commit") {
      return (
        this.byMergeCommit.get(`${event.repositoryId}:${event.externalId}`) ??
        // A rebase writes all of its commits anew and names only the last one,
        // so the others are known by the minute they were written in, give or
        // take the one the merge itself was recorded in.
        [0, 1, -1]
          .map((minutes) => this.byMinute.get(this.minuteKey(event, person, minutes)))
          .find((closing) => closing !== undefined)
      );
    }
    if (event.kind !== "pull_request" && event.kind !== "pr_review") return undefined;
    // Only an event dated by the closing itself. A pull request is opened when
    // somebody opens it, and GitHub reports when each review was given.
    const closing = this.byPullRequest.get(pullRequestKeyOf(event));
    return closing?.closedAt === event.occurredAt.getTime() ? closing : undefined;
  }

  private minuteKey(event: CodeHealthEvent, person: string | null, minutesLater = 0): string {
    const minute = Math.floor(event.occurredAt.getTime() / MINUTE_MS) + minutesLater;
    return `${event.repositoryId}:${minute}:${person}`;
  }
}

/**
 * Whether an event is a pipeline run of a branch somebody pushed to.
 *
 * A run of the default branch says nothing about anybody's day: it is credited
 * to the author of the commit it built, and a nightly schedule goes on building
 * that commit through the author's whole holiday. Whose day a run of any other
 * branch speaks for is whoever asked for it.
 */
const ranForAPush = (
  { kind, repositoryId, payload }: CodeHealthEvent,
  defaultBranches: DayOffWorkInput["defaultBranches"],
): boolean => {
  if (kind !== "build") return false;
  const built = payload?.sourceBranch ?? payload?.branch;
  const trunk = defaultBranches.get(repositoryId);
  if (typeof built !== "string" || !trunk) return false;
  return built !== trunk && built !== `refs/heads/${trunk}` && !built.startsWith("refs/tags/");
};

/** What somebody did on tickets themselves, whoever the tickets are assigned to. */
const ownTicketActions = ({ issuesCreated, interactions }: JiraContributorMetrics): number =>
  issuesCreated +
  (interactions.comments ?? 0) +
  (interactions.worklogEntries ?? 0) +
  interactions.transitions;

/**
 * Decides what the work done on days off is worth.
 *
 * A weekend, a holiday or a day of leave holds nothing against anybody, so work
 * done on one is either a gift or a swap. It is a gift when the person also
 * worked every working day of the same week, Monday to Sunday, and then all of
 * it counts, on top. When a working day of that week passed with nothing to
 * show, the day off stood in for it and its work is left out. So is work done
 * in a week with no working day at all, which has no full week to come on top
 * of.
 *
 * **What proves a working day.** Anything: a commit, a pull request opened or
 * closed, a review, a run they started on a branch, coding time, a ticket
 * touched. The rule takes a weekend's work away from somebody, so a day is only
 * called missed when no source saw them at all. A day still going on is not
 * missed yet, and neither is one mostly covered by leave.
 *
 * **What lands on a day off without being done on it.** A pull request opened
 * before somebody left and merged by a colleague while they were away is work
 * they did at work. It counts whatever their week looked like, and so do the
 * commits and the reviews its closing put a date on, and a ticket of theirs
 * that somebody else moved to done. Nothing of the sort says that they worked
 * the day off.
 */
export const weighDaysOff = (input: DayOffWorkInput): DayOffWork => {
  const { calendar, days, people, defaultBranches } = input;
  const seenAtWork = new DaysByPerson();
  const workedOff = new DaysByPerson();
  const closings = new Closings();

  // Resolved once per account rather than once per event: a year of history
  // holds hundreds of thousands of events and some dozens of accounts.
  const personByActor = new Map<string | null, string | null>();
  const personOf = (event: CodeHealthEvent): string | null => {
    const known = personByActor.get(event.actorKey);
    if (known !== undefined) return known;
    const actor = actorIdentityOf(event);
    const person = actor === null || !people.isMeasured(actor) ? null : people.keyOf(actor);
    personByActor.set(event.actorKey, person);
    return person;
  };

  // A run is credited to whoever wrote the commit it built, and a colleague can
  // start one on it days later: by tagging a release, or by running it again.
  // Only a run stored before that was kept is taken for the author's own.
  const isAskedForBy = (person: string, event: CodeHealthEvent): boolean => {
    const requestedBy = event.payload?.requestedBy;
    if (requestedBy === undefined) return true;
    return (
      typeof requestedBy === "string" && personOf({ ...event, actorKey: requestedBy }) === person
    );
  };

  const eventsOnDaysOff: OnDayOff<CodeHealthEvent>[] = [];
  for (const event of input.events) {
    const person = personOf(event);
    // Whoever opened it, because the reviews a closing puts a date on belong to
    // other people, and a bot nobody measures opens a good many.
    if (isClosing(event)) closings.add(event, person);

    const day = days.dayOf(event.occurredAt);
    if (person === null || day === null) continue;
    if (calendar.isDayOff(person, day)) eventsOnDaysOff.push({ item: event, person, day });
    else if (
      PERSON_SCOPED_KINDS.has(event.kind) ||
      (ranForAPush(event, defaultBranches) && isAskedForBy(person, event))
    ) {
      seenAtWork.add(person, day);
    }
  }

  // What the week around it decides about, everything else having been done
  // before the day off it is dated on.
  const undecidedEvents: OnDayOff<CodeHealthEvent>[] = [];
  // A second pass, because the commit a merge writes can be read before the
  // pull request it came from.
  for (const { item: event, person, day } of eventsOnDaysOff) {
    const closing = closings.behind(event, person);
    if (closing !== undefined && closing.openedAt < calendar.dayOffSince(person, day).getTime()) {
      continue;
    }
    undecidedEvents.push({ item: event, person, day });
    // A review was given between the opening and the closing, so with both in
    // one run of days off it was given on one. A merge says nothing about its
    // author's day whenever the pull request was opened.
    const isOwnWork = closing === undefined || event.kind === "pr_review";
    if (isOwnWork && PERSON_SCOPED_KINDS.has(event.kind)) workedOff.add(person, day);
  }

  const undecidedAmong = <T>(
    source: "wakatime" | "jira",
    rows: readonly ContributorMetricRow<T>[],
    wasSeen: (payload: T) => boolean,
    isOwnWork: (payload: T) => boolean,
  ): OnDayOff<ContributorMetricRow<T>>[] => {
    const undecided: OnDayOff<ContributorMetricRow<T>>[] = [];
    for (const row of rows) {
      const person = people.keyOf({ source, sourceKey: row.contributorKey });
      if (!calendar.isDayOff(person, row.day)) {
        if (wasSeen(row.payload)) seenAtWork.add(person, row.day);
      } else if (isOwnWork(row.payload)) {
        workedOff.add(person, row.day);
        undecided.push({ item: row, person, day: row.day });
      }
    }
    return undecided;
  };

  const hasCoding = ({ totalSeconds }: WakaTimeMetrics): boolean => totalSeconds > 0;
  const undecidedCoding = undecidedAmong("wakatime", input.wakaTime, hasCoding, hasCoding);
  const undecidedTickets = undecidedAmong(
    "jira",
    input.jira,
    (metrics) => ownTicketActions(metrics) > 0 || metrics.issuesResolved > 0,
    (metrics) => ownTicketActions(metrics) > 0,
  );

  const finishedDaysByWeek = new Map<Day, readonly Day[]>();
  const finishedDaysAround = (day: Day): readonly Day[] => {
    const known = finishedDaysByWeek.get(day);
    if (known !== undefined) return known;
    const monday = bucketStart(day, "week");
    const finished = daysInRange(monday, addDays(monday, 6)).filter(
      (candidate) => candidate < calendar.today,
    );
    finishedDaysByWeek.set(day, finished);
    return finished;
  };

  const isOnTopOfFullWeek = (person: string, day: Day): boolean => {
    const expected = finishedDaysAround(day).filter(
      (candidate) => calendar.expectedOn(person, candidate) > EXPECTED_AT_WORK,
    );
    return expected.length > 0 && expected.every((candidate) => seenAtWork.has(person, candidate));
  };

  const leftOutOf = <T>(undecided: readonly OnDayOff<T>[]): T[] =>
    undecided
      .filter(({ person, day }) => !isOnTopOfFullWeek(person, day))
      .map(({ item }) => item);

  return {
    leftOut: {
      events: leftOutOf(undecidedEvents),
      wakaTime: leftOutOf(undecidedCoding),
      jira: leftOutOf(undecidedTickets),
    },
    workedDaysOff: new Map(
      [...workedOff.entries()].map(([person, worked]) => [
        person,
        [...worked].map((day) => ({ day, counted: isOnTopOfFullWeek(person, day) })),
      ]),
    ),
  };
};
