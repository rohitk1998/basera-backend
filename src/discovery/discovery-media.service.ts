import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { StorageService } from '../storage/storage.service';
import type { PlaceDetails } from './google-places.client';

/**
 * Discovery photo and review records hold object keys. Read from a configured
 * private R2 bucket using the existing discovery import keys.
 */
@Injectable()
export class DiscoveryMediaService {
  private readonly logger = new Logger(DiscoveryMediaService.name);
  constructor(private readonly ds: DataSource, private readonly storage: StorageService) {}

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
      const object = await this.storage.getObject(path);
      if (!object?.Body) return null;
      return {
        contentType: object.ContentType || contentType || 'image/jpeg',
        body: Buffer.from(await object.Body.transformToByteArray()),
      };
    } catch {
      this.logger.warn('R2 discovery media read failed');
      return null;
    }
  }
}
