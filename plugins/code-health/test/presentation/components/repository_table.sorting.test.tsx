import { renderInTestApp } from "@backstage/test-utils";
import { fireEvent, screen, within } from "@testing-library/react";
import { RepositoryTable } from "../../../src/presentation/components/repository_table";
import { rootRouteRef } from "../../../src/routes";
import { RepositoryBuilder } from "../../builders/repository_builder";

type Describe = (repository: RepositoryBuilder) => RepositoryBuilder;

/** A heading, the way its first click sorts, a row that sorts lower and one that sorts higher. */
type SortedColumn = [string, "ascending" | "descending", Describe, Describe];

const namesInOrder = (): (string | null)[] =>
  within(screen.getByTestId("tableBody"))
    .getAllByRole("row")
    .map((row) => within(row).getAllByRole("cell")[0].textContent);

describe("RepositoryTable sorting", () => {
  it.each<SortedColumn>([
    ["Owner", "ascending", (r) => r.withOwner("group:default/payments"), (r) => r.withOwner("group:default/platform")],
    ["Branches", "descending", (r) => r.withBranches("main", "one"), (r) => r.withBranches("main", "one", "two")],
    ["CI Status", "ascending", (r) => r.withCiStatus("FAILURE"), (r) => r.withCiStatus("SUCCESS")],
    ["Compliance", "ascending", (r) => r.withComplianceColor("green"), (r) => r.withComplianceColor("red")],
    ["Badges", "ascending", (r) => r.withBadgeStatus({ color: "green", checks: [] }), (r) => r.withBadgeStatus({ color: "yellow", checks: [] })],
    ["Docs", "ascending", (r) => r.withDocumentationState("documented"), (r) => r.withDocumentationState("missing")],
    ["API", "ascending", (r) => r.withApiExposureState("candidate"), (r) => r.withApiExposureState("declared")],
    ["Language", "ascending", (r) => r.withLanguage("Go"), (r) => r.withLanguage("TypeScript")],
    ["Release", "ascending", (r) => r.withLatestRelease({ tagName: "v1.9.0" }), (r) => r.withLatestRelease({ tagName: "v1.10.0" })],
    ["Tag", "ascending", (r) => r.withLatestTag({ name: "v1.9.0" }), (r) => r.withLatestTag({ name: "v1.10.0" })],
    ["Updated", "ascending", (r) => r.withUpdatedAt("2026-01-01T00:00:00Z"), (r) => r.withUpdatedAt("2026-06-01T00:00:00Z")],
    ["Visibility", "ascending", (r) => r.asPrivate(), (r) => r],
    ["Quality Gate", "ascending", (r) => r.withQualityGate("ERROR"), (r) => r.withQualityGate("OK")],
    ["Bugs", "descending", (r) => r.withSonarMetrics({ bugs: 2 }), (r) => r.withSonarMetrics({ bugs: 10 })],
    ["Smells", "descending", (r) => r.withSonarMetrics({ codeSmells: 2 }), (r) => r.withSonarMetrics({ codeSmells: 10 })],
    ["Vulns", "descending", (r) => r.withSonarMetrics({ vulnerabilities: 2 }), (r) => r.withSonarMetrics({ vulnerabilities: 10 })],
    ["Hotspots", "descending", (r) => r.withSonarMetrics({ securityHotspots: 2 }), (r) => r.withSonarMetrics({ securityHotspots: 10 })],
    ["Coverage", "descending", (r) => r.withCoverage(9), (r) => r.withCoverage(80)],
    ["Dups", "descending", (r) => r.withSonarMetrics({ duplications: 2 }), (r) => r.withSonarMetrics({ duplications: 10 })],
    ["Debt", "ascending", (r) => r.withSonarMetrics({ technicalDebt: "2d" }), (r) => r.withSonarMetrics({ technicalDebt: "10d" })],
  ])("should sort on %s when its heading is clicked", async (heading, first, lower, higher) => {
    // given
    // The names run against the column, so a heading that sorted nothing, or
    // sorted on another field, is caught by one of the two clicks.
    await renderInTestApp(
      <RepositoryTable
        repositories={[
          higher(RepositoryBuilder.create()).withName("a-higher").build(),
          lower(RepositoryBuilder.create()).withName("b-lower").build(),
        ]}
        totalCount={2}
        isLoading={false}
      />,
      { mountedRoutes: { "/": rootRouteRef } },
    );
    const ascending = [expect.stringContaining("b-lower"), expect.stringContaining("a-higher")];
    const descending = [...ascending].reverse();

    // when
    fireEvent.click(screen.getByText(heading));

    // then
    expect(namesInOrder()).toEqual(first === "ascending" ? ascending : descending);

    // when
    fireEvent.click(screen.getByText(heading));

    // then
    expect(namesInOrder()).toEqual(first === "ascending" ? descending : ascending);
  });
});
