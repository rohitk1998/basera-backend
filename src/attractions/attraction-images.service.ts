import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { StorageService } from '../storage/storage.service';
import {
  commonsFileTitle,
  downloadImage,
  fetchCommonsImage,
} from './external-sources';

const BUCKET = 'RhenBasera_assets';
const PREFIX = 'attractions';
const EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

@Injectable()
export class AttractionImagesService {
  private readonly logger = new Logger(AttractionImagesService.name);

  constructor(private readonly storage: StorageService) {}

  async copyFromCommons(
    fileOrUrl: string,
    slug: string,
  ): Promise<{ url: string; credit: string } | null> {
    const title = commonsFileTitle(fileOrUrl);
    if (!title) return null;
    try {
      const image = await fetchCommonsImage(title);
      if (!image) {
        this.logger.log(`Skipped ${title}: no usable rendition or license`);
        return null;
      }
      const file = await downloadImage(image.url);
      if (!file) return null;
      const url = await this.upload(slug, file.buffer, file.contentType);
      return url ? { url, credit: image.credit } : null;
    } catch (err) {
      this.logger.warn(`Image for ${slug} failed: ${(err as Error).message}`);
      return null;
    }
  }

  private async upload(
    slug: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<string | null> {
    const path = `${PREFIX}/${slug}-${randomUUID().slice(0, 8)}.${EXT[contentType] ?? 'jpg'}`;
    await this.storage.upload(BUCKET, path, buffer, contentType);
    return this.storage.publicUrl(BUCKET, path);
  }
}
