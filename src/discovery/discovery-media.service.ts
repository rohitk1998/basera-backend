import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SupabaseProvider } from '../auth/supabase.provider';
import type { PlaceDetails } from './google-places.client';

export const DISCOVERY_MEDIA_BUCKET = 'discovery-media';

/**
 * Our own permanent copy of photos and reviews for discovered listings: rows in `discovery_photos` /
 * `discovery_review`, bytes in the private `discovery-media` bucket (only this service reads it, with the service role).
 * Every method returns null / [] when nothing is stored, so callers fall back to the live Google path.
 */
@Injectable()
export class DiscoveryMediaService {
  private readonly logger = new Logger(DiscoveryMediaService.name);

  constructor(private readonly ds: DataSource, private readonly supabase: SupabaseProvider) {}

  /** Number of stored photos (positions are 0..n-1). */
  async photoCount(listingId: string): Promise<number> {
    try {
      const r = await this.ds.query(`SELECT count(*)::int AS n FROM discovery_photos WHERE listing_id = $1`, [listingId]);
      return r[0]?.n ?? 0;
    } catch (e: any) {
      this.logger.warn(`photoCount failed: ${e?.message ?? e}`);
      return 0;
    }
  }

  async photo(listingId: string, position: number): Promise<{ contentType: string; body: Buffer } | null> {
    const rows = await this.safe(`SELECT storage_path, content_type FROM discovery_photos WHERE listing_id = $1 AND position = $2`, [listingId, position]);
    if (!rows[0]) return null;
    return this.download(rows[0].storage_path, rows[0].content_type);
  }

  /** Reviews in the same shape the live Google path returns; the avatar is served by our own route, never by Google. */
  async reviews(listingId: string): Promise<PlaceDetails['reviews']> {
    const rows = await this.safe(
      `SELECT position, author_name, author_uri, author_avatar_path, rating, body, relative_time, review_uri
         FROM discovery_review WHERE listing_id = $1 ORDER BY position`, [listingId]);
    return rows.map((r: any) => ({
      author: r.author_name,
      authorUri: r.author_uri ?? null,
      photoUri: r.author_avatar_path ? `/api/discovered/${listingId}/review-avatar?i=${r.position}` : null,
      reviewUri: r.review_uri ?? null,
      rating: r.rating ?? null,
      text: r.body ?? '',
      when: r.relative_time ?? '',
    }));
  }

  async reviewAvatar(listingId: string, position: number): Promise<{ contentType: string; body: Buffer } | null> {
    const rows = await this.safe(`SELECT author_avatar_path FROM discovery_review WHERE listing_id = $1 AND position = $2`, [listingId, position]);
    if (!rows[0]?.author_avatar_path) return null;
    return this.download(rows[0].author_avatar_path, null);
  }

  private async safe(sql: string, params: unknown[]): Promise<any[]> {
    try {
      return await this.ds.query(sql, params);
    } catch (e: any) {
      this.logger.warn(`media query failed: ${e?.message ?? e}`);
      return [];
    }
  }

  private async download(path: string, contentType: string | null): Promise<{ contentType: string; body: Buffer } | null> {
    try {
      const { data, error } = await this.supabase.client.storage.from(DISCOVERY_MEDIA_BUCKET).download(path);
      if (error || !data) return null;
      return { contentType: contentType || data.type || 'image/jpeg', body: Buffer.from(await data.arrayBuffer()) };
    } catch (e: any) {
      this.logger.warn(`storage download failed (${path}): ${e?.message ?? e}`);
      return null;
    }
  }
}
