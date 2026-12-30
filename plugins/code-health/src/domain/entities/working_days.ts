import type {
  ContributorSummary,
  ContributorWorkingTime,
  IntegrationCapabilities,
} from "@rios0rios0/backstage-plugin-code-health-common";
import {
  describeExtraDays,
  describeWorkingDays,
  formatDecimal,
} from "@rios0rios0/backstage-plugin-code-health-common";

/**
 * What the screens say about the days behind somebody's figures.
 *
 * The score, the averages and the contributors table all rest on one number of
 * working days, and each has to say where it came from. The sentences live
 * here so they cannot describe one person's month three ways.
 */

/** Sentences one after the other, leaving out those there was no reason to say. */
const prose = (...sentences: readonly (string | null)[]): string =>
  sentences.filter((sentence) => sentence !== null).join(" ");

/** A number of days with its noun, singular by what is printed: 0.98 prints as 1. */
export const daysSaid = (count: number, noun: string): string => {
  const said = formatDecimal(count);
  return `${said} ${noun}${said === "1" ? "" : "s"}`;
};

/**
 * What came off somebody's weekdays, short enough for a table cell: `2
 * holidays · 4.5 days of leave`. Null when nothing did.
 */
export const timeOffNote = ({
  holidays,
  leaveDays,
}: ContributorWorkingTime): string | null => {
  const off = [
    ...(holidays > 0 ? [daysSaid(holidays, "holiday")] : []),
    ...(leaveDays > 0 ? [`${daysSaid(leaveDays, "day")} of leave`] : []),
  ];
  return off.length === 0 ? null : off.join(" · ");
};

/**
 * How many days a figure rests on, and what became of the work done on the
 * others: `Scored over 17 working days: 23 weekdays less 2 holidays and 4 days
 * of leave. Work on 1 day off counts as extra, on top of a full week of work.`
 */
export const workingDaysNote = (lead: string, time: ContributorWorkingTime): string =>
  prose(`${lead} ${describeWorkingDays(time)}.`, describeExtraDays(time));

/**
 * Why a card has nothing to say about somebody with no working day in the
 * range.
 *
 * The two causes send a reader to different places. A range that is one Sunday
 * needs a wider range; somebody who was away for all of it needs nothing, and
 * a card that only said "nothing was recorded" would read as their failure.
 */
export const noWorkingDayNote = (
  { workingTime }: ContributorSummary,
  consequence: string,
): string => {
  if (workingTime === undefined || workingTime.weekdays <= 0) {
    return `This range holds no weekday, so ${consequence}.`;
  }
  return prose(
    `This person was off on every weekday of this range (${describeWorkingDays(
      workingTime,
    )}), so ${consequence}.`,
    describeExtraDays(workingTime),
  );
};

const COUNTS_ON_TOP =
  "counts on top, with no working day added for it, but only in a week whose working days were all worked: in any other week it stood in for one of them, and is left out.";

/**
 * Which days a rate is taken over, as this install knows them.
 *
 * Weekends come off everywhere. Holidays and leave come off only where
 * BambooHR names them, so an install without it has to say the opposite: that
 * a fortnight of leave still lowers somebody's figures there.
 */
export const daysOffRule = (capabilities: IntegrationCapabilities): string =>
  capabilities.bamboohr === true
    ? `Weekends, company holidays and approved leave are not working days, so being away lowers nothing. Work done on a day off ${COUNTS_ON_TOP}`
    : `Weekends are not working days. Work done on one ${COUNTS_ON_TOP} Holidays and leave do count as working days here, because BambooHR, which would name them, is not configured.`;

/**
 * Whether BambooHR is on and still cannot say when this person was away,
 * because no account of it is linked to them.
 *
 * Every weekday counts as a working day for them until one is, so the leave
 * that lowers nobody else's figures lowers theirs. Nothing on the row looks
 * wrong when that happens, which is why the screens have to point it out.
 */
export const lacksBambooHrAccount = (
  summary: ContributorSummary,
  capabilities: IntegrationCapabilities,
): boolean =>
  capabilities.bamboohr === true &&
  !summary.identities.some((identity) => identity.source === "bamboohr");
