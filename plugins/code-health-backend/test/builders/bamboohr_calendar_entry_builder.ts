/**
 * An entry of the who's-out calendar the way BambooHR returns one, a day long
 * unless a test says otherwise.
 *
 * Ids are numbers here, though strings where the requests are listed. An
 * absence goes by the id of the request behind it, and starts out with the id
 * and the day `BambooHrTimeOffRequestBuilder` starts out with.
 */
export class BambooHrCalendarEntryBuilder {
  private constructor(private entry: Readonly<Record<string, unknown>>) {}

  /** Somebody away. The calendar names them and says nothing about hours or kind. */
  static absenceOf(employeeId: string): BambooHrCalendarEntryBuilder {
    return new BambooHrCalendarEntryBuilder({
      id: 7001,
      type: "timeOff",
      employeeId: Number(employeeId),
      name: "Jane Doe",
      start: "2026-09-23",
      end: "2026-09-23",
    });
  }

  /** A company holiday. The calendar does not say who it is for. */
  static holiday(): BambooHrCalendarEntryBuilder {
    return new BambooHrCalendarEntryBuilder({
      id: 501,
      type: "holiday",
      name: "Founders' Day",
      start: "2026-09-24",
      end: "2026-09-24",
    });
  }

  /** Sets fields by the name BambooHR gives them. */
  with(fields: Readonly<Record<string, unknown>>): this {
    this.entry = { ...this.entry, ...fields };
    return this;
  }

  forRequest(id: number): this {
    return this.with({ id });
  }

  lasting(start: string, end: string): this {
    return this.with({ start, end });
  }

  build(): Readonly<Record<string, unknown>> {
    return this.entry;
  }
}
