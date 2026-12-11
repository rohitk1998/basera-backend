#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { parse } from 'dotenv';
import pg from 'pg';
import { z } from 'zod';
import { fetchGooglePlace } from './preview-google-place.mjs';

const usage = [
  'Usage: node --env-file=.env scripts/import-discovery-media.mjs (--manifest FILE | --google [--limit N] [--photos 0-10] [--width 1-4800] [--concurrency 1-10] [--after UUID]) [--apply]',
  'Google batch dry run: node --env-file=.env scripts/import-discovery-media.mjs --google --limit 703 --photos 10 --width 1920',
].join('\n');
const maxImageBytes = 10 * 1024 * 1024;
const imageDownloadTimeoutMs = 45_000;
const r2UploadTimeoutMs = 90_000;
const httpsUrl = z.url({ protocol: /^https$/ });
const imageInput = z.union([
  z.string().min(1),
  z.object({ googleUrl: httpsUrl }).strict(),
]);
const manifestSchema = z.object({
  source: z.enum(['host_provided', 'licensed', 'test_fixture', 'google_places']),
  listings: z.array(z.object({
    listingId: z.uuid().transform((id) => id.toLowerCase()),
    photos: z.array(imageInput).max(10).default([]),
    reviews: z.array(z.object({
      authorName: z.string().trim().min(1).max(200),
      text: z.string().max(20_000),
      rating: z.number().int().min(1).max(5).optional(),
      relativeTime: z.string().max(200).optional(),
      authorUrl: httpsUrl.optional(),
      reviewUrl: httpsUrl.optional(),
      avatar: imageInput.optional(),
    }).strict()).max(32_768).default([]),
  }).strict()).min(1),
}).strict();

function googleImageUrl(input, source) {
  const url = new URL(input.googleUrl);
  const googleHost = /^(?:[a-z0-9-]+\.)+(?:googleusercontent\.com|ggpht\.com)$/.test(url.hostname);
  if (source !== 'google_places' || !googleHost || url.port || url.username || url.password) {
    throw new Error('Google image inputs require source "google_places" and a Google-hosted HTTPS image URL.');
  }
  return url;
}

function imageType(bytes, filename) {
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return ['png', 'image/png'];
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return ['jpg', 'image/jpeg'];
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return ['webp', 'image/webp'];
  throw new Error(`Expected a PNG, JPEG, or WebP file: ${filename}`);
}

async function readImage(directory, filename) {
  const path = resolve(directory, filename);
  const info = await stat(path);
  if (!info.isFile() || info.size > maxImageBytes) throw new Error(`Expected an image file of at most 10 MiB: ${filename}`);
  const bytes = await readFile(path);
  if (bytes.length > maxImageBytes) throw new Error(`Image exceeds 10 MiB: ${filename}`);
  const [extension, contentType] = imageType(bytes, filename);
  return { bytes, extension, contentType };
}

async function downloadGoogleImage(input, source) {
  const url = googleImageUrl(input, source);
  const signal = AbortSignal.timeout(imageDownloadTimeoutMs);
  try {
    const response = await fetch(url, { redirect: 'error', signal });
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxImageBytes) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}, empty body, or image exceeds 10 MiB`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxImageBytes) throw new Error('Image exceeds 10 MiB');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks, size);
    const [extension, contentType] = imageType(bytes, 'Google image');
    return { bytes, extension, contentType };
  } catch (error) {
    const reason = signal.aborted ? `timed out after ${imageDownloadTimeoutMs / 1000}s` : error.message;
    throw new Error(`Google image download: ${reason}`, { cause: error });
  }
}

async function validateImage(directory, input, source) {
  if (typeof input === 'string') await readImage(directory, input);
  else googleImageUrl(input, source);
}

async function upload(s3, bucket, directory, input, prefix, source) {
  let image;
  try {
    image = typeof input === 'string'
      ? await readImage(directory, input)
      : await downloadGoogleImage(input, source);
  } catch (error) {
    throw new Error(`${prefix}: ${error.message}`, { cause: error });
  }
  const digest = createHash('sha256').update(image.bytes).digest('hex');
  const key = `${prefix}-${digest}.${image.extension}`;
  const signal = AbortSignal.timeout(r2UploadTimeoutMs);
  try {
    await s3.send(new PutObjectCommand({
      Bucket: bucket, Key: key, Body: image.bytes, ContentType: image.contentType,
    }), { abortSignal: signal });
  } catch (error) {
    const reason = signal.aborted ? `timed out after ${r2UploadTimeoutMs / 1000}s` : error.message;
    throw new Error(`R2 upload for ${prefix}: ${reason}`, { cause: error });
  }
  return { key, contentType: image.contentType, size: image.bytes.length };
}

async function prepareListing(s3, bucket, directory, source, listing) {
  const { listingId, photos, reviews } = listing;
  const storedPhotos = [];
  const storedAvatars = [];
  for (const [position, input] of photos.entries()) {
    storedPhotos.push(await upload(s3, bucket, directory, input, `${listingId}/photos/${position}`, source));
  }
  for (const [position, review] of reviews.entries()) {
    storedAvatars.push(review.avatar
      ? (await upload(s3, bucket, directory, review.avatar, `${listingId}/reviews/avatars/${position}`, source)).key
      : null);
  }
  return { listing, storedPhotos, storedAvatars };
}

async function saveListing(db, source, { listing, storedPhotos, storedAvatars }, placeId) {
  const { listingId, reviews } = listing;
  await db.query('BEGIN');
  try {
    const current = await db.query(
      'SELECT external_place_id FROM public.listings WHERE id = $1 AND is_discovered FOR UPDATE', [listingId],
    );
    if (current.rows[0]?.external_place_id !== placeId) throw new Error(`Discovered listing changed: ${listingId}`);

    for (const [position, photo] of storedPhotos.entries()) {
      await db.query(
        `INSERT INTO public.discovery_photos (listing_id, place_id, position, storage_path, content_type, bytes, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (listing_id, position) DO UPDATE SET place_id = EXCLUDED.place_id,
           storage_path = EXCLUDED.storage_path, content_type = EXCLUDED.content_type,
           bytes = EXCLUDED.bytes, source = EXCLUDED.source, fetched_at = now()`,
        [listingId, placeId, position, photo.key, photo.contentType, photo.size, source],
      );
    }
    for (const [position, review] of reviews.entries()) {
      await db.query(
        `INSERT INTO public.discovery_review (listing_id, place_id, position, author_name, author_uri,
           author_avatar_path, rating, body, relative_time, review_uri, source)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (listing_id, position) DO UPDATE SET place_id = EXCLUDED.place_id,
           author_name = EXCLUDED.author_name, author_uri = EXCLUDED.author_uri,
           author_avatar_path = EXCLUDED.author_avatar_path, rating = EXCLUDED.rating,
           body = EXCLUDED.body, relative_time = EXCLUDED.relative_time,
           review_uri = EXCLUDED.review_uri, source = EXCLUDED.source, fetched_at = now()`,
        [listingId, placeId, position, review.authorName, review.authorUrl ?? null, storedAvatars[position],
          review.rating ?? null, review.text, review.relativeTime ?? null, review.reviewUrl ?? null, source],
      );
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function googleListing(row, photoLimit, photoWidth) {
  console.log(`Fetching ${row.id}`);
  const place = await fetchGooglePlace(row.external_place_id, photoLimit, photoWidth);
  const { listings } = manifestSchema.parse({
    source: 'google_places',
    listings: [{
      listingId: row.id,
      photos: place.photos.map(({ photoUri }) => ({ googleUrl: photoUri })),
      reviews: place.reviews.map((review) => ({
        authorName: review.authorAttribution?.displayName || 'Google user',
        text: review.text,
        rating: review.rating ?? undefined,
        relativeTime: review.relativePublishTimeDescription ?? undefined,
        authorUrl: review.authorAttribution?.uri || undefined,
        reviewUrl: review.googleMapsUri || undefined,
        avatar: review.authorAttribution?.photoUri ? { googleUrl: review.authorAttribution.photoUri } : undefined,
      })),
    }],
  });
  return listings[0];
}

async function main() {
  const { values } = parseArgs({
    options: {
      manifest: { type: 'string' }, google: { type: 'boolean' }, apply: { type: 'boolean' }, help: { type: 'boolean' },
      limit: { type: 'string' }, photos: { type: 'string' }, width: { type: 'string' }, after: { type: 'string' },
      concurrency: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const google = Boolean(values.google);
  if (google === Boolean(values.manifest) || (!google && (values.limit || values.photos || values.width || values.after || values.concurrency))) {
    throw new Error(usage);
  }
  const limit = z.coerce.number().int().min(1).max(10_000).parse(values.limit ?? '1');
  const photoLimit = z.coerce.number().int().min(0).max(10).parse(values.photos ?? '1');
  const photoWidth = z.coerce.number().int().min(1).max(4800).parse(values.width ?? '1920');
  const concurrency = z.coerce.number().int().min(1).max(10).parse(values.concurrency ?? '1');
  const after = z.uuid().optional().parse(values.after);
  const manifestPath = values.manifest ? resolve(values.manifest) : null;
  const directory = manifestPath ? dirname(manifestPath) : process.cwd();
  let manifest = { source: 'google_places', listings: [] };
  if (manifestPath) {
    try {
      manifest = manifestSchema.parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw new Error(`Manifest file not found: ${manifestPath}. Pass an existing JSON file, or use --google to import without a manifest.\n${usage}`);
    }
  }
  const { source, listings } = manifest;
  const ids = new Set(listings.map(({ listingId }) => listingId));
  if (ids.size !== listings.length) throw new Error('Each listing ID must appear only once.');

  // Read local Postgres settings independently of the hosted connection in backend .env.
  const local = parse(await readFile(new URL('../../.local-supabase/postgres.env', import.meta.url)));
  if (local.SUPABASE_DB_HOST !== '127.0.0.1' || local.SUPABASE_DB_NAME !== 'rhenbasera') {
    throw new Error('Expected the local rhenbasera Postgres connection.');
  }
  const db = new pg.Client({
    host: local.SUPABASE_DB_HOST, port: Number(local.SUPABASE_DB_PORT), database: local.SUPABASE_DB_NAME,
    user: local.SUPABASE_DB_USER, password: local.SUPABASE_DB_PASSWORD, ssl: false, connectionTimeoutMillis: 5_000,
  });
  let s3;
  try {
    await db.connect();
    const { rows } = google
      ? await db.query(
        `SELECT id, external_place_id FROM public.listings
         WHERE is_discovered AND nullif(btrim(external_place_id), '') IS NOT NULL
           AND ($1::uuid IS NULL OR id > $1) ORDER BY id LIMIT $2`,
        [after ?? null, limit],
      )
      : await db.query(
        'SELECT id, external_place_id FROM public.listings WHERE is_discovered AND id = ANY($1::uuid[])', [[...ids]],
      );
    const placeIds = new Map(rows.map((row) => [row.id, row.external_place_id]));
    for (const { listingId, photos, reviews } of listings) {
      if (!placeIds.get(listingId)) throw new Error(`No discovered listing with a Place ID: ${listingId}`);
      for (const input of photos) await validateImage(directory, input, source);
      for (const { avatar } of reviews) if (avatar) await validateImage(directory, avatar, source);
    }
    const photoCount = listings.reduce((count, listing) => count + listing.photos.length, 0);
    const reviewCount = listings.reduce((count, listing) => count + listing.reviews.length, 0);
    const avatarCount = listings.reduce((count, listing) => count + listing.reviews.filter(({ avatar }) => avatar).length, 0);
    const mode = values.apply ? 'Import' : 'Dry run';
    if (google) {
      console.log(`${mode}: ${rows.length} listings, up to ${photoLimit} photos each at a maximum width of ${photoWidth}px.`);
      console.log(`Up to ${concurrency} listings in parallel.`);
      console.log(`Up to ${rows.length} Place Details and ${rows.length * photoLimit} Place Photos requests, plus image downloads and R2 operations.`);
    } else {
      console.log(`${mode}: ${listings.length} listings, ${photoCount} photos, ${reviewCount} reviews, ${avatarCount} avatars.`);
    }
    if (!values.apply || rows.length === 0) return;

    const { R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = process.env;
    if (!R2_ENDPOINT || !R2_BUCKET || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
      throw new Error('The four R2 settings in backend .env are required for --apply.');
    }
    const endpoint = new URL(R2_ENDPOINT);
    if (endpoint.protocol !== 'https:' || !/^[a-f0-9]{32}(?:\.(?:eu|us|fedramp))?\.r2\.cloudflarestorage\.com$/.test(endpoint.hostname) ||
        endpoint.href !== endpoint.origin + '/') {
      throw new Error('Use the Cloudflare R2 HTTPS S3 endpoint without a path.');
    }
    s3 = new S3Client({
      endpoint: endpoint.origin, region: 'auto', forcePathStyle: true,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    });
    const input = google ? rows : listings;
    let lastImported = after;
    for (let offset = 0; offset < input.length; offset += concurrency) {
      const group = input.slice(offset, offset + concurrency);
      const results = await Promise.allSettled(group.map(async (entry) => {
        const listing = google ? await googleListing(entry, photoLimit, photoWidth) : entry;
        return prepareListing(s3, R2_BUCKET, directory, source, listing);
      }));
      for (const [index, result] of results.entries()) {
        try {
          if (result.status === 'rejected') throw result.reason;
          const id = result.value.listing.listingId;
          await saveListing(db, source, result.value, placeIds.get(id));
          lastImported = id;
          console.log(`Imported ${id}`);
        } catch (error) {
          const entry = group[index];
          const resume = google && lastImported ? ` Resume with --after ${lastImported}.` : '';
          throw new Error(`Listing ${entry.id ?? entry.listingId}: ${error.message}.${resume}`);
        }
      }
    }
  } finally {
    s3?.destroy();
    await db.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
