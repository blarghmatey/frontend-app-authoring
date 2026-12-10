import { MeilisearchClient } from './meilisearchClient';
import { createSearchClient } from './searchClient';
import { TypesenseClient } from './typesenseClient';

describe('createSearchClient', () => {
  it.each(
    [
      ['meilisearch', MeilisearchClient, true],
      ['typesense', TypesenseClient, false],
    ] as const,
  )('returns the %s client', (engine, expectedClass, canRestrictSearchFields) => {
    const client = createSearchClient({ engine, url: 'http://search.local', indexName: 'studio', apiKey: 'key' });

    expect(client).toBeInstanceOf(expectedClass);
    expect(client).toMatchObject({ host: 'http://search.local', apiKey: 'key', canRestrictSearchFields });
  });
});
