import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';

import { searchFilter } from '../core/filters';
import { HIGHLIGHT_POST_TAG as POST, HIGHLIGHT_PRE_TAG as PRE } from '../core/highlight';
import { fetchAvailableTagOptions, fetchTagsThatMatchKeyword } from './api';
import { TypesenseClient, toTypesenseSearch } from './typesenseClient';
import { digest } from './typesenseFilter';

const HOST = 'http://typesense.local:8108';
const ENDPOINT = `${HOST}/multi_search`;

let axiosMock: MockAdapter;
const client = new TypesenseClient(HOST, 'scoped-key');

/** The searches sent in each `/multi_search` request so far. */
const sentSearches = () => axiosMock.history.post.map((request) => JSON.parse(request.data).searches);

beforeEach(() => {
  axiosMock = new MockAdapter(axios);
});

afterEach(() => {
  axiosMock.restore();
});

describe('toTypesenseSearch', () => {
  it('defaults to a match-all query and Meilisearch\'s page size', async () => {
    expect(await toTypesenseSearch({ indexName: 'studio' })).toEqual({
      collection: 'studio',
      q: '*',
      offset: 0,
      limit: 20,
    });
  });

  it('builds the search parameters', async () => {
    const params = await toTypesenseSearch({
      indexName: 'studio',
      q: 'circuits',
      filter: searchFilter().eq('block_type', 'html').build(),
      facets: ['block_type', 'content.problem_types'],
      sort: [{ field: 'display_name', direction: 'asc' }, { field: 'modified', direction: 'desc' }],
      offset: 40,
      limit: 0,
      highlightFields: ['display_name', 'description', 'published'],
      cropFields: ['description', 'published'],
      retrieveFields: ['usage_key', 'tags'],
    });
    expect(params).toEqual({
      collection: 'studio',
      q: 'circuits',
      offset: 40,
      limit: 0,
      filter_by: `block_type__exact:=\`${await digest('html')}\``,
      facet_by: 'block_type,content.problem_types',
      max_facet_values: 100,
      sort_by: 'display_name:asc,modified:desc',
      highlight_full_fields: 'display_name',
      highlight_start_tag: PRE,
      highlight_end_tag: POST,
      snippet_threshold: 10,
      highlight_affix_num_tokens: 5,
      include_fields: 'usage_key,tags',
    });
    expect(params).not.toHaveProperty('query_by');
    expect(params).not.toHaveProperty('highlight_fields');
  });

  it('refuses searchFields, which the key fixes', async () => {
    await expect(toTypesenseSearch({ indexName: 'studio', searchFields: ['tags.taxonomy'] }))
      .rejects.toThrow('searchFields is not supported');
  });
});

describe('TypesenseClient', () => {
  it('sends the key in a header, not in the URL', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, { results: [{ found: 0, hits: [] }] });
    await client.search({ indexName: 'studio' });
    const [request] = axiosMock.history.post;
    expect(request.headers!['X-TYPESENSE-API-KEY']).toEqual('scoped-key');
    expect(request.url).not.toContain('scoped-key');
    expect(JSON.stringify(request.params ?? {})).not.toContain('scoped-key');
  });

  it('runs a multi-search and maps hits, totals, highlights and facet counts', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, {
      results: [
        {
          found: 42,
          hits: [{
            document: {
              id: 'a1',
              display_name: 'Intro to Circuits',
              description: 'This is a long text about circuits and more words than it keeps when cropped',
              published: { display_name: 'Intro to Circuits', description: 'Old circuits text' },
              content: { html_content: 'circuits' },
            },
            highlight: {
              display_name: {
                matched_tokens: ['Circuits'],
                snippet: `Intro to ${PRE}Circuits${POST}`,
                value: `Intro to ${PRE}Circuits${POST}`,
              },
              description: { matched_tokens: ['circuits'], snippet: `text about ${PRE}circuits${POST} and` },
              published: { description: { matched_tokens: ['circuits'], snippet: `Old ${PRE}circuits${POST} text` } },
              // Not a requested highlight field: left as indexed, as Meilisearch does.
              content: { html_content: { matched_tokens: ['circuits'], snippet: `${PRE}circuits${POST}` } },
            },
          }],
        },
        {
          found: 42,
          hits: [],
          facet_counts: [
            { field_name: 'block_type', counts: [{ value: 'html', count: 30, highlighted: 'html' }] },
            { field_name: 'content.problem_types', counts: [] },
          ],
        },
      ],
    });

    const results = await client.multiSearch([
      {
        indexName: 'studio',
        q: 'circuits',
        highlightFields: ['display_name', 'description', 'published'],
        cropFields: ['description', 'published'],
      },
      { indexName: 'studio', facets: ['block_type', 'content.problem_types'], limit: 0 },
    ]);

    expect(results).toEqual([
      {
        hits: [{
          id: 'a1',
          display_name: 'Intro to Circuits',
          description: 'This is a long text about circuits and more words than it keeps when cropped',
          published: { display_name: 'Intro to Circuits', description: 'Old circuits text' },
          content: { html_content: 'circuits' },
          _formatted: {
            id: 'a1',
            display_name: `Intro to ${PRE}Circuits${POST}`,
            description: `…text about ${PRE}circuits${POST} and…`,
            published: { display_name: 'Intro to Circuits', description: `Old ${PRE}circuits${POST} text` },
            content: { html_content: 'circuits' },
          },
        }],
        totalHits: 42,
        facetCounts: {},
      },
      {
        hits: [],
        totalHits: 42,
        facetCounts: { block_type: { html: 30 }, 'content.problem_types': {} },
      },
    ]);
    expect(sentSearches()[0].map((search) => search.collection)).toEqual(['studio', 'studio']);
  });

  it('crops a field that matched nothing to its first words, and keeps a snippet that was not cut', async () => {
    const long = 'one two three four five six seven eight nine ten eleven twelve';
    axiosMock.onPost(ENDPOINT).reply(200, {
      results: [{
        found: 1,
        hits: [{
          document: { display_name: 'Short', description: long, published: { description: 'circuits text' } },
          highlight: {
            published: { description: { matched_tokens: ['circuits'], snippet: `${PRE}circuits${POST} text` } },
          },
        }],
      }],
    });
    const { hits } = await client.search({
      indexName: 'studio',
      q: 'circuits',
      highlightFields: ['display_name', 'description', 'published'],
      cropFields: ['description', 'published'],
    });
    expect(hits[0]._formatted).toEqual({
      display_name: 'Short',
      description: 'one two three four five six seven eight nine ten…',
      published: { description: `${PRE}circuits${POST} text` },
    });
  });

  it('highlights the matching items of a list field', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, {
      results: [{
        found: 1,
        hits: [{
          document: { tags: { level0: ['A > B', 'A > C'] } },
          highlight: {
            tags: {
              level0: [
                { matched_tokens: [], snippet: 'A > B' },
                { matched_tokens: ['C'], snippet: `A > ${PRE}C${POST}` },
              ],
            },
          },
        }],
      }],
    });
    const { hits } = await client.search({ indexName: 'studio', q: 'c', highlightFields: ['tags'] });
    expect(hits[0]._formatted).toEqual({ tags: { level0: ['A > B', `A > ${PRE}C${POST}`] } });
  });

  it('fails when one of the searches fails', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, {
      results: [{ found: 0, hits: [] }, { code: 400, error: 'Could not find a field named `nope` in the schema.' }],
    });
    await expect(client.multiSearch([{ indexName: 'studio' }, { indexName: 'studio' }]))
      .rejects.toThrow('Typesense search failed (HTTP 400): Could not find a field named `nope` in the schema.');
  });

  it('searches facet values with facet_query and no typos', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, {
      results: [{
        found: 3,
        hits: [],
        facet_counts: [{
          field_name: 'tags.level0',
          counts: [{ value: 'Places > North America', count: 2, highlighted: '<mark>Places</mark> > North America' }],
        }],
      }],
    });
    const filter = searchFilter().eq('block_type', 'html').build();

    const values = await client.searchFacetValues({
      indexName: 'studio',
      facetName: 'tags.level0',
      facetQuery: 'Places',
      q: 'circuits',
      filter,
    });

    expect(values).toEqual([{ value: 'Places > North America', count: 2 }]);
    expect(sentSearches()).toEqual([[{
      collection: 'studio',
      q: 'circuits',
      limit: 0,
      facet_by: 'tags.level0',
      max_facet_values: 100,
      facet_query_num_typos: 0,
      facet_query: 'tags.level0:Places',
      filter_by: `block_type__exact:=\`${await digest('html')}\``,
    }]]);
  });

  it('returns every facet value when there is no facet query', async () => {
    axiosMock.onPost(ENDPOINT).reply(200, { results: [{ found: 0, hits: [], facet_counts: [] }] });
    expect(await client.searchFacetValues({ indexName: 'studio', facetName: 'tags.taxonomy' })).toEqual([]);
    expect(sentSearches()[0][0]).not.toHaveProperty('facet_query');
    expect(sentSearches()[0][0]).not.toHaveProperty('filter_by');
  });
});

describe('tag searches on Typesense', () => {
  const facetHits = (field: string, values: string[]) => ({
    found: values.length,
    hits: [],
    facet_counts: [{ field_name: field, counts: values.map((value) => ({ value, count: 1 })) }],
  });

  it('finds tags by keyword with a facet value search on each tag level', async () => {
    const values = {
      'tags.taxonomy': ['Mathematics'],
      'tags.level0': ['Subject > Math', 'Subject > Mathematical'],
      // A word-prefix match that doesn't contain the keywords is dropped.
      'tags.level1': ['Subject > Ma th'],
      'tags.level2': [],
      'tags.level3': [],
    };
    axiosMock.onPost(ENDPOINT).reply((config) => {
      const [{ facet_by: field }] = JSON.parse(config.data).searches;
      return [200, { results: [facetHits(field, values[field])] }];
    });

    const result = await fetchTagsThatMatchKeyword({
      client,
      indexName: 'studio',
      tagSearchKeywords: 'Math',
      blockTypesFilter: ['html'],
    });

    expect(result).toEqual({
      matches: [
        { tagPath: 'Mathematics' },
        { tagPath: 'Subject > Math' },
        { tagPath: 'Subject > Mathematical' },
      ],
      mayBeMissingResults: false,
    });
    const searches = sentSearches().map(([search]) => search);
    expect(new Set(searches.map((search) => search.facet_query))).toEqual(
      new Set(Object.keys(values).map((field) => `${field}:Math`)),
    );
    const htmlFilter = `(block_type__exact:=\`${await digest('html')}\`)`;
    expect(searches.every((search) => search.filter_by === htmlFilter)).toBe(true);
  });

  it('reports that tags may be missing when a level returns the most values', async () => {
    const many = Array.from({ length: 100 }, (_, index) => `Tag ${index}`);
    axiosMock.onPost(ENDPOINT).reply((config) => {
      const [{ facet_by: field }] = JSON.parse(config.data).searches;
      return [200, { results: [facetHits(field, field === 'tags.taxonomy' ? many : [])] }];
    });

    const result = await fetchTagsThatMatchKeyword({ client, indexName: 'studio', tagSearchKeywords: 'tag' });

    expect(result.matches).toHaveLength(100);
    expect(result.mayBeMissingResults).toBe(true);
  });

  it('loads child tags with an exact-path facet query', async () => {
    axiosMock.onPost(ENDPOINT).reply((config) => {
      const [{ facet_by: field }] = JSON.parse(config.data).searches;
      const values = field === 'tags.level0' ?
        ['Places > North America', 'Places > North Korea'] :
        ['Places > North America > New York'];
      return [200, { results: [facetHits(field, values)] }];
    });

    const { tags } = await fetchAvailableTagOptions({
      client,
      indexName: 'studio',
      searchKeywords: '',
      parentTagPath: 'Places',
    });

    expect(tags.map(({ tagPath, hasChildren }) => [tagPath, hasChildren])).toEqual([
      ['Places > North America', true],
      ['Places > North Korea', false],
    ]);
    expect(new Set(sentSearches().map(([search]) => search.facet_query))).toEqual(
      new Set(['tags.level0:Places', 'tags.level1:Places']),
    );
  });
});
