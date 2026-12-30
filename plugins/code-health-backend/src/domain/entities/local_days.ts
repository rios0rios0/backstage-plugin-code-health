import { addDays, daysInRange, startOfDay, type Day } from "./day";

/**
 * The days of one time zone between two dates, indexed for placing instants.
 *
 * A year of a fleet's history is hundreds of thousands of events, and asking
 * the time zone database which day each of them fell on adds seconds to a
 * request. The start of every day is worked out once instead, daylight saving
 * included, and each instant is then found among them by halving.
 */
export class LocalDays {
  private readonly days: readonly Day[];
  /** When each day starts and, one past them, when the last one is over. */
  private readonly starts: readonly number[];

  /** Both `first` and `last` are included. */
  constructor(first: Day, last: Day, timeZone: string) {
    this.days = daysInRange(first, last);
    this.starts = [...this.days, addDays(last, 1)].map((day) =>
      startOfDay(day, timeZone).getTime(),
    );
  }

  /** The day an instant falls on, or null outside the days this covers. */
  dayOf(instant: Date): Day | null {
    const at = instant.getTime();
    const [opens = Infinity] = this.starts;
    if (at < opens) return null;

    // The answer is always in `[low, high)`: the day at `low` has started, and
    // the one at `high`, when there is one, has not.
    let low = 0;
    let high = this.starts.length;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if ((this.starts[middle] ?? Infinity) <= at) low = middle;
      else high = middle;
    }
    // One past the last day is where the range ends, and has no day of its own.
    return this.days[low] ?? null;
  }
}
