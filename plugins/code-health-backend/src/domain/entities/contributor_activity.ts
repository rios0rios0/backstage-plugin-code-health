import type {
  ConfluenceContributorMetrics,
  JiraContributorMetrics,
  WakaTimeMetrics,
} from "@rios0rios0/backstage-plugin-code-health-common";
import type { CodeHealthStore, ContributorMetricRow } from "../repositories/code_health_store";
import { bucketStart } from "./bucket";
import type { CodeHealthEvent } from "./code_health_event";
import {
  accumulateContributors,
  countedOutput,
  type ContributorAggregationInput,
  type WorkingTimeOf,
} from "./contributor_aggregation";
import { addDays, daysInRange, lastDayOf, startOfDay, toDay, type Day } from "./day";
import { isClosing, openedAtOf, weighDaysOff } from "./day_off_work";
import { LocalDays } from "./local_days";
import { loadPersonDirectory, type PersonDirectory } from "./person_directory";
import type { TimeOffDay } from "./time_off";
import { WorkingCalendar, type TimeSpan } from "./working_calendar";

/** The slice of the persistence port a window of activity is read from. */
export type ContributorActivitySource = Parameters<typeof loadPersonDirectory>[0] &
  Pick<
    CodeHealthStore,
    | "listContributorMetrics"
    | "listEvents"
    | "listLatestContributorMetrics"
    | "listTrackedRepositories"
  >;

/** The window asked about, and how its days are told apart. */
export interface ContributorActivityRequest extends TimeSpan {
  /**
   * One repository's events alone, for a read scoped to it.
   *
   * The working time of such a read is not one to show. One repository is not
   * where anybody spends a whole working day, and its events cannot tell a
   * weekday that was missed from one spent on another repository.
   */
  readonly repositoryId?: string;
  /** The time zone days start and end in. */
  readonly timeZone: string;
  readonly now: Date;
}

/** What people did in a part of the window, and what was expected of them. */
export interface ActivitySlice
  extends Pick<ContributorAggregationInput, "events" | "wakaTime" | "jira"> {
  readonly workingTimeOf: WorkingTimeOf;
}

/** Everything people did in a window, ready to be read whole or in parts. */
export interface ContributorActivity {
  readonly people: PersonDirectory;
  /** Per account over Confluence's own trailing window, so of no part of this one. */
  readonly confluence: ReadonlyMap<string, ConfluenceContributorMetrics>;
  /** The first and the last day the window reaches into. */
  readonly first: Day;
  readonly last: Day;
  /**
   * The part of the window between two days, both included.
   *
   * The first may lie before the window, as the Monday of its first week does.
   * The last is one of its own days.
   */
  between(first: Day, last: Day): ActivitySlice;
}

/** Compared as numbers: a trend asks this of every event once per bucket. */
const isWithin = ({ from, to }: TimeSpan) => {
  const opens = from.getTime();
  const closes = to.getTime();
  return ({ occurredAt }: CodeHealthEvent): boolean => {
    const at = occurredAt.getTime();
    return at >= opens && at < closes;
  };
};

const isDatedWithin = (first: Day, last: Day) => ({ day }: { readonly day: Day }): boolean =>
  day >= first && day <= last;

const latest = (left: Date, right: Date): Date => (left > right ? left : right);
const earliest = (left: Date, right: Date): Date => (left < right ? left : right);

/**
 * When each day starts, worked out once per day.
 *
 * Everybody on the dashboard has a row for each of the same few days, and the
 * time zone makes the answer slow to come by.
 */
const startsOfDays = (timeZone: string): ((day: Day) => Date) => {
  const known = new Map<Day, Date>();
  return (day) => {
    const start = known.get(day) ?? startOfDay(day, timeZone);
    known.set(day, start);
    return start;
  };
};

const HALF_A_DAY_MS = 12 * 60 * 60 * 1000;

/** The days WakaTime has a row of each person for, however many accounts they have. */
const codingDaysByPerson = (
  rows: readonly ContributorMetricRow<unknown>[],
  people: PersonDirectory,
): ReadonlyMap<string, ReadonlySet<Day>> => {
  const known = new Map<string, Set<Day>>();
  for (const { contributorKey, day } of rows) {
    const person = people.keyOf({ source: "wakatime", sourceKey: contributorKey });
    known.set(person, (known.get(person) ?? new Set<Day>()).add(day));
  }
  return known;
};

/** The window somebody's Confluence figures describe, over all their accounts. */
const confluenceSpanOf = (
  parts: readonly Pick<ConfluenceContributorMetrics, "window">[],
): TimeSpan | null => {
  if (parts.length === 0) return null;
  const spans = parts.map(({ window }) => ({
    from: new Date(window.from),
    to: new Date(window.to),
  }));
  return spans.reduce((known, next) => ({
    from: earliest(known.from, next.from),
    to: latest(known.to, next.to),
  }));
};

/**
 * The first day whose leave matters to a read that opens on a Monday.
 *
 * Usually that Monday. Confluence's figures are divided by the working days of
 * a window of their own, which can open before it. And whether a pull request
 * was opened before somebody left is a statement about their whole time away,
 * which can have begun long before: known back to the opening, it is known as
 * far back as the question goes.
 */
const leaveMattersFrom = (
  monday: Day,
  timeZone: string,
  events: readonly CodeHealthEvent[],
  confluence: ReadonlyMap<string, ConfluenceContributorMetrics>,
): Day => {
  const measured = confluenceSpanOf([...confluence.values()]);
  const earliestInstant = events
    .filter(isClosing)
    .reduce(
      (known, event) => Math.min(known, openedAtOf(event)),
      (measured?.from ?? startOfDay(monday, timeZone)).getTime(),
    );
  const day = toDay(new Date(earliestInstant), timeZone);
  return day < monday ? day : monday;
};

/**
 * Reads what people did in a window, together with when they were expected to.
 *
 * The contributors table and a person's own page both read through here, so the
 * two cannot disagree about which weekend counted or how long somebody was away.
 *
 * Whole weeks are read, from the Monday on or before the window to the Sunday
 * on or after it. Whether a Saturday counts is a statement about the five days
 * before it, and a range that opens on that Saturday has to give the same
 * answer as one that holds the week. Nothing outside the window reaches a row.
 */
export const loadContributorActivity = async (
  store: ContributorActivitySource,
  request: ContributorActivityRequest,
): Promise<ContributorActivity> => {
  const { repositoryId, timeZone, now } = request;
  const first = toDay(request.from, timeZone);
  const last = lastDayOf(request.to, timeZone);
  const monday = bucketStart(first, "week");
  const sunday = addDays(bucketStart(last, "week"), 6);

  // Confluence is not stored per day: measuring written volume walks a page's
  // version bodies, and doing that per day would multiply the walks by the
  // length of the window. Its row therefore describes a trailing window, which
  // the column headings say rather than leaving a reader to assume. The day it
  // is stored under is a date in UTC, which of an evening west of it is already
  // the next one.
  const latestConfluence = store.listLatestContributorMetrics<ConfluenceContributorMetrics>({
    source: "confluence",
    day: lastDayOf(request.to),
  });
  const eventsOfTheWeeks = store.listEvents({
    from: startOfDay(monday, timeZone),
    to: startOfDay(addDays(sunday, 1), timeZone),
    ...(repositoryId === undefined ? {} : { repositoryIds: [repositoryId] }),
  });

  const [events, wakaTime, jira, confluence, timeOff, repositories, people] = await Promise.all([
    eventsOfTheWeeks,
    store.listContributorMetrics<WakaTimeMetrics>({
      source: "wakatime",
      from: monday,
      to: sunday,
    }),
    // Jira is stored a day at a time, so the window can be answered honestly.
    store.listContributorMetrics<JiraContributorMetrics>({
      source: "jira",
      from: monday,
      to: sunday,
    }),
    latestConfluence,
    Promise.all([eventsOfTheWeeks, latestConfluence]).then(([happened, metrics]) =>
      store.listContributorMetrics<TimeOffDay>({
        source: "bamboohr",
        from: leaveMattersFrom(monday, timeZone, happened, metrics),
        to: sunday,
      }),
    ),
    store.listTrackedRepositories(),
    loadPersonDirectory(store),
  ]);

  const calendar = new WorkingCalendar({ timeOff, people, timeZone, now });
  const { leftOut, workedDaysOff } = weighDaysOff({
    events,
    wakaTime,
    jira,
    calendar,
    days: new LocalDays(monday, sunday, timeZone),
    people,
    defaultBranches: new Map(
      repositories.map(({ repository }) => [repository.id, repository.defaultBranch]),
    ),
  });

  // A pass holds a day once more than half of it had passed. A row written at
  // three in the morning says nothing about the day's work, and one written at
  // ten in the evening says all of it.
  const startOf = startsOfDays(timeZone);
  const holds = (readAt: Date, day: Day): boolean =>
    readAt.getTime() - startOf(day).getTime() > HALF_A_DAY_MS;
  // WakaTime is asked about one person at a time and leaves a row for every day
  // it answers for, coded on or not. Jira is asked about everybody at once and
  // leaves one only where there was something to say, so its last pass speaks
  // for every day before it.
  const codingDays = codingDaysByPerson(
    wakaTime.filter(({ capturedAt, day }) => holds(capturedAt, day)),
    people,
  );
  const isCodingRead = (person: string, day: Day): boolean =>
    codingDays.get(person)?.has(day) ?? false;
  const ticketsReadAt = jira.reduce(
    (known, { capturedAt }) => latest(known, capturedAt),
    new Date(0),
  );
  const areTicketsRead = (_person: string, day: Day): boolean => holds(ticketsReadAt, day);

  // A working day that is not held yet leaves the count with what was done on
  // it so far, which would otherwise stand against no day at all. A day off has
  // none to stand against however late it was read, and what becomes of its work
  // is settled above.
  const standIns = new Set<unknown>([...leftOut.wakaTime, ...leftOut.jira]);
  const uncountedAmong = <T>(
    source: "wakatime" | "jira",
    rows: readonly ContributorMetricRow<T>[],
    isRead: (person: string, day: Day) => boolean,
  ): ContributorMetricRow<T>[] =>
    rows.filter((row) => {
      if (standIns.has(row)) return true;
      const person = people.keyOf({ source, sourceKey: row.contributorKey });
      return !isRead(person, row.day) && !calendar.isDayOff(person, row.day);
    });
  const uncountedCoding = uncountedAmong("wakatime", wakaTime, isCodingRead);
  const uncountedTickets = uncountedAmong("jira", jira, areTicketsRead);

  const between: ContributorActivity["between"] = (start, closes) => {
    const opens = start > first ? start : first;
    const span: TimeSpan = {
      from: latest(request.from, startOf(opens)),
      to: earliest(request.to, startOf(addDays(closes, 1))),
    };
    const happened = isWithin(span);
    const isDated = isDatedWithin(opens, closes);
    const uncounted = accumulateContributors({
      events: leftOut.events.filter(happened),
      wakaTime: uncountedCoding.filter(isDated),
      jira: uncountedTickets.filter(isDated),
      confluence: new Map(),
      people,
    });
    const days = daysInRange(opens, closes);

    return {
      events: events.filter(happened),
      wakaTime: wakaTime.filter(isDated),
      jira: jira.filter(isDated),
      workingTimeOf: (person, totals) => {
        const daysOff = (workedDaysOff.get(person) ?? []).filter(isDated);
        const documented = confluenceSpanOf(totals?.confluence ?? []);
        const workingDaysRead = (isRead: (person: string, day: Day) => boolean): number =>
          calendar.workingDaysAmong(
            person,
            days.filter((day) => isRead(person, day)),
          );

        return {
          ...calendar.expectedDaysIn(person, span),
          extraDaysCounted: daysOff.filter(({ counted }) => counted).length,
          extraDaysLeftOut: daysOff.filter(({ counted }) => !counted).length,
          codingDays: totals?.wakaTime.length ? workingDaysRead(isCodingRead) : null,
          ticketDays: totals?.jira.length ? workingDaysRead(areTicketsRead) : null,
          documentationDays:
            documented && calendar.expectedDaysIn(person, documented).workingDays,
          counted: countedOutput(totals, uncounted.get(person)),
        };
      },
    };
  };

  return { people, confluence, first, last, between };
};
