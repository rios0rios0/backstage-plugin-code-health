import { equivalentAddressesOf } from "../../../src/domain/entities/email_domains";

describe("equivalentAddressesOf", () => {
  it("should put the same name on every other equivalent domain", () => {
    // given
    const domains = ["acme.com", "acme.io", "acme.dev"];

    // when
    const addresses = equivalentAddressesOf("Jane.Doe@ACME.io", domains);

    // then
    expect(addresses).toEqual(["jane.doe@acme.com", "jane.doe@acme.dev"]);
  });

  it.each([
    ["another domain", "jane@example.net"],
    ["a subdomain of one of them", "jane@mail.acme.com"],
    ["a domain that ends in one of them", "jane@notacme.com"],
    ["a login rather than an address", "jane"],
    ["nothing before the @", "@acme.com"],
    ["one of the domains and nothing else", "acme.com"],
  ])("should find none when the account is on %s", (_what, email) => {
    // given
    const domains = ["acme.com", "acme.io"];

    // when
    const addresses = equivalentAddressesOf(email, domains);

    // then
    expect(addresses).toEqual([]);
  });

  it("should find none when no domains are equivalent", () => {
    // given / when
    const addresses = equivalentAddressesOf("jane@acme.com", []);

    // then
    expect(addresses).toEqual([]);
  });
});
