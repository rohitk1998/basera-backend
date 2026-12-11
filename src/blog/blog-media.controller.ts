import {
  BadRequestException,
  Controller,
  HttpCode,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { randomUUID } from 'crypto';
import { AdminGuard } from '../auth/admin.guard';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { StorageService } from '../storage/storage.service';
import {
  STORY_MEDIA_MAX_BYTES,
  sniffStoryImage,
} from '../stories/dto/story-media.dto';

export const BLOG_MEDIA_BUCKET = 'blog-media';

type UploadedImage = { buffer?: Buffer; size: number };

@Controller('api/admin/blog')
export class BlogMediaController {
  constructor(private readonly storage: StorageService) {}

  @UseGuards(AdminGuard)
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @ResponseMessage('Image uploaded.')
  @Post('media')
  @HttpCode(201)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: STORY_MEDIA_MAX_BYTES, files: 1 } }),
  )
  async upload(@UploadedFile() file: UploadedImage | undefined): Promise<{ url: string }> {
    if (!file?.buffer) throw new BadRequestException('Choose an image to upload.');
    if (file.size > STORY_MEDIA_MAX_BYTES) {
      throw new PayloadTooLargeException('Image too large. Maximum size is 5 MB.');
    }
    const kind = sniffStoryImage(file.buffer);
    if (!kind) throw new BadRequestException('Images must be JPEG, PNG or WebP.');

    const path = `${randomUUID()}.${kind.ext}`;
    await this.storage.upload(BLOG_MEDIA_BUCKET, path, file.buffer, kind.contentType);
    return { url: this.storage.publicUrl(BLOG_MEDIA_BUCKET, path) };
  }
}
