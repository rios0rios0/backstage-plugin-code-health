import type { ContributorSummary } from "./contributor_summary";
import { formatDecimal } from "./number_format";

/**
 * The part of a person's output their rates and their score are read from.
 *
 * The row's own figures say everything that happened in the window. These say
 * what of it is held against the person's working days, and two things can be
 * missing from them.
 *
 * Work done on a day off is one: a weekend, a holiday or approved leave. Such
 * work is extra when the person also worked every working day of the same week,
 * and it is counted then, on top, with no working day added for it. In any other
 * week the day off stood in for a working day, and its work is left out.
 *
 * The other is only ever missing from coding time and tickets, which are stored
 * a day at a time: what a snapshot pass found of a working day less than half
 * over. That day is not among {@link ContributorWorkingTime.codingDays} or
 * {@link ContributorWorkingTime.ticketDays} either, so what was done on it would
 * be held against no day at all.
 *
 * Every field is named after the one it is taken from on
 * {@link ContributorSummary}, and is null exactly where that one is.
 */
export interface CountedOutput
  extends Pick<
    ContributorSummary,
    | "commits"
    | "pullRequestsOpened"
    | "pullRequestsMerged"
    | "reviewsGiven"
    | "linesOfCode"
    | "changedFiles"
    | "churnScope"
    | "pipelineRuns"
  > {
  /** Seconds of coding time, or null for somebody with no WakaTime account. */
  readonly codingSeconds: number | null;
  /** Tickets resolved, or null for somebody with no Jira account. */
  readonly issuesResolved: number | null;
}

/**
 * The days a person was expected to work in a window, and what they produced
 * against them.
 *
 * Every count is in days and may carry a fraction: a window that opens at noon
 * holds half of its first day, and half a day of leave leaves the other half to
 * be worked.
 *
 * It says that somebody was away and for how long, and nothing else. What kind
 * of leave it was never leaves the system it was booked in.
 */
export interface ContributorWorkingTime {
  /** Weekdays less holidays and leave. What a rate is divided by. */
  readonly workingDays: number;
  /** Weekdays the window holds, before anything came off. */
  readonly weekdays: number;
  /** Weekdays that were a company holiday for this person. */
  readonly holidays: number;
  /** Weekdays covered by this person's approved leave, holidays left out. */
  readonly leaveDays: number;
  /** Days off worked on top of a full week, whose output is counted. */
  readonly extraDaysCounted: number;
  /** Days off worked in any other week, whose output is left out. */
  readonly extraDaysLeftOut: number;
  /**
   * Working days of what WakaTime was read for, which is not quite the window.
   * Null for somebody it was not read for at all.
   *
   * Coding time is stored a day at a time, so a window that opens at noon holds
   * all of that day's, and nothing from after the last snapshot pass. The days
   * from before WakaTime was connected, or since somebody left its dashboard,
   * are not among them.
   */
  readonly codingDays: number | null;
  /** The same for tickets, which are stored a day at a time too. */
  readonly ticketDays: number | null;
  /**
   * Working days over Confluence's own trailing window, which is not the one
   * the reader picked. Null for somebody with no Confluence figures.
   */
  readonly documentationDays: number | null;
  readonly counted: CountedOutput;
}

/** Monday to Friday, which is what every week holds before anybody is off. */
export const WEEKDAYS_PER_WEEK = 5;

/**
 * The share of a window's days that are weekdays when nothing better is known.
 *
 * Only a row from a backend that predates {@link ContributorWorkingTime} is
 * read this way. Everybody on such a dashboard is divided by the same number,
 * so no comparison between them moves, and their rates still come out per
 * working day like everybody else's.
 */
export const WEEKDAY_SHARE = WEEKDAYS_PER_WEEK / 7;

/** The days this person was expected to work in a window of `windowDays`. */
export const workingDaysOf = (summary: ContributorSummary, windowDays: number): number =>
  summary.workingTime?.workingDays ?? windowDays * WEEKDAY_SHARE;

/** The same, over the days WakaTime was read for. */
export const codingDaysOf = (summary: ContributorSummary, windowDays: number): number =>
  summary.workingTime?.codingDays ?? windowDays * WEEKDAY_SHARE;

/** The same, over the days Jira was read for. */
export const ticketDaysOf = (summary: ContributorSummary, windowDays: number): number =>
  summary.workingTime?.ticketDays ?? windowDays * WEEKDAY_SHARE;

/** The same, over the trailing window Confluence's figures describe. */
export const documentationDaysOf = (summary: ContributorSummary, windowDays: number): number =>
  summary.workingTime?.documentationDays ?? windowDays * WEEKDAY_SHARE;

/** What a rate is taken of: the counted output, or everything on an older row. */
export const countedOutputOf = (summary: ContributorSummary): CountedOutput =>
  summary.workingTime?.counted ?? {
    commits: summary.commits,
    pullRequestsOpened: summary.pullRequestsOpened,
    pullRequestsMerged: summary.pullRequestsMerged,
    reviewsGiven: summary.reviewsGiven,
    linesOfCode: summary.linesOfCode,
    changedFiles: summary.changedFiles,
    ...(summary.churnScope === undefined ? {} : { churnScope: summary.churnScope }),
    pipelineRuns: summary.pipelineRuns,
    codingSeconds: summary.wakaTimeMetrics?.totalSeconds ?? null,
    issuesResolved: summary.jiraMetrics?.issuesResolved ?? null,
  };

const daysOf = (count: number, noun: string): string => {
  const said = formatDecimal(count);
  return `${said} ${noun}${said === "1" ? "" : "s"}`;
};

/**
 * How a window's working days were arrived at, said for a reader: `17 working
 * days: 23 weekdays less 2 holidays and 4 days of leave`.
 */
export const describeWorkingDays = (time: ContributorWorkingTime): string => {
  const off = [
    ...(time.holidays > 0 ? [daysOf(time.holidays, "holiday")] : []),
    ...(time.leaveDays > 0 ? [`${daysOf(time.leaveDays, "day")} of leave`] : []),
  ];
  const worked = daysOf(time.workingDays, "working day");
  if (off.length === 0) return worked;
  return `${worked}: ${daysOf(time.weekdays, "weekday")} less ${off.join(" and ")}`;
};

/**
 * What became of the work done on days off, or null when there was none.
 *
 * Both halves are said when both happened: one weekend can be extra and the
 * next one a swap, and a reader who sees only the first would wonder where the
 * second one's commits went.
 */
export const describeExtraDays = (time: ContributorWorkingTime): string | null => {
  const counted =
    time.extraDaysCounted > 0
      ? `Work on ${daysOf(time.extraDaysCounted, "day")} off counts as extra, on top of a full week of work.`
      : null;
  const leftOut =
    time.extraDaysLeftOut > 0
      ? `Work on ${daysOf(time.extraDaysLeftOut, "day")} off is left out: it counts only on top of a full week of work.`
      : null;
  const said = [counted, leftOut].filter((sentence) => sentence !== null);
  return said.length === 0 ? null : said.join(" ");
};
