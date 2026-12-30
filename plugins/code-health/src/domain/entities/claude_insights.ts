import {
  claudeTokenTotal, mergeClaudeMetrics,
  type ContributorSummary, type ContributorTrendPoint,
} from "@rios0rios0/backstage-plugin-code-health-common";
import { seriesOf, type TrendValues } from "./contributor_trend";

export const claudeUsageOf = (contributors: readonly ContributorSummary[]) => {
  const measured = contributors.filter((row) => row.claudeMetrics !== null && row.claudeMetrics !== undefined);
  return {
    people: measured.length,
    metrics: mergeClaudeMetrics(measured.flatMap((row) => row.claudeMetrics === null || row.claudeMetrics === undefined ? [] : [row.claudeMetrics])),
  };
};

/** Tokens per bucket, on the same days off rule as every other chart of a person. */
export const claudeTokenSeries = (points: readonly ContributorTrendPoint[]): TrendValues[] =>
  seriesOf(points, {
    tokens: ({ summary }) =>
      summary.claudeMetrics === null || summary.claudeMetrics === undefined
        ? null
        : claudeTokenTotal(summary.claudeMetrics),
  });

export const claudeUsageRanking = (contributors: readonly ContributorSummary[]) =>
  contributors.flatMap((row) => row.claudeMetrics === null || row.claudeMetrics === undefined ? [] : [{
    id: row.key, label: row.displayName, value: claudeTokenTotal(row.claudeMetrics), avatarUrl: row.avatarUrl,
    detail: "", entityRef: row.entityRef,
  }]).sort((left, right) => right.value - left.value);
