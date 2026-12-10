/**
 * A `SearchClient` for Typesense, using the official `typesense` client, for keys minted by the openedx-search
 * Typesense adapter.
 *
 * A minted key is a scoped search key that embeds the index's `query_by` and `query_by_weights`, a `filter_by` that
 * limits it to the index and to what the user may see, and `exclude_fields` for the hidden digest companions.
 * Typesense applies the embedded parameters over the request's, so requests send no `query_by` (Typesense does not
 * require one when the key has it) and cannot narrow the fields keywords are matched against. Any `filter_by` sent is
 * ANDed with the key's.
 *
 * Every request goes through `/multi_search`, as the adapter's own searches do: a `GET` search refuses a query string
 * over 4000 characters, which a filter on a few hundred digests exceeds.
 */
import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../core/highlight';
import {
  FACET_VALUES_LIMIT,
  type FacetValue,
  type FacetValuesQuery,
  type SearchClient,
  type SearchQuery,
  type SearchResult,
} from './searchClient';
import { toTypesenseFilter } from './typesenseFilter';

/** Meilisearch's default page size, so a query without a limit gets as many hits on either engine (Typesense's is 10). */
const DEFAULT_LIMIT = 20;

/** How many words a cropped field keeps around the match: Meilisearch's default `cropLength`. */
const CROP_LENGTH = 10;

/** Marks where a cropped field was cut: Meilisearch's default `cropMarker`. */
const CROP_MARKER = '…';

type TypesenseParams = Record<string, string | number>;

/** A highlighted string: `value` is the whole text, `snippet` the words around the match. */
interface TypesenseHighlight {
  matched_tokens: unknown[];
  snippet?: string;
  value?: string;
}

interface TypesenseResult {
  found?: number;
  hits?: { document: Record<string, any>; highlight?: Record<string, unknown>; }[];
  facet_counts?: { field_name: string; counts: FacetValue[]; }[];
  code?: number;
  error?: string;
}

/** The part of the `typesense` search-only client used here. */
interface TypesenseSdkClient {
  multiSearch: {
    perform(request: { searches: TypesenseParams[]; }): Promise<{ results: TypesenseResult[]; }>;
  };
}

type TypesenseSdkClientConstructor = new(options: {
  nodes: { url: string; }[];
  apiKey: string;
  sendApiKeyAsQueryParam: boolean;
}) => TypesenseSdkClient;

// The search-only client, not the package root, which also bundles the admin client. It is loaded with `require`
// because TypeScript would otherwise read the package's declarations, which use TypeScript 5 syntax (`const` type
// parameters) that the TypeScript 4.9 used here cannot parse.
const { default: TypesenseSearchClient }: { default: TypesenseSdkClientConstructor; } = require(
  'typesense/lib/Typesense/SearchClient',
);

const isObject = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isHighlight = (value: unknown): value is TypesenseHighlight => isObject(value) && 'matched_tokens' in value;

/** Cuts a text that matched nothing down to its first words, as Meilisearch crops it. */
const cropStart = (text: string): string => {
  const words = text.split(/\s+/);
  return words.length > CROP_LENGTH ? `${words.slice(0, CROP_LENGTH).join(' ')}${CROP_MARKER}` : text;
};

/** Marks the ends of a Typesense snippet that were cut from `text`, as Meilisearch marks a cropped text. */
const markSnippet = (text: string, snippet: string): string => {
  const plain = snippet.split(HIGHLIGHT_PRE_TAG).join('').split(HIGHLIGHT_POST_TAG).join('');
  return `${text.startsWith(plain) ? '' : CROP_MARKER}${snippet}${text.endsWith(plain) ? '' : CROP_MARKER}`;
};

/**
 * Formats the strings of `value` like Meilisearch's `_formatted`. Typesense's `highlight` mirrors the document, with an
 * entry for each string that matched: a full field (`highlight_full_fields`) has the whole text in `value`, any other
 * only the words around the match in `snippet`. A cropped string that matched nothing is cut to its first words.
 */
const formatValue = (value: unknown, highlight: unknown, crop: boolean): unknown => {
  if (typeof value === 'string') {
    if (isHighlight(highlight)) {
      if (highlight.value !== undefined) {
        return highlight.value;
      }
      if (highlight.snippet !== undefined) {
        return crop ? markSnippet(value, highlight.snippet) : highlight.snippet;
      }
    }
    return crop ? cropStart(value) : value;
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => formatValue(item, Array.isArray(highlight) ? highlight[index] : undefined, crop));
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        formatValue(item, isObject(highlight) ? highlight[key] : undefined, crop),
      ]),
    );
  }
  return value;
};

/** Returns the document with the requested top-level fields highlighted and cropped, like Meilisearch's `_formatted`. */
const formatDocument = (
  document: Record<string, any>,
  highlight: Record<string, unknown> = {},
  { highlightFields = [], cropFields = [] }: SearchQuery,
): Record<string, any> => ({
  ...document,
  ...Object.fromEntries(
    highlightFields
      .filter((field) => field in document)
      .map((field) => [field, formatValue(document[field], highlight[field], cropFields.includes(field))]),
  ),
});

/** Builds the Typesense search parameters of a query. */
export const toTypesenseSearch = async (query: SearchQuery): Promise<TypesenseParams> => {
  if (query.searchFields) {
    throw new Error('Typesense keys fix the fields keywords are matched against; searchFields is not supported');
  }
  const params: TypesenseParams = {
    collection: query.indexName,
    q: query.q || '*',
    offset: query.offset ?? 0,
    limit: query.limit ?? DEFAULT_LIMIT,
  };
  const filterBy = await toTypesenseFilter(query.filter);
  if (filterBy) {
    params.filter_by = filterBy;
  }
  if (query.facets?.length) {
    params.facet_by = query.facets.join(',');
    // Typesense returns 10 values per facet by default.
    params.max_facet_values = FACET_VALUES_LIMIT;
  }
  if (query.sort?.length) {
    params.sort_by = query.sort.map(({ field, direction }) => `${field}:${direction}`).join(',');
  }
  if (query.highlightFields) {
    const cropFields = query.cropFields ?? [];
    // `highlight_fields` is left at its default, every `query_by` field. Typesense 30.2 never answers a search whose
    // `highlight_fields` names an object field such as `published`.
    params.highlight_full_fields = query.highlightFields.filter((field) => !cropFields.includes(field)).join(',');
    params.highlight_start_tag = HIGHLIGHT_PRE_TAG;
    params.highlight_end_tag = HIGHLIGHT_POST_TAG;
    // A field longer than this many words is cut down to the words around the match.
    params.snippet_threshold = CROP_LENGTH;
    params.highlight_affix_num_tokens = CROP_LENGTH / 2;
  }
  if (query.retrieveFields) {
    params.include_fields = query.retrieveFields.join(',');
  }
  return params;
};

const toFacetCounts = (result: TypesenseResult): SearchResult['facetCounts'] =>
  Object.fromEntries(
    (result.facet_counts ?? []).map(({ field_name: field, counts }) => [
      field,
      Object.fromEntries(counts.map(({ value, count }) => [value, count])),
    ]),
  );

const toSearchResult = (result: TypesenseResult, query: SearchQuery): SearchResult => {
  const hits = (result.hits ?? []).map(({ document, highlight }) => (
    query.highlightFields ?
      { ...document, _formatted: formatDocument(document, highlight, query) } :
      document
  ));
  return { hits, totalHits: result.found ?? hits.length, facetCounts: toFacetCounts(result) };
};

export class TypesenseClient implements SearchClient {
  readonly canRestrictSearchFields = false;

  private readonly client: TypesenseSdkClient;

  constructor(readonly host: string, readonly apiKey: string) {
    this.client = new TypesenseSearchClient({
      nodes: [{ url: host }],
      apiKey,
      // Send the key in a header rather than the query string, where server and proxy logs would record it.
      sendApiKeyAsQueryParam: false,
    });
  }

  /** Runs the searches; `/multi_search` answers HTTP 200 even when one of them fails, so each result is checked. */
  private async perform(searches: TypesenseParams[]): Promise<TypesenseResult[]> {
    const { results } = await this.client.multiSearch.perform({ searches });
    return results.map((result) => {
      if (result.error !== undefined) {
        throw new Error(`Typesense search failed (HTTP ${result.code}): ${result.error}`);
      }
      return result;
    });
  }

  async multiSearch(queries: SearchQuery[]): Promise<SearchResult[]> {
    const results = await this.perform(await Promise.all(queries.map(toTypesenseSearch)));
    return results.map((result, index) => toSearchResult(result, queries[index]));
  }

  async search(query: SearchQuery): Promise<SearchResult> {
    const [result] = await this.multiSearch([query]);
    return result;
  }

  async searchFacetValues(query: FacetValuesQuery): Promise<FacetValue[]> {
    const params: TypesenseParams = {
      collection: query.indexName,
      q: query.q || '*',
      limit: 0,
      facet_by: query.facetName,
      max_facet_values: FACET_VALUES_LIMIT,
      // `facet_query` matches the start of the words of each value. Callers check the values they get back, so a value
      // matched through a typo would be dropped, and could push a real match out of the `max_facet_values` returned.
      facet_query_num_typos: 0,
    };
    if (query.facetQuery) {
      params.facet_query = `${query.facetName}:${query.facetQuery}`;
    }
    const filterBy = await toTypesenseFilter(query.filter);
    if (filterBy) {
      params.filter_by = filterBy;
    }
    const [result] = await this.perform([params]);
    return (result.facet_counts?.[0]?.counts ?? []).map(({ value, count }) => ({ value, count }));
  }
}
