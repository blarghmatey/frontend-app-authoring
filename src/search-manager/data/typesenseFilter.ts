/**
 * Renders a `SearchFilter` in Typesense `filter_by` syntax, the way the openedx-search Typesense adapter renders its
 * own filters.
 *
 * Typesense compares string values after tokenizing them, so `a-b`, `AB` and `a_b` all match each other. To keep
 * filters exact, the adapter indexes a hidden `<field>__exact` companion beside every filterable string field, holding
 * the SHA-256 hex digest of each value, and filters on the digests. This renderer does the same, hashing each value
 * with Web Crypto. Only `id` is compared exactly by Typesense, so it is filtered on directly.
 *
 * Every field the Studio search filters on is a filterable string field of the index, so every other field is filtered
 * on its companion. A filter on a field without one fails in Typesense instead of silently over-matching.
 */
import {
  matchNothingField,
  parseCondition,
  type FacetFilter,
  type SearchFilter,
} from '../core/filters';

/** The suffix of the digest companion of a filterable string field. */
export const EXACT_SUFFIX = '__exact';

/** Fields Typesense compares exactly, so they are filtered on without a digest. */
const DIRECT_FIELDS = new Set(['id']);

/** Returns the SHA-256 hex digest of the UTF-8 bytes of `value`, as the adapter computes it. */
export const digest = async (value: string): Promise<string> => {
  if (!globalThis.crypto?.subtle) {
    throw new Error(
      'Typesense search filters need Web Crypto, which browsers only provide over HTTPS or on localhost.',
    );
  }
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
};

/**
 * Quotes a value with backticks, so commas, parentheses and operators in it stay literal. Typesense has no escape for
 * a backtick, and a value containing one silently matches a different value, so it is refused.
 */
const literal = (value: string) => {
  if (value.includes('`')) {
    throw new Error('Typesense cannot filter on a value containing a backtick');
  }
  return `\`${value}\``;
};

const filterField = (field: string) => (DIRECT_FIELDS.has(field) ? field : `${field}${EXACT_SUFFIX}`);

const toCondition = async (condition: string): Promise<string> => {
  const { field, value, negated } = parseCondition(condition);
  const operand = DIRECT_FIELDS.has(field) ? literal(value) : literal(await digest(value));
  // On a list field, `:!=` keeps the documents that don't contain the value. Like Meilisearch's `NOT`, it also keeps
  // the documents that don't have the field.
  return `${filterField(field)}:${negated ? '!=' : '='}${operand}`;
};

const toEntry = async (entry: FacetFilter): Promise<string> => {
  const nothingField = matchNothingField(entry);
  if (nothingField !== undefined) {
    // Render a filter that matches nothing, in case a hook did not skip the search.
    return `${filterField(nothingField)}:=[]`;
  }
  if (Array.isArray(entry)) {
    return `(${(await Promise.all(entry.map(toCondition))).join(' || ')})`;
  }
  return toCondition(entry);
};

/** Converts a `SearchFilter` into a Typesense `filter_by` expression. An empty filter gives an empty string. */
export const toTypesenseFilter = async (filter: SearchFilter = []): Promise<string> => (
  (await Promise.all(filter.map(toEntry))).join(' && ')
);
