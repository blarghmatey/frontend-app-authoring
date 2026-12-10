/**
 * Temporary bridge: converts a `SearchFilter` (InstantSearch `facetFilters` format) into the filter syntax of
 * the `meilisearch` client that Authoring still uses. Remove it when search-manager switches to the
 * InstantSearch search client.
 */
import {
  matchNothingField,
  parseCondition,
  type FacetFilter,
  type SearchFilter,
} from '../core/filters';

/** A filter in Meilisearch's array form: top-level entries are ANDed, inner arrays are ORed. */
export type MeiliFilter = (string | string[])[];

const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const toCondition = (condition: string): string => {
  const { field, value, negated } = parseCondition(condition);
  return `${negated ? 'NOT ' : ''}${field} = ${quote(value)}`;
};

const toEntry = (entry: FacetFilter): string | string[] => {
  const nothingField = matchNothingField(entry);
  if (nothingField !== undefined) {
    // Render a filter that matches nothing, in case a hook did not skip the search.
    return `${nothingField} IN []`;
  }
  return Array.isArray(entry) ? entry.map(toCondition) : toCondition(entry);
};

/** Converts a `SearchFilter` into a Meilisearch filter. */
export const toMeiliFilter = (filter: SearchFilter = []): MeiliFilter => filter.map(toEntry);
