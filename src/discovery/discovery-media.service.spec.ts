import { DiscoveryMediaService } from './discovery-media.service';

const ID = '11111111-1111-4111-8111-111111111111';

function svc(rows: Record<string, any[]>, file: Blob | null = new Blob(['img'], { type: 'image/jpeg' })) {
  const ds: any = { query: jest.fn(async (sql: string) => (/discovery_review/.test(sql) ? rows.review : rows.photos) ?? []) };
  const getObject = jest.fn(async () => file ? {
    ContentType: file.type,
    Body: { transformToByteArray: async () => new Uint8Array(await file.arrayBuffer()) },
  } : null);
  return { s: new DiscoveryMediaService(ds, { getObject } as any), getObject };
}

describe('DiscoveryMediaService', () => {
  it('maps stored reviews to the live shape with our own avatar url', async () => {
    const { s } = svc({ review: [
      { position: 0, author_name: 'A', author_uri: 'u', author_avatar_path: `${ID}/avatars/0.jpg`, rating: 5, body: 'great', relative_time: 'a week ago', review_uri: 'r' },
      { position: 1, author_name: 'B', author_uri: null, author_avatar_path: null, rating: null, body: '', relative_time: null, review_uri: null },
    ] });
    const r = await s.reviews(ID);
    expect(r[0]).toEqual({ author: 'A', authorUri: 'u', photoUri: `/api/discovered/${ID}/review-avatar?i=0`, reviewUri: 'r', rating: 5, text: 'great', when: 'a week ago' });
    expect(r[1].photoUri).toBeNull();
  });

  it('reads photo bytes from R2 using the imported key', async () => {
    const a = svc({ photos: [{ storage_path: `${ID}/photos/0.jpg`, content_type: 'image/jpeg' }] });
    expect((await a.s.photo(ID, 0))?.body.toString()).toBe('img');
    expect(a.getObject).toHaveBeenCalledWith(`${ID}/photos/0.jpg`);
    expect(await svc({ photos: [] }).s.photo(ID, 0)).toBeNull();
    expect(await svc({ photos: [{ storage_path: 'x', content_type: null }] }, null).s.photo(ID, 0)).toBeNull();
  });

  it('never throws when the database is down', async () => {
    const s = new DiscoveryMediaService({ query: jest.fn(async () => { throw new Error('db down'); }) } as any, {} as any);
    expect(await s.photoCount(ID)).toBe(0);
    expect(await s.reviews(ID)).toEqual([]);
    expect(await s.photo(ID, 0)).toBeNull();
  });
});
