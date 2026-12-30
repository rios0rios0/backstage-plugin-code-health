import type { EnrichmentContext } from "../../src/domain/services/snapshot_enricher";
import type {
  TimeOffEnricher,
  TimeOffHarvest,
  TimeOffWindow,
} from "../../src/domain/services/time_off_enricher";

/** Answers with the harvest or the failure it was last given. */
export class StubTimeOffEnricher implements TimeOffEnricher {
  private requestsPerFetch = 1;

  private answer: TimeOffHarvest | Error = {
    identities: [],
    unrecognisable: 0,
    peopleWithLeave: 0,
    byDay: new Map(),
  };

  /** Every window asked for, in order. */
  readonly windows: TimeOffWindow[] = [];

  /** Runs once the question is asked, for a test about what happens meanwhile. */
  whenAsked: (() => void) | null = null;

  withHarvest(harvest: TimeOffHarvest): this {
    this.answer = harvest;
    return this;
  }

  withFailure(failure: Error): this {
    this.answer = failure;
    return this;
  }

  withRequestCost(requests: number): this {
    this.requestsPerFetch = requests;
    return this;
  }

  async fetchWindow(window: TimeOffWindow, context: EnrichmentContext): Promise<TimeOffHarvest> {
    this.windows.push(window);
    this.whenAsked?.();
    for (let index = 0; index < this.requestsPerFetch; index += 1) context.budget.consume();
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
}
