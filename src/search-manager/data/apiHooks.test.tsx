import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import axios from 'axios';
import MockAdapter from 'axios-mock-adapter';
import fetchMock from 'fetch-mock-jest';

import mockResult from './__mocks__/block-types.json';
import { mockContentSearchConfig, mockGetContentHits } from './api.mock';
import * as api from './api';
import {
  useGetBlockTypes,
  useGetContentHits,
} from './apiHooks';
import { searchFilter } from '../core/filters';

mockContentSearchConfig.applyMock();

let queryClient: QueryClient;

const wrapper = ({ children }) => (
  <QueryClientProvider client={queryClient}>
    {children}
  </QueryClientProvider>
);

const fetchMockResponse = () => {
  fetchMock.post(
    mockContentSearchConfig.multisearchEndpointUrl,
    () => mockResult,
    { overwriteRoutes: true },
  );
};

const mockSplitIndexes = () => {
  const credential = { engine: 'meilisearch', url: 'http://mock.meilisearch.local', apiKey: 'test-key' } as const;
  jest.spyOn(api, 'getContentSearchConfig').mockResolvedValue({
    course: { ...credential, indexName: 'studio_course' },
    library: { ...credential, indexName: 'studio_library' },
  });
};

const testFilter = searchFilter().eq('type', 'course_block').build();

describe('search manager api hooks', () => {
  beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    fetchMock.reset();
    mockContentSearchConfig.applyMock();
  });

  it('should return block types facet', async () => {
    fetchMockResponse();
    const { result } = renderHook(() => useGetBlockTypes(testFilter, 'course'), { wrapper });
    await waitFor(() => {
      expect(result.current.isPending).toBeFalsy();
    });
    const expectedData = {
      chapter: 1,
      html: 2,
      problem: 16,
      vertical: 2,
      video: 1,
    };
    expect(result.current.data).toEqual(expectedData);
    expect(fetchMock.calls().length).toEqual(1);
  });

  it('useGetContentHits should return hits', async () => {
    mockGetContentHits('someHits');
    const { result } = renderHook(() => useGetContentHits(testFilter, 'course'), { wrapper });
    await waitFor(() => {
      expect(result.current.isPending).toBeFalsy();
    });
    const expectedData = {
      hits: [{ usage_key: 'some-key' }, { usage_key: 'other-key' }],
      estimatedTotalHits: 2,
    };
    expect(result.current.data).toEqual(expectedData);
  });

  it.each(
    [
      ['course', 'studio_course'],
      ['library', 'studio_library'],
    ] as const,
  )('useGetBlockTypes searches the %s index', async (indexType, expectedIndex) => {
    mockSplitIndexes();
    fetchMockResponse();
    const { result } = renderHook(() => useGetBlockTypes(testFilter, indexType), { wrapper });
    await waitFor(() => {
      expect(result.current.isPending).toBeFalsy();
    });
    const body = JSON.parse(fetchMock.lastCall()![1]!.body as string);
    expect(body.queries.map((q) => q.indexUid)).toEqual([expectedIndex]);
  });

  it.each(['course', 'library'] as const)('searches the %s index with its own key', async (indexType) => {
    const credential = { engine: 'meilisearch', url: 'http://mock.meilisearch.local', indexName: 'studio' } as const;
    jest.spyOn(api, 'getContentSearchConfig').mockResolvedValue({
      course: { ...credential, apiKey: 'course-key' },
      library: { ...credential, apiKey: 'library-key' },
    });
    fetchMockResponse();
    const { result } = renderHook(() => useGetBlockTypes(testFilter, indexType), { wrapper });
    await waitFor(() => {
      expect(result.current.isPending).toBeFalsy();
    });
    const headers = new Headers(fetchMock.lastCall()![1]!.headers);
    expect(headers.get('Authorization')).toEqual(`Bearer ${indexType}-key`);
  });

  it('searches an index on the engine its credential names', async () => {
    jest.spyOn(api, 'getContentSearchConfig').mockResolvedValue({
      course: { engine: 'meilisearch', url: 'http://mock.meilisearch.local', indexName: 'studio', apiKey: 'test-key' },
      library: {
        engine: 'typesense',
        url: 'http://typesense.local:8108',
        indexName: 'studio_library',
        apiKey: 'scoped-key',
      },
    });
    const typesenseMock = new MockAdapter(axios);
    typesenseMock.onPost('http://typesense.local:8108/multi_search').reply(200, {
      results: [{
        found: 3,
        hits: [],
        facet_counts: [{ field_name: 'block_type', counts: [{ value: 'html', count: 3 }] }],
      }],
    });
    try {
      const { result } = renderHook(() => useGetBlockTypes(testFilter, 'library'), { wrapper });
      await waitFor(() => {
        expect(result.current.isSuccess).toBeTruthy();
      });
      expect(result.current.data).toEqual({ html: 3 });
      expect(JSON.parse(typesenseMock.history.post[0].data).searches[0].collection).toEqual('studio_library');
      expect(fetchMock.calls()).toHaveLength(0);
    } finally {
      typesenseMock.restore();
    }
  });

  it.each(
    [
      ['course', 'studio_course'],
      ['library', 'studio_library'],
    ] as const,
  )('useGetContentHits searches the %s index', async (indexType, expectedIndex) => {
    mockSplitIndexes();
    fetchMock.post(`http://mock.meilisearch.local/indexes/${expectedIndex}/search`, {
      hits: [],
      estimatedTotalHits: 0,
    });
    const { result } = renderHook(() => useGetContentHits(testFilter, indexType), { wrapper });
    await waitFor(() => {
      expect(result.current.isSuccess).toBeTruthy();
    });
    expect(fetchMock.calls().length).toEqual(1);
  });
});
