/**
 * The same address on each of the other domains its own is equivalent to.
 *
 * An organisation that changes its domain does not change it everywhere on one
 * day. The directory can have moved while the HR system has not, or the other
 * way round, and until both have, one person has two addresses that differ in
 * nothing but the domain.
 *
 * Only for the domains an operator names. The same name at two domains nobody
 * vouched for is two people as easily as one.
 */
export const equivalentAddressesOf = (
  email: string,
  equivalentDomains: readonly string[],
): readonly string[] => {
  const address = email.toLowerCase();
  const at = address.lastIndexOf("@");
  const domain = address.slice(at + 1);
  if (at <= 0 || !equivalentDomains.includes(domain)) return [];

  return equivalentDomains
    .filter((other) => other !== domain)
    .map((other) => `${address.slice(0, at)}@${other}`);
};
