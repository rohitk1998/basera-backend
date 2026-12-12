import { NotFoundException } from '@nestjs/common';
import { DiscoveredPublicController } from './discovered-public.controller';
import { discoveredOpenSql } from './discovered-predicate';

const ID = '11111111-1111-4111-8111-111111111111';
const OPEN = discoveredOpenSql('');
const row = { id: ID, external_place_id: 'place-aaaaaaaaaa', discovery_destination: 'Manali', lat: 32.2, lng: 77.1 };
/** What `SELECT name, district FROM discovery_places` returns: the places table is the only town->district source. */
const PLACES = [
  { name: 'Manali', district: 'Kullu' }, { name: 'Bir', district: 'Kangra' },
  { name: 'Dharamshala', district: 'Kangra' }, { name: 'Sainj Valley', district: 'Kullu' },
];
const D: any = { name: 'Pine Cottage', address: 'x', rating: 4.5, ratingCount: 3, mapsUrl: 'u', photoName: 'p/0', photoNames: ['p/0', 'p/1'], summary: 's', amenities: [], reviews: [] };

function make(rows: any[] = [row]) {
  const sqls: { sql: string; params: any[] }[] = [];
  const ds: any = { query: jest.fn(async (sql: string, params: any[] = []) => {
    if (/FROM discovery_places/.test(sql)) return PLACES;
    sqls.push({ sql: sql.replace(/\s+/g, ' '), params });
    return rows;
  }) };
  const places: any = { getPhoto: jest.fn(async () => ({ contentType: 'image/jpeg', body: Buffer.from('x') })) };
  const details: any = { get: jest.fn(async () => D) };
  const media: any = {
    photoPositions: jest.fn(async () => new Map()),
    reviews: jest.fn(async () => []),
    photo: jest.fn(async () => null),
    reviewAvatar: jest.fn(async () => null),
  };
  const ctl = new DiscoveredPublicController(ds, places, details, media);
  const res: any = { headers: {} as Record<string, string>, setHeader(k: string, v: string) { this.headers[k] = v; }, send: jest.fn() };
  return { ctl, sqls, ds, places, details, media, res };
}

describe('DiscoveredPublicController', () => {
  it('the OPEN predicate is the shared, unaliased one', () => {
    expect(OPEN).toContain('is_discovered = true');
    expect(OPEN).toContain("discovery_source = 'google_places'");
    expect(OPEN).not.toMatch(/\bl\./);
    for (const s of ['ARCHIVED', 'HOST_DECLINED', 'CONVERTED_TO_PROPERTY']) expect(OPEN).toContain(`'${s}'`);
  });

  it('list and one both run the OPEN predicate in their SQL', async () => {
    const t = make();
    await t.ctl.list();
    await t.ctl.one(ID);
    expect(t.sqls).toHaveLength(2);
    for (const q of t.sqls) expect(q.sql).toContain(OPEN.replace(/\s+/g, ' '));
  });

  it('list and one fetch live details through the shared service', async () => {
    const t = make();
    const out: any = await t.ctl.list();
    expect(t.details.get).toHaveBeenCalledWith('place-aaaaaaaaaa');
    expect(out.items[0]).toMatchObject({ id: ID, name: 'Pine Cottage', verified: false, district: 'Kullu' });
  });

  it('one() 404s when the row is not open', async () => {
    const t = make([]);
    await expect(t.ctl.one(ID)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.details.get).not.toHaveBeenCalled();
  });

  it('falls back to Google reviews when there is no stored media', async () => {
    const t = make();
    const reviews = [{ author: 'Reviewer', photoUri: 'https://lh3.googleusercontent.com/avatar' }];
    t.details.get.mockResolvedValue({ ...D, reviews });
    const result = await t.ctl.one(ID);
    expect(result.item).toMatchObject({ reviews, photoCount: 2 });
    expect(t.sqls.map(({ sql }) => sql).join(' ')).not.toMatch(/discovery_review|discovery_photos/);
  });

  it('returns stored photo positions and reviews when Google details are unavailable', async () => {
    const t = make();
    t.details.get.mockResolvedValue(null);
    t.media.photoPositions.mockResolvedValue(new Map([[ID, [0, 2]]]));
    const reviews = [{ author: 'Stored reviewer' }];
    t.media.reviews.mockResolvedValue(reviews);
    const { item } = await t.ctl.one(ID);
    expect(item).toMatchObject({
      photoCount: 2,
      photoUrls: [`/api/discovered/${ID}/photo?i=0&source=r2`, `/api/discovered/${ID}/photo?i=2&source=r2`],
      reviews,
    });
  });

  it('serves stored photos and review avatars from R2 without consulting Google', async () => {
    const t = make();
    const image = { contentType: 'image/jpeg', body: Buffer.from('stored') };
    t.media.photo.mockResolvedValue(image);
    t.media.reviewAvatar.mockResolvedValue(image);
    await t.ctl.photo(ID, t.res, '2');
    await t.ctl.reviewAvatar(ID, t.res, '1');
    expect(t.media.photo).toHaveBeenCalledWith(ID, 2);
    expect(t.media.reviewAvatar).toHaveBeenCalledWith(ID, 1);
    expect(t.res.send).toHaveBeenCalledTimes(2);
    expect(t.details.get).not.toHaveBeenCalled();
    expect(t.places.getPhoto).not.toHaveBeenCalled();
  });

  it('keeps the discovered page available without media when Google details are unavailable', async () => {
    const t = make();
    t.details.get.mockResolvedValue(null);
    const result = await t.ctl.one(ID);
    expect(result.item).toMatchObject({ name: 'Stay in Manali', photoCount: 0, reviews: [] });
  });

  it('photo route 404s a non-open id before touching Google', async () => {
    const t = make([]);
    await expect(t.ctl.photo(ID, t.res)).rejects.toBeInstanceOf(NotFoundException);
    expect(t.sqls[0].sql).toContain(OPEN.replace(/\s+/g, ' '));
    expect(t.details.get).not.toHaveBeenCalled();
    expect(t.places.getPhoto).not.toHaveBeenCalled();
  });

  it('photo route serves an open id with the CDN-friendly Cache-Control', async () => {
    const t = make();
    await t.ctl.photo(ID, t.res, '1');
    expect(t.res.headers['Cache-Control']).toBe('public, max-age=3600, stale-while-revalidate=86400');
    expect(t.places.getPhoto).toHaveBeenCalledWith('p/1', expect.any(Number));
    expect(t.res.send).toHaveBeenCalled();
  });

  it('photo route 404s when Google has no such photo', async () => {
    const t = make();
    await expect(t.ctl.photo(ID, t.res, '9')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('filters list() by district using the destinations table', async () => {
    const t = make();
    await t.ctl.list(undefined, undefined, 'Kangra');
    expect(t.sqls[0].params[0]).toEqual(expect.arrayContaining(['bir', 'dharamshala']));
    expect(t.sqls[0].params[0]).not.toContain('manali');
    // A place added later (e.g. Sainj Valley) is filterable by district with no code change.
    const kullu = make();
    await kullu.ctl.list(undefined, undefined, 'Kullu');
    expect(kullu.sqls[0].params[0]).toEqual(expect.arrayContaining(['manali', 'sainj valley']));
    const none: any = await make().ctl.list('atlantis');
    expect(none.items).toEqual([]);
  });
});
