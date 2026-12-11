import {
  CopyObjectCommand, DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand,
  ListObjectsV2Command, PutObjectCommand, S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { BadRequestException, Injectable, InternalServerErrorException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Readable } from 'node:stream';

const DEFAULT_BUCKET = 'kyc-documents';
const SAFE_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PUBLIC_NAMESPACES = new Set(['listing-media', 'avatars', 'blog-media', 'story-media', 'dispute-evidence', 'RhenBasera_assets', 'brand-assets']);
const PUBLIC_MEDIA_PATH = '/api/storage/media/';

function encodeStoragePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

@Injectable()
export class StorageService {
  private readonly client?: S3Client;
  private readonly bucket?: string;
  private readonly appUrl: string;

  constructor(config: ConfigService) {
    this.appUrl = config.get<string>('APP_URL') ?? 'https://www.rhenbasera.online';
    const endpoint = config.get<string>('R2_ENDPOINT');
    const accessKeyId = config.get<string>('R2_ACCESS_KEY_ID');
    const secretAccessKey = config.get<string>('R2_SECRET_ACCESS_KEY');
    this.bucket = config.get<string>('R2_BUCKET');
    if (endpoint && this.bucket && accessKeyId && secretAccessKey) {
      this.client = new S3Client({
        endpoint,
        region: 'auto',
        forcePathStyle: true,
        credentials: { accessKeyId, secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
    }
  }

  private connection() {
    if (!this.client || !this.bucket) throw new ServiceUnavailableException('Object storage is not configured.');
    return { client: this.client, Bucket: this.bucket };
  }

  private key(namespace: string, path: string): string {
    return `${namespace}/${path}`;
  }

  publicUrl(namespace: string, path: string): string {
    if (!PUBLIC_NAMESPACES.has(namespace)) throw new BadRequestException('This media is private.');
    return new URL(`${PUBLIC_MEDIA_PATH}${namespace}/${encodeStoragePath(path)}`, this.appUrl).href;
  }

  async openPublic(namespace: string, path: string, range?: string) {
    if (!PUBLIC_NAMESPACES.has(namespace) || !path || path.split('/').some((part) => !part || part === '.' || part === '..')) return null;
    return this.getObject(this.key(namespace, path), range);
  }

  async getObject(key: string, range?: string) {
    const { client, Bucket } = this.connection();
    try {
      return await client.send(new GetObjectCommand({ Bucket, Key: key, Range: range }),
        { abortSignal: AbortSignal.timeout(15_000) });
    } catch (error) {
      if (this.isMissing(error)) return null;
      throw error;
    }
  }

  async createSignedUploadUrl(userId: string, fileName: string, bucket?: string) {
    const target = bucket || DEFAULT_BUCKET;
    if (target !== DEFAULT_BUCKET) throw new BadRequestException('This bucket does not accept direct uploads.');
    if (!SAFE_FILE_NAME.test(fileName) || fileName.includes('..')) throw new BadRequestException('Invalid file name.');

    const { client, Bucket } = this.connection();
    const path = `${userId}/${fileName}`;
    const headers = { 'If-None-Match': '*' };
    const url = await getSignedUrl(client, new PutObjectCommand({
      Bucket, Key: this.key(target, path), IfNoneMatch: headers['If-None-Match'],
    }), { expiresIn: 300, signableHeaders: new Set(['if-none-match']) });
    return { success: true, url, path, method: 'PUT', headers };
  }

  async createSignedDownloadUrl(bucket: string, path: string, expiresInSeconds = 300): Promise<string> {
    const { client, Bucket } = this.connection();
    if (!(await this.exists(bucket, path))) throw new NotFoundException('File not found.');
    return getSignedUrl(client, new GetObjectCommand({ Bucket, Key: this.key(bucket, path) }), { expiresIn: expiresInSeconds });
  }

  async uploadPrivate(bucket: string, path: string, body: Buffer, contentType: string): Promise<void> {
    await this.upload(bucket, path, body, contentType);
  }

  async upload(namespace: string, path: string, body: Buffer | Readable, contentType: string,
    options: { contentLength?: number; overwrite?: boolean; timeoutMs?: number } = {}): Promise<void> {
    const { client, Bucket } = this.connection();
    try {
      await client.send(new PutObjectCommand({
        Bucket, Key: this.key(namespace, path), Body: body, ContentType: contentType,
        ContentLength: options.contentLength,
        IfNoneMatch: options.overwrite ? undefined : '*',
      }), { abortSignal: AbortSignal.timeout(options.timeoutMs ?? 90_000) });
    } catch (error) {
      throw new InternalServerErrorException('Upload failed. Please try again.', { cause: error });
    }
  }

  async exists(namespace: string, path: string): Promise<boolean> {
    const { client, Bucket } = this.connection();
    try {
      await client.send(new HeadObjectCommand({ Bucket, Key: this.key(namespace, path) }), {
        abortSignal: AbortSignal.timeout(10_000),
      });
      return true;
    } catch (error) {
      if (this.isMissing(error)) return false;
      throw error;
    }
  }

  async copy(bucket: string, fromPath: string, toBucket: string, toPath: string): Promise<void> {
    const { client, Bucket } = this.connection();
    await client.send(new CopyObjectCommand({
      Bucket, CopySource: `${Bucket}/${encodeStoragePath(this.key(bucket, fromPath))}`, Key: this.key(toBucket, toPath),
    }), { abortSignal: AbortSignal.timeout(30_000) });
  }

  async remove(bucket: string, paths: string[]): Promise<void> {
    if (!paths.length) return;
    const { client, Bucket } = this.connection();
    for (let start = 0; start < paths.length; start += 1_000) {
      const result = await client.send(new DeleteObjectsCommand({
        Bucket, Delete: { Objects: paths.slice(start, start + 1_000).map((path) => ({ Key: this.key(bucket, path) })), Quiet: true },
      }), { abortSignal: AbortSignal.timeout(30_000) });
      if (result.Errors?.length) throw new InternalServerErrorException('Could not delete all requested files.');
    }
  }

  /** Lists immediate objects and folders under a prefix. */
  async list(bucket: string, prefix: string, limit = 1000): Promise<{ name: string; isFolder: boolean }[]> {
    const { client, Bucket } = this.connection();
    const keyPrefix = `${bucket}/${prefix ? `${prefix.replace(/\/+$/, '')}/` : ''}`;
    const data = await client.send(new ListObjectsV2Command({
      Bucket, Prefix: keyPrefix, Delimiter: '/', MaxKeys: Math.min(limit, 1000),
    }), { abortSignal: AbortSignal.timeout(15_000) });
    return [
      ...(data.CommonPrefixes ?? []).flatMap(({ Prefix }) => Prefix ? [{ name: Prefix.slice(keyPrefix.length, -1), isFolder: true }] : []),
      ...(data.Contents ?? []).flatMap(({ Key }) => Key && Key !== keyPrefix ? [{ name: Key.slice(keyPrefix.length), isFolder: false }] : []),
    ];
  }

  private isMissing(error: unknown): boolean {
    return (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata?.httpStatusCode === 404;
  }
}
