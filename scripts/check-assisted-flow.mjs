// Integration release gate. Start a test backend on :4411 with the migration applied to
// the dedicated local test database. Disable all outbound providers and scheduled jobs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const dbName = 'rhenbasera_assisted_test';
const testSecret = process.env.ASSISTED_TEST_JWT_SECRET;
assert.ok(testSecret, 'Set ASSISTED_TEST_JWT_SECRET to the test backend signing secret');
const config = parse(readFileSync(new URL('../../.local-supabase/postgres.env', import.meta.url)));
const db = new pg.Client({
  host: '127.0.0.1', port: 55432, database: dbName,
  user: config.SUPABASE_DB_USER, password: config.SUPABASE_DB_PASSWORD,
});
const base = 'http://127.0.0.1:4411/api';
const run = randomUUID();
const today = new Date().toISOString().slice(0, 10);
const day = (offset) => new Date(Date.parse(today) + offset * 86400_000).toISOString().slice(0, 10);
const acceptedRange = [day(12), day(17)];
const raceRange = [day(34), day(39)];
const secondRaceRange = [day(46), day(51)];

function session(user) {
  return `sb-dkmlkbhwzvexwdgxpexg-auth-token=${jwt.sign({ sub: user, phone_number: '+12025550118' }, testSecret, { expiresIn: '1h' })}`;
}
async function call(path, { user, method = 'GET', body, token, expected } = {}) {
  const res = await fetch(base + path, {
    method, signal: AbortSignal.timeout(15000),
    headers: {
      ...(user ? { cookie: session(user) } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await res.json();
  if (expected !== undefined) assert.equal(res.status, expected, JSON.stringify({ path, response: raw }));
  else assert.ok(res.ok, JSON.stringify({ path, status: res.status, response: raw }));
  return raw.data ?? raw;
}
const post = (path, user, body, expected) => call(path, { user, method: 'POST', body, expected });
const fixtureQuote = (version, range) => ({
  version, checkIn: range[0], checkOut: range[1], singleAccommodation: true, operatorName: 'Fixture operator', operatorContact: '+12025550118',
  operatorEmail: 'operator@example.invalid', authorityEvidence: 'Fixture ownership document checked',
  operatorTermsEvidence: 'Fixture: one cottage, dates and charge confirmed in writing',
  commissionAgreementEvidence: 'Fixture: operator agreed to 300 bps after completion',
  accommodationPaise: 125000, depositPaise: 25000, terms: 'Fixture terms. Pay the operator directly.',
  validityHours: 24,
});

function guestOffer(quote) {
  const url = new URL(quote.guestLink);
  return { path: `/assisted-reservations/${url.pathname.split('/').at(-1)}`, token: url.hash.slice(1) };
}

await db.connect();
try {
  const { rows: [schema] } = await db.query("SELECT current_database() AS name, to_regclass('public.assisted_reservations') AS migrated");
  assert.equal(schema.name, dbName);
  assert.ok(schema.migrated, 'Test migration must be applied');
  const [admin, host, guest, otherGuest] = Array.from({ length: 4 }, () => randomUUID());
  for (const [id, role] of [[admin,'admin'],[host,'host'],[guest,'user'],[otherGuest,'user']]) {
    await db.query('INSERT INTO users(id,email,role,full_name,email_verified_at) VALUES ($1,$2,$3,$4,now())',
      [id, `assisted-${id}@example.invalid`, role, 'Assisted fixture']);
  }
  await db.query("INSERT INTO discovery_places (name,district) VALUES ('Manali','Kullu') ON CONFLICT (name) DO NOTHING");
  const listing = randomUUID();
  await db.query(
    `INSERT INTO listings(id,status,is_discovered,discovery_source,discovery_destination,external_place_id,disc_district,draft_data)
     VALUES ($1,'discovered',true,'google_places','Manali',$2,'Kullu',$3)`,
    [listing, run, { property_details: { title: 'Assisted test cottage', dailyBaseRate: 250, minDays: 1, maxGuests: 2, availableFrom: today } }],
  );

  async function manual(range, channel = 'phone') {
    const inquiry = await post('/admin/inquiries', admin, {
      candidateRef: listing, channel, guestName: 'Fixture guest', guestPhone: '+12025550119', guestEmail: 'guest@example.invalid',
      checkIn: range[0], checkOut: range[1], guests: 1, consentContact: true,
    });
    const { rows: [record] } = await db.query('SELECT id,intake_channel FROM inquiries WHERE public_ref=$1', [inquiry.publicRef]);
    assert.equal(record.intake_channel, channel);
    return { prefix: `/admin/inquiries/${record.id}/assisted`, id: record.id };
  }

  const online = await post('/inquiries/me', guest, {
    candidateRef: listing, checkIn: day(5), checkOut: day(8), guests: 1,
  });
  assert.ok(online.publicRef);
  const pilot = await manual(acceptedRange);
  const race = await manual(raceRange, 'whatsapp');
  const secondRace = await manual(secondRaceRange, 'whatsapp');
  const externalRange = [day(56), day(61)];
  const external = await manual(externalRange);
  const expired = await manual([day(66), day(71)]);
  console.log('PASS website, phone, WhatsApp intake');

  const initial = guestOffer(await post(pilot.prefix + '/quote', admin, fixtureQuote(0, acceptedRange)));
  const current = guestOffer(await post(pilot.prefix + '/quote', admin, fixtureQuote(1, acceptedRange)));
  const racing = guestOffer(await post(race.prefix + '/quote', admin, fixtureQuote(0, raceRange)));
  const secondRacing = guestOffer(await post(secondRace.prefix + '/quote', admin, fixtureQuote(0, secondRaceRange)));
  const externallyBlocked = guestOffer(await post(external.prefix + '/quote', admin, fixtureQuote(0, externalRange)));
  const expiredOffer = guestOffer(await post(expired.prefix + '/quote', admin, fixtureQuote(0, [day(66), day(71)])));
  await db.query("UPDATE assisted_reservations SET expires_at=now()-interval '1 second' WHERE inquiry_id=$1", [expired.id]);
  await call(expiredOffer.path + '/decision', { method: 'POST', token: expiredOffer.token, body: { decision: 'accept' }, expected: 409 });
  await db.query("INSERT INTO listing_calendar_blocks(listing_id,uid,starts_on,ends_on) VALUES ($1,$2,$3,$4)", [listing,run,...externalRange]);
  await call(externallyBlocked.path + '/decision', { method: 'POST', token: externallyBlocked.token, body: { decision: 'accept' }, expected: 409 });
  console.log('PASS expired offer and external calendar overlap rejected');
  await call(initial.path + '/decision', { method: 'POST', token: initial.token, body: { decision: 'accept' }, expected: 409 });
  await call(current.path + '/decision', { method: 'POST', token: current.token, body: { decision: 'accept' } });
  await post(pilot.prefix + '/confirm', admin, { version: 2, availabilityVerified: true, externalConfirmation: 'Fixture external reference' }, 400);
  console.log('PASS stale offer and missing deposit rejected');

  const confirmBody = { version: 2, availabilityVerified: true, externalConfirmation: 'Fixture external reference', depositEvidence: 'Fixture deposit receipt verified' };
  const [a, b] = await Promise.all([post(pilot.prefix + '/confirm', admin, confirmBody), post(pilot.prefix + '/confirm', admin, confirmBody)]);
  assert.equal(a.reference, b.reference);
  const guestView = await call(current.path, { token: current.token });
  assert.equal(guestView.reference, a.reference);
  assert.equal(guestView.status, 'confirmed');
  assert.equal((await call('/host/assisted-reservations', { user: host })).reservations.length, 0);
  console.log('PASS one confirmed pre-claim reservation under duplicate submissions');

  const staff = await call(pilot.prefix, { user: admin });
  const drafts = staff.deliveries.filter((d) => d.channel === 'whatsapp' && d.status === 'draft');
  assert.equal(drafts.length, 2);
  const outcome = pilot.prefix + `/deliveries/${drafts[0].id}/outcome`;
  await post(outcome, admin, { status: 'confirmed', evidence: 'Fixture receipt' }, 409);
  await post(outcome, admin, { status: 'submitted', evidence: 'Fixture manual send' });
  await post(outcome, admin, { status: 'confirmed', evidence: 'Fixture receipt' });
  assert.equal((await call(current.path, { token: current.token })).status, 'confirmed');
  console.log('PASS WhatsApp draft, manual submission and confirmed receipt tracked separately');
  const failed = staff.deliveries.find((d) => d.status === 'failed' && d.channel === 'email');
  assert.ok(failed, 'Disable RESEND_API_KEY on the test backend to exercise the failure case safely.');
  await post(pilot.prefix + `/deliveries/${failed.id}/retry`, admin, {});
  const { rows: [delivery] } = await db.query('SELECT attempts FROM assisted_deliveries WHERE id=$1', [failed.id]);
  assert.equal(delivery.attempts, 2);
  assert.equal((await call(current.path, { token: current.token })).reference, a.reference);
  console.log('PASS notification failure and retry preserve reservation');

  const { rows: [claim] } = await db.query(
    "INSERT INTO property_claims(listing_id,claimant_user_id,role,state) VALUES ($1,$2,'owner','SUBMITTED') RETURNING id",
    [listing, host],
  );
  await post(`/admin/claims/${claim.id}/approve`, admin, { note: 'Fixture authority already verified' });
  const owned = await call('/host/assisted-reservations', { user: host });
  assert.equal(owned.reservations.find((r) => r.reference === a.reference)?.status, 'confirmed');
  assert.equal((await call('/host/assisted-reservations', { user: otherGuest })).reservations.length, 0);

  await call(`/admin/properties/${listing}`, { user: admin, method: 'PATCH', body: {
    status: 'live', overrideChecks: true, overrideReason: 'Isolated test fixture only, evidence capture is not part of this release test.',
  } });
  await call(`/admin/listings/${listing}/booking-eligible`, { user: admin, method: 'PATCH', body: { eligible: true } });
  const booking = (range) => ({ listingId: listing, moveIn: range[0], moveOut: range[1], days: 5, adults: 1, paymentMethod: 'upi', idDisclaimerAccepted: true });
  await post('/bookings', otherGuest, booking(acceptedRange), 409);
  await db.query('UPDATE listings SET buffer_days=1 WHERE id=$1', [listing]);
  await post('/bookings', otherGuest, booking([acceptedRange[1], day(22)]), 409);
  await db.query('UPDATE listings SET buffer_days=0 WHERE id=$1', [listing]);
  const availability = await call(`/listings/${listing}/availability`);
  assert.ok(availability.bookedRanges.some((r) => r.moveIn === acceptedRange[0] && r.moveOut === acceptedRange[1]));
  console.log('PASS real claim approval preserves ID and owner visibility; regular booking rejects overlap and honours turnover');

  const decision = (item) => fetch(base + item.path + '/decision', {
    method: 'POST', headers: { authorization: `Bearer ${item.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ decision: 'accept' }), signal: AbortSignal.timeout(15000),
  });
  const regular = (range) => fetch(base + '/bookings', {
    method: 'POST', headers: { cookie: session(otherGuest), 'content-type': 'application/json' },
    body: JSON.stringify(booking(range)), signal: AbortSignal.timeout(15000),
  });
  // Exercise both entry points at the same time. Regardless of ordering, only one may succeed.
  const results = await Promise.all([decision(racing), regular(raceRange)]);
  const statuses = results.map((r) => r.status).sort((x, y) => x - y);
  assert.ok([200, 201].includes(statuses[0]) && statuses[1] === 409, `Race statuses: ${statuses}`);
  if (results[1].ok) {
    const response = await results[1].json();
    await post(`/bookings/${(response.data ?? response).id}/cancel`, otherGuest, {});
  }
  const [regularFirst, assistedSecond] = [await regular(secondRaceRange), await decision(secondRacing)];
  assert.ok(regularFirst.ok, await regularFirst.text().catch(() => ''));
  assert.equal(assistedSecond.status, 409);
  console.log('PASS simultaneous submissions, and regular-first active hold rejects assisted acceptance');

  // Simulate the passage of time in this disposable fixture without changing the application clock.
  await db.query("UPDATE assisted_reservations SET check_in=$2,check_out=$3 WHERE inquiry_id=$1", [pilot.id, day(-5), day(-1)]);
  const completed = await post(pilot.prefix + '/lifecycle', admin, { action: 'complete', evidence: 'Fixture checkout verified' });
  assert.equal(completed.commission_due_paise, 3750);
  await post(pilot.prefix + '/lifecycle', admin, { action: 'invoice', evidence: 'Fixture invoice INV-1' });
  const paid = await post(pilot.prefix + '/lifecycle', admin, { action: 'paid', evidence: 'Fixture receipt PAY-1' });
  assert.ok(paid.paid_at);
  console.log('PASS completion, 300 bps on accommodation only, invoice, and payment record');
  if (process.env.ASSISTED_BROWSER_FIXTURES === '1') {
    console.log(JSON.stringify({ admin, host, offer: `${current.path.split('/').at(-1)}#${current.token}`, inquiry: pilot.id }));
  }
} finally {
  await db.end();
}
