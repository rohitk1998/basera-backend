import { Body, Controller, Get, Headers, NotFoundException, Param, Post, Res, StreamableFile, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { Readable } from 'node:stream';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/types';
import { StorageService } from './storage.service';
import { UploadUrlDto } from './dto/upload-url.dto';
import { ResponseMessage } from '../common/decorators/response-message.decorator';

@Controller('api/storage')
@UseGuards(AuthGuard)
export class StorageController {
  constructor(private readonly storageService: StorageService) {}

  @ResponseMessage('Upload link created.')
  @Post('upload-url')
  createUploadUrl(@CurrentUser() user: AuthUser, @Body() dto: UploadUrlDto) {
    return this.storageService.createSignedUploadUrl(user.userId, dto.fileName, dto.bucket);
  }
}

@Controller('api/storage/media')
export class PublicMediaController {
  constructor(private readonly storage: StorageService) {}

  @Get(':namespace/*path')
  async read(
    @Param('namespace') namespace: string,
    @Param('path') path: string[] | string,
    @Headers('range') range: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.storage.openPublic(namespace, Array.isArray(path) ? path.join('/') : path, range);
    if (!file?.Body) throw new NotFoundException();
    response.setHeader('Cache-Control', 'public, max-age=300');
    if (file.AcceptRanges) response.setHeader('Accept-Ranges', file.AcceptRanges);
    if (file.ContentRange) {
      response.status(206);
      response.setHeader('Content-Range', file.ContentRange);
    }
    return new StreamableFile(file.Body as Readable, {
      type: file.ContentType || 'application/octet-stream', length: file.ContentLength,
    });
  }
}
