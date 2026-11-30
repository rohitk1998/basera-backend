import { DiscoveredPublicController } from './discovered-public.controller';
import { DiscoveryMediaService } from './discovery-media.service';

const ID = '11111111-1111-4111-8111-111111111111';

function svc(rows: Record<string, any[]>, file: Blob | null = new Blob(['img'], { type: 'image/jpeg' })) {
  const ds: any = { query: jest.fn(async (sql: string) => (/discovery_review/.test(sql) ? rows.review : rows.photos) ?? []) };
  const download = jest.fn(async () => (file ? { data: file, error: null } : { data: null, error: { message: 'nope' } }));
  const supabase: any = { client: { storage: { from: jest.fn(() => ({ download })) } } };
  return { s: new DiscoveryMediaService(ds, supabase), supabase, download };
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

  it('reads photo bytes from the discovery-media bucket; null when no row or download fails', async () => {
    const a = svc({ photos: [{ storage_path: `${ID}/photos/0.jpg`, content_type: 'image/jpeg' }] });
    expect((await a.s.photo(ID, 0))?.body.toString()).toBe('img');
    expect(a.supabase.client.storage.from).toHaveBeenCalledWith('discovery-media');
    expect(await svc({ photos: [] }).s.photo(ID, 0)).toBeNull();
    expect(await svc({ photos: [{ storage_path: 'x', content_type: null }] }, null).s.photo(ID, 0)).toBeNull();
  });

  it('never throws when the database is down', async () => {
    const supabase: any = { client: {} };
    const s = new DiscoveryMediaService({ query: jest.fn(async () => { throw new Error('db down'); }) } as any, supabase);
    expect(await s.photoCount(ID)).toBe(0);
    expect(await s.reviews(ID)).toEqual([]);
    expect(await s.photo(ID, 0)).toBeNull();
  });
});

describe('DiscoveredPublicController with stored media', () => {
  const row = { id: ID, external_place_id: 'place-aaaaaaaaaa', discovery_destination: 'Manali', lat: 1, lng: 2 };
  const D: any = { name: 'Pine', address: 'x', rating: 4, ratingCount: 1, mapsUrl: 'u', photoName: 'p/0', photoNames: ['p/0'], summary: 's', amenities: [], reviews: [{ author: 'G' }] };
  const mk = (media: any) => {
    const ds: any = { query: jest.fn(async (sql: string) => (/FROM discovery_places/.test(sql) ? [] : [row])) };
    const places: any = { getPhoto: jest.fn(async () => ({ contentType: 'image/png', body: Buffer.from('g') })) };
    const details: any = { get: jest.fn(async () => D) };
    const res: any = { setHeader: jest.fn(), send: jest.fn() };
    return { ctl: new DiscoveredPublicController(ds, places, details, media), places, res };
  };

  it('prefers stored photos and does not call Google for them', async () => {
    const media: any = { photo: jest.fn(async () => ({ contentType: 'image/jpeg', body: Buffer.from('mine') })) };
    const t = mk(media);
    await t.ctl.photo(ID, t.res, '2');
    expect(media.photo).toHaveBeenCalledWith(ID, 2);
    expect(t.places.getPhoto).not.toHaveBeenCalled();
    expect(t.res.send).toHaveBeenCalledWith(Buffer.from('mine'));
  });

  it('falls back to Google when nothing is stored', async () => {
    const t = mk({ photo: jest.fn(async () => null) });
    await t.ctl.photo(ID, t.res, '0');
    expect(t.places.getPhoto).toHaveBeenCalled();
  });

  it('detail uses stored reviews and photo count over live Google', async () => {
    const t = mk({ photoCount: jest.fn(async () => 7), reviews: jest.fn(async () => [{ author: 'Mine' }]) });
    const out: any = await t.ctl.one(ID);
    expect(out.item.photoCount).toBe(7);
    expect(out.item.reviews).toEqual([{ author: 'Mine' }]);
  });

  it('detail keeps live reviews when none stored', async () => {
    const t = mk({ photoCount: jest.fn(async () => 0), reviews: jest.fn(async () => []) });
    const out: any = await t.ctl.one(ID);
    expect(out.item.reviews).toEqual([{ author: 'G' }]);
  });
});
