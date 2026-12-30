/**
 * An approved request the way BambooHR returns one, eight hours of vacation on
 * one Wednesday unless a test says otherwise.
 *
 * It carries the note, the approver and the employee's name as the real answer
 * does, so that a test can show none of them gets any further.
 */
export class BambooHrTimeOffRequestBuilder {
  private request: Readonly<Record<string, unknown>>;

  private constructor(employeeId: string) {
    this.request = {
      id: "7001",
      employeeId,
      name: "Jane Doe",
      start: "2026-09-23",
      end: "2026-09-23",
      created: "2026-09-01",
      status: { status: "approved", lastChanged: "2026-09-02", lastChangedByUserId: "9" },
      type: { id: "78", name: "Vacation", icon: "palm-trees" },
      amount: { unit: "hours", amount: 8 },
      dates: { "2026-09-23": 8 },
      notes: { employee: "private note", manager: "private reply" },
    };
  }

  static create(employeeId = "101"): BambooHrTimeOffRequestBuilder {
    return new BambooHrTimeOffRequestBuilder(employeeId);
  }

  /** Sets fields by the name BambooHR gives them. */
  with(fields: Readonly<Record<string, unknown>>): this {
    this.request = { ...this.request, ...fields };
    return this;
  }

  ofType(name: string): this {
    return this.with({ type: { id: "79", name, icon: "house" } });
  }

  hoursOn(dates: Readonly<Record<string, number | string>>): this {
    return this.with({ amount: { unit: "hours", amount: 0 }, dates });
  }

  daysOn(dates: Readonly<Record<string, number | string>>): this {
    return this.with({ amount: { unit: "days", amount: 0 }, dates });
  }

  build(): Readonly<Record<string, unknown>> {
    return this.request;
  }
}
