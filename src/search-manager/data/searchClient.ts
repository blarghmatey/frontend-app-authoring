/**
 * The search engine client used by the search-manager API functions.
 *
 * Queries use the engine-agnostic filter and sort models, and results come back in one shape, so `api.ts` does not
 * depend on the engine. Each implementation translates the query for its engine and maps the response back.
 */
import type { SearchFilter } from '../core/filters';
import type { SearchSort } from '../core/sort';
import { MeilisearchClient } from './meilisearchClient';
import { TypesenseClient } from './typesenseClient';

/** The engines the CMS can return credentials for. */
export const SEARCH_ENGINES = ['meilisearch', 'typesense'] as const;

export type SearchEngine = typeof SEARCH_ENGINES[number];

/** What the CMS returns to search one index: the engine, its URL, the index name and a key scoped to the user. */
export interface SearchCredential {
  engine: SearchEngine;
  url: string;
  indexName: string;
  apiKey: string;
}

/**
 * The most values returned for a facet, in facet counts and facet value searches: Meilisearch's default
 * `maxValuesPerFacet`, which Open edX leaves as is. The Typesense client asks for as many.
 */
export const FACET_VALUES_LIMIT = 100;

/** One search request. */
export interface SearchQuery {
  indexName: string;
  /** Keywords to search for. Empty or missing matches every document. */
  q?: string;
  filter?: SearchFilter;
  /** Fields to count the values of, returned in `facetCounts`. */
  facets?: string[];
  /** Sort keys. Missing or empty sorts by relevance. */
  sort?: SearchSort;
  offset?: number;
  limit?: number;
  /**
   * Fields whose matching words are wrapped in `HIGHLIGHT_PRE_TAG`/`HIGHLIGHT_POST_TAG`. Each hit then has a
   * `_formatted` copy of the document with these fields highlighted.
   */
  highlightFields?: string[];
  /** Highlighted fields to cut down to the words around the match. */
  cropFields?: string[];
  /** Only match the keywords against these fields. Only for clients with `canRestrictSearchFields`. */
  searchFields?: string[];
  /** Only return these fields of each document. */
  retrieveFields?: string[];
}

/** The result of one search request. */
export interface SearchResult {
  /** The matching documents, as indexed (snake_case fields). */
  hits: Record<string, any>[];
  totalHits: number;
  /** For each requested facet, the number of matching documents per value. */
  facetCounts: Record<string, Record<string, number>>;
}

/** A search for the values of one facet. */
export interface FacetValuesQuery {
  indexName: string;
  facetName: string;
  /**
   * Only return facet values that start with this text. The match is fuzzy, so callers must check the values they
   * get back.
   */
  facetQuery?: string;
  /** Only count documents that match these keywords. */
  q?: string;
  filter?: SearchFilter;
}

/** A facet value and the number of matching documents that have it. */
export interface FacetValue {
  value: string;
  count: number;
}

export interface SearchClient {
  /** The engine URL. With `apiKey`, part of the React Query keys, so new credentials refetch. */
  readonly host: string;
  readonly apiKey: string;
  /** Whether a query can set `searchFields`. Typesense keys fix the fields keywords are matched against. */
  readonly canRestrictSearchFields: boolean;
  /** Runs the queries in one request; the results are in the same order. */
  multiSearch(queries: SearchQuery[]): Promise<SearchResult[]>;
  search(query: SearchQuery): Promise<SearchResult>;
  searchFacetValues(query: FacetValuesQuery): Promise<FacetValue[]>;
}

/** Returns the client for the credential's engine. */
export const createSearchClient = ({ engine, url, apiKey }: SearchCredential): SearchClient => {
  switch (engine) {
    case 'meilisearch':
      return new MeilisearchClient(url, apiKey);
    case 'typesense':
      return new TypesenseClient(url, apiKey);
  }
};
