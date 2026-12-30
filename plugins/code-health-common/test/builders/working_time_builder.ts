import type { ContributorSummary } from "../../src/contributor_summary";
import type { ContributorWorkingTime, CountedOutput } from "../../src/working_time";
import { countedOutputOf } from "../../src/working_time";

/**
 * Builds the days one row is held against.
 *
 * Starts from the row it is for, because the usual case is that everything on
 * it is counted: a test about a day off names only the figures that differ.
 */
export class WorkingTimeBuilder {
  private weekdays = 20;
  private holidays = 0;
  private leaveDays = 0;
  private extraDaysCounted = 0;
  private extraDaysLeftOut = 0;
  private codingDays: number | null = null;
  private ticketDays: number | null = null;
  private documentationDays: number | null = null;
  private counted: CountedOutput;

  private constructor(summary: ContributorSummary) {
    this.counted = countedOutputOf(summary);
  }

  static of(summary: ContributorSummary): WorkingTimeBuilder {
    return new WorkingTimeBuilder(summary);
  }

  withWeekdays(weekdays: number): this {
    this.weekdays = weekdays;
    return this;
  }

  withHolidays(holidays: number): this {
    this.holidays = holidays;
    return this;
  }

  withLeaveDays(leaveDays: number): this {
    this.leaveDays = leaveDays;
    return this;
  }

  withExtraDaysCounted(extraDaysCounted: number): this {
    this.extraDaysCounted = extraDaysCounted;
    return this;
  }

  withExtraDaysLeftOut(extraDaysLeftOut: number): this {
    this.extraDaysLeftOut = extraDaysLeftOut;
    return this;
  }

  /** The working days WakaTime was read for. All of them, unless a test says otherwise. */
  withCodingDays(codingDays: number): this {
    this.codingDays = codingDays;
    return this;
  }

  /** The working days Jira was read for. All of them, unless a test says otherwise. */
  withTicketDays(ticketDays: number): this {
    this.ticketDays = ticketDays;
    return this;
  }

  withDocumentationDays(documentationDays: number | null): this {
    this.documentationDays = documentationDays;
    return this;
  }

  withCounted(counted: Partial<CountedOutput>): this {
    this.counted = { ...this.counted, ...counted };
    return this;
  }

  build(): ContributorWorkingTime {
    const workingDays = this.weekdays - this.holidays - this.leaveDays;
    return {
      workingDays,
      codingDays: this.codingDays ?? workingDays,
      ticketDays: this.ticketDays ?? workingDays,
      weekdays: this.weekdays,
      holidays: this.holidays,
      leaveDays: this.leaveDays,
      extraDaysCounted: this.extraDaysCounted,
      extraDaysLeftOut: this.extraDaysLeftOut,
      documentationDays: this.documentationDays,
      counted: this.counted,
    };
  }
}
