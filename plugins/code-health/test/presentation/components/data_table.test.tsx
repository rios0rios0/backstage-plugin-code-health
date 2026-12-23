import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ColumnFiltersState, SortingState } from "@tanstack/react-table";
import { useTable } from "@tanstack/react-table";
import { useMemo, useState } from "react";
import type { DataTableColumn } from "../../../src/presentation/components/data_table";
import { DataTable, dataTableFeatures } from "../../../src/presentation/components/data_table";

interface Entry {
  readonly label: string | null;
}

const COLUMNS: DataTableColumn<Entry>[] = [
  { accessorKey: "label", header: "Label", filterFn: "includesString" },
];

/**
 * One column that names no sort function, which is how nearly every column of
 * the real tables is written, with its sorting and filters held where theirs
 * are. What it exercises is therefore what `dataTableFeatures` registers.
 */
const Harness = ({ labels }: { labels: readonly (string | null)[] }) => {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const data = useMemo(() => labels.map((label) => ({ label })), [labels]);

  const table = useTable({
    features: dataTableFeatures,
    data,
    columns: COLUMNS,
    state: { sorting, columnFilters },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
  });

  return <DataTable table={table} isLoading={false} />;
};

const labelsInOrder = (): (string | null)[] =>
  within(screen.getByTestId("tableBody"))
    .getAllByRole("cell")
    .map((cell) => cell.textContent);

describe("DataTable", () => {
  it.each([
    ["names by the number in them", ["repo-10", "repo-2", "repo-1"], ["repo-1", "repo-2", "repo-10"]],
    ["versions as versions", ["v1.10.0", "v1.9.10", "v1.9.0"], ["v1.9.0", "v1.9.10", "v1.10.0"]],
    ["words whatever their case", ["beta", "Zeta", "alpha"], ["alpha", "beta", "Zeta"]],
  ])("should order %s when a column names no sort function", (_what, labels, expected) => {
    // given
    // A sort function `dataTableFeatures` does not register is not an error:
    // the table quietly compares character codes, and puts each of these in
    // the order it was handed or a worse one.
    render(<Harness labels={labels} />);

    // when
    fireEvent.click(screen.getByText("Label"));

    // then
    expect(labelsInOrder()).toEqual(expected);
  });

  it("should open a text column in alphabetical order when its first row is empty", () => {
    // given
    // The direction of the first click is read off the values, and a repository
    // with no language at the top of the table says nothing about the column.
    render(<Harness labels={[null, "TypeScript", "Go"]} />);

    // when
    fireEvent.click(screen.getByText("Label"));

    // then
    expect(labelsInOrder()).toEqual(["", "Go", "TypeScript"]);
  });

  it("should match a text filter when it is typed in another case", () => {
    // given
    render(<Harness labels={["Platform", "payments"]} />);

    // when
    fireEvent.change(screen.getByLabelText("Filter label"), { target: { value: "PLAT" } });

    // then
    expect(labelsInOrder()).toEqual(["Platform"]);
  });
});
