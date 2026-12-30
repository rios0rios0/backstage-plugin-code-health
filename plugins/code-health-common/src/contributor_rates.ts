import type { TimeWindow } from "./api";
import { confluenceContributions } from "./confluence_metrics";
import type { ChurnUnit, ContributorSummary } from "./contributor_summary";
import { formatDecimal } from "./number_format";
import {
  codingDaysOf,
  countedOutputOf,
  documentationDaysOf,
  ticketDaysOf,
  WEEKDAY_SHARE,
  WEEKDAYS_PER_WEEK,
  workingDaysOf,
} from "./working_time";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The mean Gregorian month, so twelve of them add back up to a year. */
const DAYS_PER_MONTH = 365.25 / 12;

/**
 * The periods a total is averaged over, in calendar days.
 *
 * For what goes on whether or not anybody is at work: a repository's activity
 * and the tokens an account consumed. A person's output is read over
 * {@link WORKING_RATE_PERIODS} instead.
 *
 * A month is the mean Gregorian month rather than thirty days, so twelve
 * monthly figures add back up to the yearly one instead of drifting five days
 * out over a year.
 */
export const RATE_PERIODS = {
  daily: { id: "daily", label: "Per day", days: 1 },
  weekly: { id: "weekly", label: "Per week", days: 7 },
  monthly: { id: "monthly", label: "Per month", days: DAYS_PER_MONTH },
} as const;

/**
 * The same periods in working days, which is what a person's output is averaged
 * over: a day of work, a week holding five of them, and the working days of a
 * mean month.
 *
 * A week and a month mean what they say on a calendar, so somebody who was
 * never away reads the same weekly and monthly figures either way. Only the
 * day changes meaning, and its label says so.
 */
export const WORKING_RATE_PERIODS = {
  daily: { id: "daily", label: "Per working day", days: 1 },
  weekly: { id: "weekly", label: "Per week", days: WEEKDAYS_PER_WEEK },
  monthly: { id: "monthly", label: "Per month", days: DAYS_PER_MONTH * WEEKDAY_SHARE },
} as const;

export type RatePeriodId = keyof typeof RATE_PERIODS;

export const RATE_PERIOD_IDS: readonly RatePeriodId[] = ["daily", "weekly", "monthly"];

/**
 * How many days a window spans, as a positive number.
 *
 * Floored at a fraction of a day rather than at zero: the shortest range the
 * dashboard offers is an hour, and a zero denominator would turn every rate
 * into infinity on exactly the range a freshly installed plugin opens with.
 */
export const windowDaysOf = (window: TimeWindow): number => {
  const span = new Date(window.to).getTime() - new Date(window.from).getTime();
  if (!Number.isFinite(span)) return 1;
  return Math.max(span / MS_PER_DAY, 1 / 24);
};

/**
 * One period's worth of somebody's output.
 *
 * Null where the figure was never measured, never zero: a provider that
 * reports no line counts has not reported a churn of nothing, and an account
 * with no WakaTime linked to it has not logged no hours. The same rule the
 * scores follow, for the same reason — "we do not know" and "they did nothing"
 * are different claims on a row people are evaluated by.
 */
export interface ContributorRateSet {
  readonly commits: number;
  readonly pullRequestsOpened: number;
  readonly pullRequestsMerged: number;
  readonly reviewsGiven: number;
  /** In whatever unit the provider reported, which {@link ContributorRates} names. */
  readonly churn: number | null;
  readonly pipelineRuns: number;
  readonly codingSeconds: number | null;
  readonly issuesResolved: number | null;
  readonly documentationContributions: number | null;
}

/**
 * Somebody's output as a rate, over each period a reader thinks in.
 *
 * A window total answers "how much in these three months", which is only
 * comparable against another three months. Dividing by the days this person
 * was expected to work in it gives a figure that means the same thing whatever
 * range is picked — and it is what the productivity score reads, so the number
 * on the card and the number behind the score cannot disagree.
 *
 * The denominator is the person's own working days: the weekdays the window
 * holds, less the holidays and the approved leave the backend was told about.
 * A fortnight of leave therefore lowers nothing here. It is not the days they
 * were *active*, which would read one day worked and two commits made as twice
 * as productive as a steady month, and it knows nothing about tenure: somebody
 * who joined halfway through the range is still divided by all of it.
 *
 * What is divided is the output {@link countedOutputOf} says is held against
 * those days, so a weekend worked on top of a full week raises the rate and a
 * weekend that stood in for a missed weekday does not.
 *
 * What an integration measured is over the working days it was read for. Coding
 * time and tickets are stored a day at a time, so the last twenty-four hours
 * hold all of yesterday's, and today's only once the last snapshot pass had seen
 * more than half of the day.
 * `documentationContributions` is the exception the rest of the plugin already
 * makes for Confluence: it is stored per trailing window rather than per day,
 * so its rate is over the working days of that window and not of the range
 * picked. The Averages card leaves it out, and says so.
 */
export interface ContributorRates {
  /** Working days the totals were divided by. */
  readonly workingDays: number;
  readonly churnUnit: ChurnUnit;
  readonly daily: ContributorRateSet;
  readonly weekly: ContributorRateSet;
  readonly monthly: ContributorRateSet;
}

const churnTotalOf = (
  churnUnit: ChurnUnit,
  counted: { readonly linesOfCode: number; readonly changedFiles: number },
): number | null => {
  if (churnUnit === "lines") return counted.linesOfCode;
  if (churnUnit === "files") return counted.changedFiles;
  return null;
};

/** A figure per working day, null when it was never measured or had no day to be over. */
const perDay = (total: number | null, days: number): number | null =>
  total === null || days <= 0 ? null : total / days;

/** Multiplies every figure of a set, leaving the ones nobody measured alone. */
export const scaleRates = (rates: ContributorRateSet, factor: number): ContributorRateSet => ({
  commits: rates.commits * factor,
  pullRequestsOpened: rates.pullRequestsOpened * factor,
  pullRequestsMerged: rates.pullRequestsMerged * factor,
  reviewsGiven: rates.reviewsGiven * factor,
  churn: rates.churn === null ? null : rates.churn * factor,
  pipelineRuns: rates.pipelineRuns * factor,
  codingSeconds: rates.codingSeconds === null ? null : rates.codingSeconds * factor,
  issuesResolved: rates.issuesResolved === null ? null : rates.issuesResolved * factor,
  documentationContributions:
    rates.documentationContributions === null
      ? null
      : rates.documentationContributions * factor,
});

/**
 * One person's output per working day, per week and per month over a window, or
 * null when the window held no working day of theirs.
 *
 * Null rather than a rate of zero: somebody away for the whole range, or a
 * range that is one Sunday, has nothing to take an average over, and a column
 * of zeros would say they came in and did nothing.
 */
export const contributorRatesOf = (
  summary: ContributorSummary,
  windowDays: number,
): ContributorRates | null => {
  const elapsed = Math.max(windowDays, 1 / 24);
  const workingDays = workingDaysOf(summary, elapsed);
  if (workingDays <= 0) return null;

  const counted = countedOutputOf(summary);
  const daily: ContributorRateSet = {
    commits: counted.commits / workingDays,
    pullRequestsOpened: counted.pullRequestsOpened / workingDays,
    pullRequestsMerged: counted.pullRequestsMerged / workingDays,
    reviewsGiven: counted.reviewsGiven / workingDays,
    churn: perDay(churnTotalOf(summary.churnUnit, counted), workingDays),
    pipelineRuns: counted.pipelineRuns / workingDays,
    codingSeconds: perDay(counted.codingSeconds, codingDaysOf(summary, elapsed)),
    issuesResolved: perDay(counted.issuesResolved, ticketDaysOf(summary, elapsed)),
    documentationContributions:
      summary.confluenceMetrics === null
        ? null
        : perDay(
            confluenceContributions(summary.confluenceMetrics),
            documentationDaysOf(summary, elapsed),
          ),
  };

  return {
    workingDays,
    churnUnit: summary.churnUnit,
    daily,
    weekly: scaleRates(daily, WORKING_RATE_PERIODS.weekly.days),
    monthly: scaleRates(daily, WORKING_RATE_PERIODS.monthly.days),
  };
};

/**
 * A rate rounded for a reader rather than for arithmetic.
 *
 * Two decimals below ten and one above, so `0.07 a day` keeps its meaning
 * while `41.3 a month` does not pretend to a precision the underlying count
 * never had.
 *
 * Grouped above a thousand, which is the whole reason this goes through
 * {@link formatDecimal} rather than through `toFixed`: the monthly column of
 * the Averages card runs into five digits on an active contributor, and
 * `76604.9` is a figure a reader counts rather than reads. {@link formatDecimal}
 * also drops the trailing zeros, for the same reason this function always
 * has — they claim a precision the underlying count never had.
 */
export const formatRate = (rate: number): string => {
  if (!Number.isFinite(rate)) return "—";
  if (rate === 0) return "0";

  return formatDecimal(rate, rate >= 10 ? 1 : 2);
};

/**
 * The period a rate per working day reads most naturally in, and the rate in it.
 *
 * A team merging a pull request each a fortnight has a daily rate of `0.1`,
 * which is a number nobody can picture. Promoting it to the shortest period in
 * which it reaches one keeps every sentence in figures a person recognises,
 * and the period is named alongside so the two can never be confused.
 */
export const legibleRate = (
  perWorkingDay: number,
): { readonly value: number; readonly period: RatePeriodId } => {
  if (perWorkingDay >= 1 || perWorkingDay <= 0) return { value: perWorkingDay, period: "daily" };
  const weekly = perWorkingDay * WORKING_RATE_PERIODS.weekly.days;
  if (weekly >= 1) return { value: weekly, period: "weekly" };
  return { value: perWorkingDay * WORKING_RATE_PERIODS.monthly.days, period: "monthly" };
};

/** What each period is called in the middle of a sentence. */
const PERIOD_SUFFIX: Readonly<Record<RatePeriodId, string>> = {
  daily: "a working day",
  weekly: "a week",
  monthly: "a month",
};

/** A rate per working day expressed over a named period. */
const rateIn = (perWorkingDay: number, period: RatePeriodId): number =>
  perWorkingDay * WORKING_RATE_PERIODS[period].days;

/** A rate in its period. The noun follows the figure as printed: 1.003 is `1 review`. */
const sayRate = (rate: number, noun: string, period: RatePeriodId): string => {
  const figure = formatRate(rate);
  return `${figure} ${noun}${figure === "1" ? "" : "s"} ${PERIOD_SUFFIX[period]}`;
};

/** How a rate is said in a sentence: `1.2 commits a working day`. */
export const describeRate = (perWorkingDay: number, noun: string): string => {
  const { value, period } = legibleRate(perWorkingDay);
  return sayRate(value, noun, period);
};

/**
 * Two rates said in one sentence, in **one** period.
 *
 * The period is chosen from the reference alone and both figures are then
 * expressed in it. Letting each half pick its own — which is what calling
 * {@link describeRate} twice does — puts them in different units whenever they
 * straddle one a day, and the sentence then reads as the opposite of the score
 * it is explaining: twenty reviews over twenty working days against a team
 * average of half a day comes out as "1 review a working day against the team's
 * average of 2.5 reviews a week", which looks well behind the team beside a
 * score of full marks. Per-person means for merged pull requests and reviews
 * sit below one a day on most teams while an active contributor sits above it,
 * so that straddle is the common case rather than a corner.
 *
 * The reference is what chooses, not the person, so the unit does not jump
 * about from row to row as the figure being explained changes.
 */
export const describeRatePair = (
  perWorkingDay: number,
  referencePerWorkingDay: number,
  noun: string,
): { readonly value: string; readonly reference: string } => {
  const { period } = legibleRate(referencePerWorkingDay);

  const say = (rate: number): string => sayRate(rateIn(rate, period), noun, period);

  return { value: say(perWorkingDay), reference: say(referencePerWorkingDay) };
};
