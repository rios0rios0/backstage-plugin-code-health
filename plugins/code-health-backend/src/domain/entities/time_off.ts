/**
 * What an HR system says about one person on one day: how much of it they were
 * away for.
 *
 * Stored per account and per day, and only for days with something to say. A
 * day with no row is a day the person was expected to work, or one nobody has
 * collected yet; either way it is held against them as every day was before.
 *
 * This is all that is kept. What kind of leave it was, why it was taken and
 * who approved it are read past and never stored, because nothing here needs
 * them and a sick day is nobody's business on a dashboard about code.
 */
export interface TimeOffDay {
  /**
   * Share of the day covered by approved leave, from 0 to 1. Half a day off is
   * `0.5`, and a holiday nobody booked leave on is `0`.
   */
  readonly leave: number;
  /** Whether the company gave this person the day as a holiday. */
  readonly holiday: boolean;
}
