import type { ContributorWorkingTime } from "@rios0rios0/backstage-plugin-code-health-common";
import type { ContributorMetricRow } from "../repositories/code_health_store";
import { addDays, daysInRange, isWeekend, lastDayOf, startOfDay, toDay, type Day } from "./day";
import type { PersonDirectory } from "./person_directory";
import type { TimeOffDay } from "./time_off";

/** How many days somebody was expected to work, and what came off the weekdays. */
export type ExpectedDays = Pick<
  ContributorWorkingTime,
  "workingDays" | "weekdays" | "holidays" | "leaveDays"
>;

/** A half-open stretch of time, `[from, to)`. */
export interface TimeSpan {
  readonly from: Date;
  readonly to: Date;
}

/** A weekday a span reaches into, and how much of that day it holds. */
interface HeldWeekday {
  readonly day: Day;
  readonly share: number;
}

/**
 * Hours are the finest grain anything here is measured in, and four decimals of
 * a day are under ten seconds. Rounding there keeps `0.1 + 0.2` off the wire.
 */
const toDayFraction = (days: number): number => Math.round(days * 10_000) / 10_000;

const NOTHING_OFF: ReadonlyMap<Day, TimeOffDay> = new Map();

/**
 * Who was expected to work on which day.
 *
 * Everybody is expected from Monday to Friday, less what the HR system says
 * about them: a company holiday, or leave that was approved. Without an HR
 * system, or for somebody whose account in it nobody has linked, only the
 * weekends come off.
 *
 * Accounts are resolved to people here rather than when they were collected,
 * like every other source's, so linking somebody's HR account gives them back
 * every day off the plugin has ever read about.
 */
export class WorkingCalendar {
  /** The day the calendar was opened on, which is still going on. */
  readonly today: Day;
  private readonly shareOfToday: number;
  private readonly offByPerson: ReadonlyMap<string, ReadonlyMap<Day, TimeOffDay>>;
  private readonly weekdaysBySpan = new Map<string, readonly HeldWeekday[]>();

  constructor(
    private readonly options: {
      readonly timeOff: readonly ContributorMetricRow<TimeOffDay>[];
      readonly people: PersonDirectory;
      readonly timeZone: string;
      readonly now: Date;
    },
  ) {
    this.today = toDay(options.now, options.timeZone);
    const opens = startOfDay(this.today, options.timeZone).getTime();
    const closes = startOfDay(addDays(this.today, 1), options.timeZone).getTime();
    this.shareOfToday = (options.now.getTime() - opens) / (closes - opens);

    const offByPerson = new Map<string, Map<Day, TimeOffDay>>();
    for (const { contributorKey, day, payload } of options.timeOff) {
      const person = options.people.keyOf({ source: "bamboohr", sourceKey: contributorKey });
      const days = offByPerson.get(person) ?? new Map<Day, TimeOffDay>();
      const known = days.get(day);
      // Two accounts of one person describe one day between them, so their
      // leave adds up and never past the whole of it.
      days.set(day, {
        leave: Math.min(1, (known?.leave ?? 0) + payload.leave),
        holiday: (known?.holiday ?? false) || payload.holiday,
      });
      offByPerson.set(person, days);
    }
    this.offByPerson = offByPerson;
  }

  /** How much of a day somebody was expected to work, from none of it to 1. */
  expectedOn(person: string, day: Day): number {
    if (isWeekend(day)) return 0;
    const off = this.offByPerson.get(person)?.get(day);
    if (off === undefined) return 1;
    return off.holiday ? 0 : 1 - off.leave;
  }

  /**
   * Whether nothing at all was expected: a weekend, a holiday, or a full day of
   * leave. Half a day of leave is a shorter day at work, not a day off.
   */
  isDayOff(person: string, day: Day): boolean {
    return this.expectedOn(person, day) <= 0;
  }

  /**
   * When the run of days off around this day began.
   *
   * A weekend inside a fortnight of leave began when the leave did, which is
   * what tells work finished before somebody left from work done while away.
   */
  dayOffSince(person: string, day: Day): Date {
    let first = day;
    while (this.isDayOff(person, addDays(first, -1))) first = addDays(first, -1);
    return startOfDay(first, this.options.timeZone);
  }

  /**
   * The days somebody was expected to work in a span.
   *
   * Only the part of a day the span holds is counted, and only up to now:
   * nobody is behind on a Friday that has not happened.
   */
  expectedDaysIn(person: string, span: TimeSpan): ExpectedDays {
    const off = this.offByPerson.get(person) ?? NOTHING_OFF;
    let weekdays = 0;
    let holidays = 0;
    let leaveDays = 0;

    for (const { day, share } of this.weekdaysIn(span)) {
      const taken = off.get(day);
      weekdays += share;
      if (taken?.holiday) holidays += share;
      else leaveDays += share * (taken?.leave ?? 0);
    }

    return {
      workingDays: toDayFraction(weekdays - holidays - leaveDays),
      weekdays: toDayFraction(weekdays),
      holidays: toDayFraction(holidays),
      leaveDays: toDayFraction(leaveDays),
    };
  }

  /**
   * The working days among whole ones, for what is stored a day at a time.
   *
   * The day still going on counts as far as it has gone, and none to come does.
   */
  workingDaysAmong(person: string, days: readonly Day[]): number {
    return toDayFraction(
      days.reduce((total, day) => total + this.expectedOn(person, day) * this.passedOf(day), 0),
    );
  }

  /** How much of a day has passed, from none of it to 1. */
  private passedOf(day: Day): number {
    if (day === this.today) return this.shareOfToday;
    return day < this.today ? 1 : 0;
  }

  /**
   * Kept per span, because one is asked about once for every person on the
   * dashboard and finding where its days start is the slow half of the answer.
   */
  private weekdaysIn({ from, to }: TimeSpan): readonly HeldWeekday[] {
    const key = `${from.getTime()}/${to.getTime()}`;
    const known = this.weekdaysBySpan.get(key);
    if (known !== undefined) return known;

    const { timeZone, now } = this.options;
    const end = Math.min(to.getTime(), now.getTime());
    const weekdays =
      end <= from.getTime()
        ? []
        : daysInRange(toDay(from, timeZone), lastDayOf(new Date(end), timeZone))
            .filter((day) => !isWeekend(day))
            .map((day) => {
              const opens = startOfDay(day, timeZone).getTime();
              const closes = startOfDay(addDays(day, 1), timeZone).getTime();
              const held = Math.min(closes, end) - Math.max(opens, from.getTime());
              return { day, share: held / (closes - opens) };
            });
    this.weekdaysBySpan.set(key, weekdays);
    return weekdays;
  }
}
