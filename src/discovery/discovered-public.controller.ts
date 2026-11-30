import { Controller, Get, Optional, NotFoundException, Param, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { DataSource } from 'typeorm';
import { GooglePlacesClient } from './google-places.client';
import { DiscoveredDetailsService } from './discovered-details.service';
import { DiscoveryMediaService } from './discovery-media.service';
import { discoveredOpenSql } from './discovered-predicate';

const ATTRIBUTION = 'Place data, photos and reviews from Google Maps.';
const PHOTO_BUDGET = Number(process.env.DISCOVERED_PHOTOS_DAILY_BUDGET ?? 2000);

/**
 * Public, unauthenticated, read-only. Shows properties found on Google that no host has claimed yet, clearly as
 * "not yet verified". Name/address/rating/photo are fetched LIVE from Google and held in memory for 30 minutes at most
 * (never written to our database); photos and reviews are served from our permanent copy (DiscoveryMediaService) when stored. Nothing here can book, message or reveal a phone number; a guest can only send a
 * request (POST /api/inquiries with candidateRef).
 */
@Controller('api/discovered')
export class DiscoveredPublicController {
  /** listing id -> Google place id (our own data). Saves a DB round trip per photo when a page loads 10 at once. */
  private placeIds = new Map<string, string>();

  constructor(
    private readonly ds: DataSource,
    private readonly places: GooglePlacesClient,
    private readonly details: DiscoveredDetailsService,
    @Optional() private readonly media?: DiscoveryMediaService,
  ) {}

  private districtCache: { at: number; map: Map<string, string> } | null = null;

  /** lower(place name) -> district, from the discovery_places table (the single list of places). Cached 60 s. */
  private async districtMap(): Promise<Map<string, string>> {
    if (this.districtCache && Date.now() - this.districtCache.at < 60_000) return this.districtCache.map;
    const rows: { name: string; district: string }[] = await this.ds.query(
      `SELECT name, district FROM discovery_places WHERE district IS NOT NULL`);
    const map = new Map(rows.map((r) => [r.name.toLowerCase(), r.district]));
    this.districtCache = { at: Date.now(), map };
    return map;
  }

  private async towns(destination?: string, q?: string, district?: string): Promise<string[] | null> {
    const dest = (destination ?? '').trim().toLowerCase();
    const query = (q ?? '').trim().toLowerCase();
    const dist = (district ?? '').trim().toLowerCase();
    if (!dest && !query && !dist) return null; // no filter: everything
    const towns = await this.districtMap();
    return [...towns.keys()].filter((t) => {
      const d = (towns.get(t) ?? '').toLowerCase();
      return (!dest || t === dest) && (!dist || d === dist) && (!query || t.includes(query) || query.includes(t) || d === query);
    });
  }

  private async toItem(full: boolean, districts: Map<string, string>, r: { id: string; external_place_id: string; discovery_destination: string | null; lat: number | null; lng: number | null; pd?: any }) {
    const d = await this.details.get(r.external_place_id);
    if (!d?.name) return null; // Google unavailable/closed: show nothing rather than a blank card
    const town = (r.discovery_destination ?? '').toLowerCase();
    return {
      id: r.id,
      destination: r.discovery_destination,
      district: districts.get(town) ?? null,
      lat: r.lat,
      lng: r.lng,
      name: d.name,
      address: d.address,
      rating: d.rating,
      ratingCount: d.ratingCount,
      mapsUrl: d.mapsUrl,
      photoUrl: d.photoName ? `/api/discovered/${r.id}/photo` : null,
      photoCount: d.photoNames.length,
      verified: false,
      ...(full ? { summary: d.summary, amenities: d.amenities, reviews: d.reviews, owner: DiscoveredPublicController.ownerFields(r.pd) } : {}),
    };
  }

  /** Our own research data (draft_data.property_details), whitelisted. Same fields an owner listing shows. */
  private static ownerFields(pd: any) {
    if (!pd || typeof pd !== 'object') return null;
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
    const t = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);
    const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
    const flag = (v: unknown) => (typeof v === 'boolean' ? v : null);
    return {
      description: text(pd.description, 2000), theSpace: text(pd.theSpace, 1000), guestAccess: text(pd.guestAccess, 1000),
      checkIn: text(pd.checkIn, 40), checkOut: text(pd.checkOut, 40), smoking: flag(pd.smoking), pets: flag(pd.pets),
      houseRulesNote: text(pd.houseRulesNote, 500),
      rooms: Array.isArray(pd.rooms)
        ? pd.rooms.slice(0, 20).map((r: any) => ({
            name: text(r?.name, 80), bedType: text(r?.bedType, 60),
            beds: typeof r?.beds === 'number' && r.beds > 0 ? r.beds : null,
            bathroomAttached: flag(r?.bathroomAttached), notes: text(r?.notes, 200),
          })).filter((r: { name: string | null }) => r.name)
        : [],
      languages: Array.isArray(pd.languages) ? pd.languages.filter((l: unknown) => typeof l === 'string').slice(0, 6) : [],
      propertyType: t(pd.propertyType), placeType: t(pd.placeType), beds: t(pd.beds),
      bedrooms: typeof pd.bedrooms === 'number' ? pd.bedrooms : null,
      bathrooms: n(pd.bathrooms), maxGuests: n(pd.maxGuests), dailyBaseRate: n(pd.dailyBaseRate),
      amenities: Array.isArray(pd.amenities) ? pd.amenities.filter((a: unknown) => typeof a === 'string').slice(0, 40) : [],
    };
  }

  private static readonly COLS = `id, external_place_id, discovery_destination,
    NULLIF(draft_data#>>'{discovery,lat}','')::float8 AS lat, NULLIF(draft_data#>>'{discovery,lng}','')::float8 AS lng,
    draft_data->'property_details' AS pd`;
  private static readonly OPEN = discoveredOpenSql('');

  @Get()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  async list(
    @Query('destination') destination?: string,
    @Query('q') q?: string,
    @Query('district') district?: string,
    @Query('limit') limit?: string,
  ) {
    const n = Math.min(Math.max(parseInt(limit ?? '12', 10) || 12, 1), 24);
    const towns = await this.towns(destination, q, district);
    if (towns && towns.length === 0) return { success: true, items: [], attribution: ATTRIBUTION };
    const rows = await this.ds.query(
      `SELECT ${DiscoveredPublicController.COLS} FROM listings
        WHERE ${DiscoveredPublicController.OPEN}
          AND ($1::text[] IS NULL OR lower(discovery_destination) = ANY($1::text[]))
        ORDER BY discovered_at DESC LIMIT $2`,
      [towns, n],
    );
    const districts = await this.districtMap();
    const items = (await Promise.all(rows.map((r: any) => this.toItem(false, districts, r)))).filter(Boolean);
    return { success: true, items, attribution: ATTRIBUTION };
  }

  @Get(':id')
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  async one(@Param('id', ParseUUIDPipe) id: string) {
    const rows = await this.ds.query(
      `SELECT ${DiscoveredPublicController.COLS} FROM listings WHERE id = $1 AND ${DiscoveredPublicController.OPEN}`,
      [id],
    );
    const item: any = rows[0] ? await this.toItem(true, await this.districtMap(), rows[0]) : null;
    if (!item) throw new NotFoundException();
    // Our permanent copy wins over the live Google payload; absent rows keep the live values.
    if (this.media) {
      const [stored, reviews] = await Promise.all([this.media.photoCount(id), this.media.reviews(id)]);
      if (stored > 0) { item.photoCount = stored; item.photoUrl = `/api/discovered/${id}/photo`; }
      if (reviews.length > 0) item.reviews = reviews;
    }
    return { success: true, item, attribution: ATTRIBUTION };
  }

  @Get(':id/photo')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async photo(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response, @Query('i') i?: string) {
    const idx = Math.min(Math.max(parseInt(i ?? '0', 10) || 0, 0), 9);
    let placeId = this.placeIds.get(id);
    if (!placeId) {
      const rows = await this.ds.query(
        `SELECT external_place_id FROM listings WHERE id = $1 AND ${DiscoveredPublicController.OPEN}`,
        [id],
      );
      if (!rows[0]) throw new NotFoundException();
      placeId = rows[0].external_place_id as string;
      if (this.placeIds.size > 2000) this.placeIds.clear();
      this.placeIds.set(id, placeId);
    }
    const stored = this.media ? await this.media.photo(id, idx) : null;
    if (stored) return this.send(res, stored, 86_400);
    const d = await this.details.get(placeId);
    const name = d?.photoNames[idx] ?? null;
    const img = name ? await this.places.getPhoto(name, PHOTO_BUDGET) : null;
    if (!img) throw new NotFoundException();
    this.send(res, img, 3600);
  }

  @Get(':id/review-avatar')
  @Throttle({ default: { ttl: 60_000, limit: 120 } })
  async reviewAvatar(@Param('id', ParseUUIDPipe) id: string, @Res() res: Response, @Query('i') i?: string) {
    const idx = Math.min(Math.max(parseInt(i ?? '0', 10) || 0, 0), 9);
    const open = await this.ds.query(`SELECT 1 FROM listings WHERE id = $1 AND ${DiscoveredPublicController.OPEN}`, [id]);
    if (!open[0]) throw new NotFoundException();
    const img = this.media ? await this.media.reviewAvatar(id, idx) : null;
    if (!img) throw new NotFoundException();
    this.send(res, img, 86_400);
  }

  private send(res: Response, img: { contentType: string; body: Buffer }, maxAge: number) {
    res.setHeader('Content-Type', img.contentType);
    res.setHeader('Cache-Control', `public, max-age=${maxAge}, stale-while-revalidate=86400`);
    res.send(img.body);
  }
}
