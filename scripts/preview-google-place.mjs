#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

const USAGE = 'Usage: node --env-file=.env scripts/preview-google-place.mjs PLACE_ID [--photos 0-10] [--live]';
const PLACES_API = 'https://places.googleapis.com/v1/';
const PLACE_ID_PATTERN = /^[A-Za-z0-9_-]{10,200}$/;
const googleRequestTimeoutMs = 30_000;

async function getGoogleJson(path, apiKey, fieldMask) {
  const operation = fieldMask ? 'Google Place Details' : 'Google Place Photos';
  const headers = { 'X-Goog-Api-Key': apiKey };
  if (fieldMask) headers['X-Goog-FieldMask'] = fieldMask;

  const signal = AbortSignal.timeout(googleRequestTimeoutMs);
  try {
    const response = await fetch(new URL(path, PLACES_API), { headers, redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.json();
  } catch (error) {
    const reason = signal.aborted ? `timed out after ${googleRequestTimeoutMs / 1000}s` : error.message;
    throw new Error(`${operation}: ${reason}`, { cause: error });
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' },
      live: { type: 'boolean' },
      photos: { type: 'string', default: '1' },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }

  const [placeId] = positionals;
  if (positionals.length !== 1 || !PLACE_ID_PATTERN.test(placeId) || !/^(?:[0-9]|10)$/.test(values.photos)) {
    throw new Error(USAGE);
  }
  const photoLimit = Number(values.photos);
  if (!values.live) {
    console.log(`Preview for ${placeId}: 1 Place Details request and up to ${photoLimit} Place Photos requests. Pass --live to send them.`);
    return;
  }

  console.log(JSON.stringify(await fetchGooglePlace(placeId, photoLimit), null, 2));
}

export async function fetchGooglePlace(placeId, photoLimit, photoWidth = 900) {
  if (!PLACE_ID_PATTERN.test(placeId)) throw new Error('Invalid Google Place ID.');
  if (!Number.isInteger(photoWidth) || photoWidth < 1 || photoWidth > 4800) {
    throw new Error('Photo width must be an integer from 1 to 4800.');
  }
  const apiKey = process.env.GOOGLE_PLACES_API_KEY?.trim();
  if (!apiKey) throw new Error('GOOGLE_PLACES_API_KEY is required to fetch Google Places.');
  const fieldMask = ['id', 'displayName', 'googleMapsUri', 'attributions', 'reviews'];
  if (photoLimit > 0) fieldMask.push('photos');
  const place = await getGoogleJson(`places/${placeId}`, apiKey, fieldMask.join(','));

  const photos = [];
  for (const photo of (place.photos ?? []).slice(0, photoLimit)) {
    if (!/^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/.test(photo.name)) continue;
    const media = await getGoogleJson(`${photo.name}/media?maxWidthPx=${photoWidth}&skipHttpRedirect=true`, apiKey);
    if (!media.photoUri) continue;
    photos.push({
      photoUri: media.photoUri,
      googleMapsUri: photo.googleMapsUri,
      authorAttributions: photo.authorAttributions ?? [],
    });
  }

  const reviews = (place.reviews ?? []).map((review) => ({
    text: review.text?.text ?? review.originalText?.text ?? '',
    rating: review.rating ?? null,
    publishTime: review.publishTime ?? null,
    relativePublishTimeDescription: review.relativePublishTimeDescription ?? null,
    googleMapsUri: review.googleMapsUri ?? null,
    authorAttribution: review.authorAttribution ?? null,
  }));
  return {
    placeId,
    name: place.displayName?.text ?? null,
    googleMapsUri: place.googleMapsUri ?? null,
    attributions: place.attributions ?? [],
    reviewOrder: 'relevance',
    reviews,
    photos,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
