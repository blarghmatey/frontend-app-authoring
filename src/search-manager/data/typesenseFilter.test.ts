import { searchFilter } from '../core/filters';
import { digest, toTypesenseFilter } from './typesenseFilter';

// Computed by the openedx-search Typesense adapter (`openedx_search.typesense._digest`).
const ADAPTER_DIGESTS = {
  'lib:Org1:alpha': '7c12210e93890f15dd9893b927ff7be4f0102f8eb391e9f3233639f99e5a9aa9',
  'a-b': 'd44362d67d921091c7b9674d752e9e23c1f9ec8a4f0b82741bf01364eb97c830',
  a_b: '648fa9b31bc7ff7eb914e7a7180f07e0df0f8467839b1af8902da1d0bead03a2',
  AB: '38164fbd17603d73f696b8b4d72664d735bb6a7c88577687fd2ae33fd6964153',
  'Subject > Math': '30dc2a4c13f5deaa7172ffa42ee13416a6130c3414963fd4d16c0f0d669495d3',
  'Café ✓': '23b1714f6a37ca9ec893ef12230d8cb8ea449b095989508571c928f92de0e7da',
  '-leading': '58a376dfeff7878a34f3d0f71f9fd232ca12e25326a6b524dbf9206ce42be921',
  '': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  'back\\slash': '1498e0b566ad7dd265d5f2deebc80abb7b9446c3e943decbb8637b433fe65f6a',
};

const d = (value: keyof typeof ADAPTER_DIGESTS) => ADAPTER_DIGESTS[value];

describe('digest', () => {
  it.each(Object.entries(ADAPTER_DIGESTS))('hashes %j like the adapter', async (value, expected) => {
    expect(await digest(value)).toEqual(expected);
  });

  it('fails when Web Crypto is unavailable', async () => {
    const { subtle } = globalThis.crypto;
    Object.defineProperty(globalThis.crypto, 'subtle', { value: undefined, configurable: true });
    try {
      await expect(digest('x')).rejects.toThrow('need Web Crypto');
    } finally {
      Object.defineProperty(globalThis.crypto, 'subtle', { value: subtle, configurable: true });
    }
  });
});

describe('toTypesenseFilter', () => {
  it('renders an empty filter as an empty string', async () => {
    expect(await toTypesenseFilter()).toEqual('');
    expect(await toTypesenseFilter([])).toEqual('');
  });

  it('filters string fields on their digest companions and ANDs the conditions', async () => {
    const filter = searchFilter().eq('context_key', 'lib:Org1:alpha').eq('tags.level0', 'Subject > Math').build();
    expect(await toTypesenseFilter(filter)).toEqual(
      `context_key__exact:=\`${d('lib:Org1:alpha')}\` && tags.level0__exact:=\`${d('Subject > Math')}\``,
    );
  });

  it('keeps values that Typesense would tokenize alike apart', async () => {
    const filter = searchFilter().anyOf('block_type', ['a-b', 'a_b', 'AB']).build();
    expect(await toTypesenseFilter(filter)).toEqual(
      `(block_type__exact:=\`${d('a-b')}\` || block_type__exact:=\`${d('a_b')}\` || block_type__exact:=\`${d('AB')}\`)`,
    );
  });

  it('renders negations', async () => {
    const filter = searchFilter().noneOf('block_type', ['a-b', 'AB']).build();
    expect(await toTypesenseFilter(filter)).toEqual(
      `block_type__exact:!=\`${d('a-b')}\` && block_type__exact:!=\`${d('AB')}\``,
    );
  });

  it('hashes a value with an escaped leading - as the value', async () => {
    const filter = searchFilter().eq('block_type', '-leading').build();
    expect(await toTypesenseFilter(filter)).toEqual(`block_type__exact:=\`${d('-leading')}\``);
  });

  it('renders OR groups across fields', async () => {
    const filter = searchFilter()
      .or((any) => any.anyOf('block_type', ['a-b']).not('content.problem_types', 'AB'))
      .eq('context_key', 'lib:Org1:alpha')
      .build();
    expect(await toTypesenseFilter(filter)).toEqual(
      `(block_type__exact:=\`${d('a-b')}\` || content.problem_types__exact:!=\`${d('AB')}\`)`
        + ` && context_key__exact:=\`${d('lib:Org1:alpha')}\``,
    );
  });

  it('filters id directly, since Typesense compares it exactly', async () => {
    const filter = searchFilter().anyOf('id', ['a-b', 'AB']).not('id', 'x,y').build();
    expect(await toTypesenseFilter(filter)).toEqual('(id:=`a-b` || id:=`AB`) && id:!=`x,y`');
  });

  it('refuses an id containing a backtick', async () => {
    await expect(toTypesenseFilter(searchFilter().eq('id', 'a`b').build())).rejects.toThrow('backtick');
  });

  it('hashes a value containing a backtick, which then needs no quoting', async () => {
    const filter = searchFilter().eq('display_name', 'a`b').build();
    expect(await toTypesenseFilter(filter)).toEqual(`display_name__exact:=\`${await digest('a`b')}\``);
  });

  it('renders a filter that matches nothing', async () => {
    const filter = searchFilter().eq('type', 'library_block').anyOf('usage_key', []).anyOf('id', []).build();
    expect(await toTypesenseFilter(filter)).toEqual(
      `type__exact:=\`${await digest('library_block')}\` && usage_key__exact:=[] && id:=[]`,
    );
  });
});
