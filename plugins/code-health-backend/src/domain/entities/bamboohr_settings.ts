/**
 * Where holidays and approved leave are read from.
 *
 * A pass costs a handful of requests whatever the size of the company: a page
 * of employees at a time, one list of the leave approved over the retained
 * history, and the company's holidays. The allowance is there so a provider
 * that keeps paging cannot run away with the snapshot pass.
 */
export interface BambooHrSettings {
  /** Site root, e.g. `https://acme.bamboohr.com`, with no trailing slash. */
  readonly baseUrl: string | null;
  readonly apiKey: string | null;
  /**
   * Time-off types that do not mean somebody was away, by the name BambooHR
   * gives them.
   *
   * A company can record working from home, travel or on-call duty through the
   * same request form as a vacation. Those are working days.
   */
  readonly ignoredTimeOffTypes: readonly string[];
  /** Requests one snapshot pass may spend on BambooHR. */
  readonly requestBudgetPerRun: number;
}

export const DEFAULT_BAMBOOHR_REQUEST_BUDGET_PER_RUN = 100;

/** Whether BambooHR has enough configuration to be asked anything at all. */
export const isBambooHrConfigured = (settings: BambooHrSettings): boolean =>
  settings.baseUrl !== null && settings.apiKey !== null;
