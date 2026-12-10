import {
  MeiliSearch,
  type MultiSearchQuery,
  type SearchParams,
  type SearchResponse,
} from 'meilisearch';

import type { SearchSort } from '../core/sort';
import { HIGHLIGHT_POST_TAG, HIGHLIGHT_PRE_TAG } from '../core/highlight';
import { toMeiliFilter } from './meiliFilter';
import type {
  FacetValue,
  FacetValuesQuery,
  SearchClient,
  SearchQuery,
  SearchResult,
} from './searchClient';

const toMeiliSort = (sort?: SearchSort) => sort?.map(({ field, direction }) => `${field}:${direction}`);

const toSearchParams = (query: SearchQuery): SearchParams => ({
  filter: toMeiliFilter(query.filter),
  facets: query.facets,
  sort: toMeiliSort(query.sort),
  offset: query.offset,
  limit: query.limit,
  ...(query.highlightFields && {
    attributesToHighlight: query.highlightFields,
    highlightPreTag: HIGHLIGHT_PRE_TAG,
    highlightPostTag: HIGHLIGHT_POST_TAG,
  }),
  attributesToCrop: query.cropFields,
  attributesToSearchOn: query.searchFields,
  attributesToRetrieve: query.retrieveFields,
});

const toSearchResult = (response: SearchResponse<Record<string, any>>): SearchResult => {
  const hits = response.hits ?? [];
  return {
    hits,
    totalHits: response.totalHits ?? response.estimatedTotalHits ?? hits.length,
    facetCounts: response.facetDistribution ?? {},
  };
};

/** A `SearchClient` for Meilisearch, using the official `meilisearch` client. */
export class MeilisearchClient implements SearchClient {
  readonly canRestrictSearchFields = true;

  private readonly client: MeiliSearch;

  constructor(readonly host: string, readonly apiKey: string) {
    this.client = new MeiliSearch({ host, apiKey });
  }

  async multiSearch(queries: SearchQuery[]): Promise<SearchResult[]> {
    const { results } = await this.client.multiSearch({
      queries: queries.map((query): MultiSearchQuery => ({
        indexUid: query.indexName,
        q: query.q,
        ...toSearchParams(query),
      })),
    });
    return results.map(toSearchResult);
  }

  async search(query: SearchQuery): Promise<SearchResult> {
    const response = await this.client.index(query.indexName).search(query.q ?? '', toSearchParams(query));
    return toSearchResult(response);
  }

  async searchFacetValues(query: FacetValuesQuery): Promise<FacetValue[]> {
    const { facetHits } = await this.client.index(query.indexName).searchForFacetValues({
      facetName: query.facetName,
      facetQuery: query.facetQuery,
      q: query.q,
      filter: toMeiliFilter(query.filter),
    });
    return facetHits;
  }
}
