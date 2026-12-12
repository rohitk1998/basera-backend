import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { DataSource, EntityManager } from 'typeorm';
import { calendarDayNumber, todayDayNumberIST } from '../common/calendar-date.util';
import { NotificationsService } from '../notifications/notifications.service';
import type { AssistedConfirmationDto, AssistedDeliveryOutcomeDto, AssistedLifecycleDto, AssistedOutreachDto, AssistedQuoteDto } from './dto/assisted-reservation.dto';
import { validateDates } from './inquiry.util';

type Reservation = {
  id: string;
  inquiry_id: string;
  listing_id: string;
  reference: string;
  version: number;
  status: 'offered' | 'accepted' | 'confirmed' | 'completed' | 'cancelled' | 'declined';
  check_in: string;
  check_out: string;
  expires_at: Date;
  accommodation_paise: number;
  deposit_paise: number;
  commission_due_paise: number | null;
  operator_name: string;
  operator_contact: string;
  confirmed_at: Date | null;
  operator_email: string | null;
  terms: string;
};
type Inquiry = {
  id: string; public_ref: string; state: string; candidate_listing_id: string | null;
  check_in: string | null; check_out: string | null; guest_email: string | null;
  guest_phone: string; consent_contact: boolean; converted_booking_id: string | null;
};
type Delivery = {
  id: string; recipient_role: 'guest' | 'operator'; recipient: string;
  channel: 'email' | 'whatsapp' | 'call'; message: string; status: string; purpose: string;
  inquiry_id: string; attempts: number;
};
const OPEN = ['NEW', 'ASSIGNED', 'HOST_CONTACTING', 'OFFER_SENT'];
const dateFields = 'a.*, a.check_in::text AS check_in, a.check_out::text AS check_out';
const phonePattern = /^\+[1-9]\d{7,14}$/;
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function required(value: string | undefined, label: string, length = 3) {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length < length) throw new BadRequestException(label + ' is required.');
  return trimmed;
}

function requireStayDates(checkIn: string, checkOut: string) {
  const now = new Date();
  const error = validateDates(checkIn, checkOut, now);
  if (error) throw new BadRequestException(error);
  if (calendarDayNumber(checkIn) < todayDayNumberIST(now)) throw new BadRequestException('Check-in cannot be in the past.');
}

@Injectable()
export class AssistedReservationsService {
  private readonly logger = new Logger(AssistedReservationsService.name);
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly notifications: NotificationsService,
  ) {}

  private signature(id: string, version: number) {
    return createHmac('sha256', this.config.getOrThrow<string>('SUPABASE_JWT_SECRET'))
      .update(`assisted-offer:${id}:${version}`).digest('base64url');
  }

  private link(row: Reservation) {
    const base = this.config.get<string>('APP_URL', 'http://localhost:3000').replace(/\/+$/, '');
    return `${base}/stays/assisted/${row.id}#${row.version}.${this.signature(row.id, row.version)}`;
  }

  private versionFromToken(id: string, header: string | undefined) {
    const match = /^Bearer ([1-9]\d{0,8})\.([A-Za-z0-9_-]{43})$/.exec(header ?? '');
    if (!match || !timingSafeEqual(Buffer.from(match[2]), Buffer.from(this.signature(id, Number(match[1]))))) {
      throw new NotFoundException('Offer not found.');
    }
    return Number(match[1]);
  }

  private async transaction<T>(run: (m: EntityManager) => Promise<T>) {
    try {
      return await this.db.transaction(run);
    } catch (error) {
      if ((error as { code?: string }).code === '23P01') {
        const message = error instanceof Error && error.message === 'The accepted offer expired.'
          ? error.message : 'These dates are no longer available.';
        throw new ConflictException(message);
      }
      throw error;
    }
  }

  private async lockInquiry(m: EntityManager, id: string): Promise<Inquiry> {
    const [inquiry] = await m.query(
      'SELECT i.*, i.check_in::text AS check_in, i.check_out::text AS check_out FROM inquiries i WHERE id=$1 FOR UPDATE',
      [id],
    );
    if (!inquiry) throw new NotFoundException('Enquiry not found.');
    return inquiry;
  }

  private async reservation(m: DataSource | EntityManager, id: string): Promise<Reservation | undefined> {
    const [row] = await m.query(`SELECT ${dateFields} FROM assisted_reservations a WHERE inquiry_id=$1`, [id]);
    return row;
  }

  private async event(m: EntityManager, id: string, actor: string | null, action: string, meta: Record<string, unknown> = {}) {
    await m.query("INSERT INTO inquiry_events (inquiry_id,type,actor_id,meta) VALUES ($1,'assisted',$2,$3)",
      [id, actor, { action, ...meta }]);
  }

  private async listingLock(m: EntityManager, id: string) {
    await m.query('SELECT pg_advisory_xact_lock(hashtext($1::uuid::text))', [id]);
  }

  private async requireDiscovered(m: EntityManager, id: string) {
    const [listing] = await m.query(
      "SELECT id FROM listings WHERE id=$1 AND status='discovered' AND is_discovered AND host_id IS NULL AND discovery_duplicate_of IS NULL",
      [id],
    );
    if (!listing) throw new ConflictException('This property now uses the regular booking path or is no longer eligible.');
  }

  async getStaff(id: string) {
    const [row, deliveries, operatorHistory] = await Promise.all([
      this.reservation(this.db, id),
      this.db.query('SELECT id,recipient_role,recipient,channel,purpose,status,message,error,provider_id,created_at,updated_at FROM assisted_deliveries WHERE inquiry_id=$1 ORDER BY created_at DESC LIMIT 50', [id]),
      this.db.query(
        `SELECT a.id,a.channel,a.direction,a.status,a.outcome,a.payload->>'note' AS note,a.at
         FROM inquiries i JOIN host_leads h ON h.listing_id=i.candidate_listing_id
         JOIN outreach_attempts a ON a.lead_id=h.id WHERE i.id=$1 ORDER BY a.at DESC LIMIT 20`, [id],
      ),
    ]);
    return { reservation: row ? { ...row, guestLink: this.link(row) } : null, deliveries, operatorHistory };
  }

  async quote(inquiryId: string, actor: string, dto: AssistedQuoteDto) {
    return this.transaction(async (m) => {
      const inquiry = await this.lockInquiry(m, inquiryId);
      const listingId = inquiry.candidate_listing_id;
      if (!listingId || !OPEN.includes(inquiry.state) || inquiry.converted_booking_id) {
        throw new ConflictException('This enquiry cannot be quoted.');
      }
      if (!inquiry.consent_contact) throw new BadRequestException('Guest contact consent is required.');
      requireStayDates(dto.checkIn, dto.checkOut);
      await this.listingLock(m, listingId);
      await this.requireDiscovered(m, listingId);
      const previous = await this.reservation(m, inquiryId);
      if (previous && !['offered', 'accepted'].includes(previous.status)) throw new ConflictException('This reservation is already closed.');
      if ((previous?.version ?? 0) !== dto.version) throw new ConflictException('The quote has changed. Refresh before revising it.');
      const expires = new Date(Date.now() + dto.validityHours * 3600_000);
      const values = [
        inquiryId, listingId, dto.checkIn, dto.checkOut, expires,
        required(dto.operatorName, 'Operator name'), dto.operatorContact, dto.operatorEmail?.trim() || null,
        required(dto.authorityEvidence, 'Operator verification', 5), required(dto.operatorTermsEvidence, 'Written operator evidence', 5),
        required(dto.commissionAgreementEvidence, 'Operator agreement to 300 basis points', 5),
        dto.accommodationPaise, dto.depositPaise, required(dto.terms, 'Written offer terms', 5),
      ];
      const [row] = await m.query(
        `INSERT INTO assisted_reservations AS a
          (inquiry_id,listing_id,status,check_in,check_out,expires_at,operator_name,operator_contact,operator_email,
           authority_evidence,operator_terms_evidence,commission_agreement_evidence,accommodation_paise,deposit_paise,terms)
          VALUES ($1,$2,'offered',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
          ON CONFLICT (inquiry_id) DO UPDATE SET
            version=a.version+1,status='offered',expires_at=excluded.expires_at,accepted_at=NULL,updated_at=now(),
            check_in=excluded.check_in,check_out=excluded.check_out,
            operator_name=excluded.operator_name,operator_contact=excluded.operator_contact,operator_email=excluded.operator_email,
            authority_evidence=excluded.authority_evidence,operator_terms_evidence=excluded.operator_terms_evidence,
            commission_agreement_evidence=excluded.commission_agreement_evidence,accommodation_paise=excluded.accommodation_paise,
            deposit_paise=excluded.deposit_paise,terms=excluded.terms RETURNING a.*`,
        values,
      ) as Reservation[];
      await m.query("UPDATE inquiries SET state='OFFER_SENT',first_response_at=coalesce(first_response_at,now()),response_due_at=$2 WHERE id=$1", [inquiryId, expires]);
      await this.event(m, inquiryId, actor, 'offer_issued', { version: row.version, singleAccommodation: true, snapshot: {
        checkIn: dto.checkIn, checkOut: dto.checkOut, expiresAt: expires, operatorName: values[5],
        operatorContact: values[6], operatorEmail: values[7], authorityEvidence: values[8], operatorTermsEvidence: values[9],
        commissionAgreementEvidence: values[10], commissionBps: 300, accommodationPaise: dto.accommodationPaise, depositPaise: dto.depositPaise, terms: values[13],
      } });
      return { version: row.version, guestLink: this.link(row) };
    });
  }

  private publicView(row: Reservation, name: string, version: number) {
    if (row.version !== version) throw new ConflictException('This offer was revised. Ask for the latest link.');
    const expired = ['offered', 'accepted'].includes(row.status) && Date.parse(String(row.expires_at)) <= Date.now();
    return {
      propertyName: name, checkIn: row.check_in, checkOut: row.check_out, version,
      status: expired ? 'expired' : row.status, expiresAt: row.expires_at, terms: row.terms,
      accommodationPaise: row.accommodation_paise, depositPaise: row.deposit_paise,
      operatorName: row.operator_name,
      operatorPhone: ['accepted','confirmed','completed'].includes(row.status) && !expired ? row.operator_contact : null,
      reference: row.confirmed_at ? row.reference : null,
    };
  }

  async trackingLink(inquiryId: string) {
    const row = await this.reservation(this.db, inquiryId);
    return row ? this.link(row) : null;
  }

  async guestView(id: string, header: string | undefined) {
    const version = this.versionFromToken(id, header);
    const [row] = await this.db.query(
      `SELECT ${dateFields}, coalesce(l.draft_data #>> '{property_details,title}', 'Requested stay') AS name
       FROM assisted_reservations a JOIN listings l ON l.id=a.listing_id WHERE a.id=$1`, [id],
    );
    if (!row) throw new NotFoundException('Offer not found.');
    return this.publicView(row, row.name, version);
  }

  async decide(id: string, header: string | undefined, decision: 'accept' | 'decline') {
    const version = this.versionFromToken(id, header);
    const [key] = await this.db.query('SELECT inquiry_id FROM assisted_reservations WHERE id=$1', [id]);
    if (!key) throw new NotFoundException('Offer not found.');
    return this.transaction(async (m) => {
      const inquiry = await this.lockInquiry(m, key.inquiry_id);
      const row = await this.reservation(m, inquiry.id);
      if (!row || row.version !== version) throw new ConflictException('This offer was revised. Ask for the latest link.');
      const status = decision === 'accept' ? 'accepted' : 'declined';
      if (row.status === status || (decision === 'accept' && ['confirmed','completed'].includes(row.status))) return { status: row.status };
      if (row.status !== 'offered' || inquiry.state !== 'OFFER_SENT' || Date.parse(String(row.expires_at)) <= Date.now()) {
        throw new ConflictException('This offer is closed or expired.');
      }
      if (decision === 'accept') {
        requireStayDates(row.check_in, row.check_out);
        await this.listingLock(m, row.listing_id);
      }
      await m.query(
        "UPDATE assisted_reservations SET status=$2,accepted_at=CASE WHEN $2='accepted' THEN now() END,updated_at=now() WHERE id=$1",
        [id, status],
      );
      if (decision === 'decline') await m.query("UPDATE inquiries SET state='CLOSED' WHERE id=$1", [inquiry.id]);
      await this.event(m, inquiry.id, null, `offer_${status}`, { version });
      return { status };
    });
  }

  async confirm(inquiryId: string, actor: string, dto: AssistedConfirmationDto) {
    const result = await this.transaction(async (m) => {
      const inquiry = await this.lockInquiry(m, inquiryId);
      const row = await this.reservation(m, inquiryId);
      if (!row || row.version !== dto.version) throw new ConflictException('This offer was revised. Refresh before confirming.');
      if (['confirmed','completed'].includes(row.status)) return { reference: row.reference, status: row.status, deliveries: [] as string[] };
      if (row.status !== 'accepted' || inquiry.state !== 'OFFER_SENT' || Date.parse(String(row.expires_at)) <= Date.now()) {
        throw new ConflictException('An accepted and unexpired offer is required.');
      }
      requireStayDates(row.check_in, row.check_out);
      const external = required(dto.externalConfirmation, 'Written operator confirmation or external reference', 5);
      const deposit = row.deposit_paise > 0 ? required(dto.depositEvidence, 'Verified deposit evidence') : null;
      await this.listingLock(m, row.listing_id);
      await m.query("UPDATE assisted_reservations SET status='confirmed',confirmed_at=now(),external_confirmation=$2,deposit_evidence=$3,updated_at=now() WHERE id=$1", [row.id, external, deposit]);
      await m.query("UPDATE inquiries SET state='CLOSED' WHERE id=$1", [inquiryId]);
      await this.event(m, inquiryId, actor, 'assisted_confirmed', { version: row.version, reference: row.reference, availabilityVerified: true });
      const message = `Reservation ${row.reference} is confirmed for ${row.check_in} to ${row.check_out}. Payment is made directly to the operator.`;
      const deliveries = await this.queueNotices(m, inquiry, row, actor, 'confirmation', message);
      return { reference: row.reference, status: 'confirmed', deliveries };
    });
    await this.deliverAfterCommit(result.deliveries);
    return { reference: result.reference, status: result.status };
  }

  async lifecycle(inquiryId: string, actor: string, dto: AssistedLifecycleDto) {
    const result = await this.transaction(async (m) => {
      const inquiry = await this.lockInquiry(m, inquiryId);
      const row = await this.reservation(m, inquiryId);
      if (!row) throw new NotFoundException('Reservation not found.');
      const evidence = required(dto.evidence, 'Evidence');
      if (dto.action === 'cancel') await this.listingLock(m, row.listing_id);
      const [saved] = await m.query(
        `WITH changed AS (UPDATE assisted_reservations SET
          status=CASE $2 WHEN 'cancel' THEN 'cancelled' WHEN 'complete' THEN 'completed' ELSE status END,
          completed_at=CASE WHEN $2='complete' THEN now() ELSE completed_at END,
          completion_evidence=CASE WHEN $2='complete' THEN $3 ELSE completion_evidence END,
          invoiced_at=CASE WHEN $2='invoice' THEN now() ELSE invoiced_at END,
          invoice_reference=CASE WHEN $2='invoice' THEN $3 ELSE invoice_reference END,
          paid_at=CASE WHEN $2='paid' THEN now() ELSE paid_at END,
          payment_reference=CASE WHEN $2='paid' THEN $3 ELSE payment_reference END, updated_at=now()
        WHERE id=$1 AND (
          ($2='cancel' AND status IN ('offered','accepted','confirmed'))
          OR ($2='complete' AND status='confirmed' AND check_out <= (now() AT TIME ZONE 'Asia/Kolkata')::date)
          OR ($2='invoice' AND status='completed' AND invoiced_at IS NULL)
          OR ($2='paid' AND status='completed' AND invoiced_at IS NOT NULL AND paid_at IS NULL)
        ) RETURNING id,status,commission_due_paise,invoiced_at,paid_at) SELECT * FROM changed`, [row.id, dto.action, evidence],
      );
      if (!saved) throw new ConflictException('This action is unavailable for the current reservation state or checkout date.');
      await this.event(m, inquiryId, actor, `assisted_${dto.action}`, { evidence });
      if (dto.action !== 'cancel') return { saved, deliveries: [] as string[] };
      await m.query("UPDATE inquiries SET state='CLOSED' WHERE id=$1", [inquiryId]);
      const deliveries = await this.queueNotices(m, inquiry, row, actor, 'closure',
        row.status === 'confirmed' ? `Reservation ${row.reference} was cancelled. Contact support for assistance.` :
          'This offer is closed. Contact support for help finding another stay.');
      return { saved, deliveries };
    });
    await this.deliverAfterCommit(result.deliveries);
    return result.saved;
  }

  private async deliverAfterCommit(ids: string[]) {
    const results = await Promise.allSettled(ids.map((id) => this.sendEmail(id)));
    results.forEach((result, index) => {
      if (result.status === 'rejected') this.logger.warn(`Assisted delivery ${ids[index]} could not be processed; retry from the enquiry.`);
    });
  }

  private async queueNotices(m: EntityManager, inquiry: Inquiry, row: Reservation, actor: string, purpose: string, message: string) {
    const recipients = [
      { role: 'guest', email: inquiry.consent_contact ? inquiry.guest_email : null, phone: inquiry.consent_contact ? inquiry.guest_phone : null },
      { role: 'operator', email: row.operator_email, phone: row.operator_contact },
    ];
    const emails: string[] = [];
    for (const target of recipients) {
      for (const [channel, recipient] of [['email', target.email], ['whatsapp', target.phone]]) {
        if (!recipient) continue;
        const [delivery] = await m.query(
          `INSERT INTO assisted_deliveries
           (inquiry_id,reservation_id,recipient_role,recipient,channel,purpose,version,message,status,actor_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft',$9) ON CONFLICT DO NOTHING RETURNING id`,
          [inquiry.id,row.id,target.role,recipient,channel,purpose,row.version,message,actor],
        );
        if (channel === 'email' && delivery) emails.push(delivery.id);
      }
    }
    return emails;
  }

  async shareOffer(inquiryId: string, actor: string, channel: 'email' | 'whatsapp') {
    const ids = await this.transaction(async (m) => {
      const inquiry = await this.lockInquiry(m, inquiryId);
      const row = await this.reservation(m, inquiryId);
      if (!row || !inquiry.consent_contact || inquiry.state !== 'OFFER_SENT' || !['offered','accepted'].includes(row.status) || Date.parse(String(row.expires_at)) <= Date.now()) {
        throw new ConflictException('There is no current offer to share.');
      }
      const recipient = channel === 'email' ? inquiry.guest_email : inquiry.guest_phone;
      if (!recipient) throw new BadRequestException('No guest contact is saved for this channel.');
      const [delivery] = await m.query(
        `INSERT INTO assisted_deliveries
         (inquiry_id,reservation_id,recipient_role,recipient,channel,purpose,version,message,status,actor_id)
         VALUES ($1,$2,'guest',$3,$4,'offer',$5,$6,'draft',$7) ON CONFLICT DO NOTHING RETURNING id`,
        [inquiryId,row.id,recipient,channel,row.version,`Review your written stay offer: ${this.link(row)}`,actor],
      );
      return channel === 'email' && delivery ? [delivery.id as string] : [];
    });
    await Promise.all(ids.map((id) => this.sendEmail(id)));
    return this.getStaff(inquiryId);
  }

  async outreach(inquiryId: string, actor: string, dto: AssistedOutreachDto) {
    const inquiry = await this.locklessInquiry(inquiryId);
    const row = await this.reservation(this.db, inquiryId);
    if (dto.recipientRole === 'guest' && !inquiry.consent_contact) throw new ConflictException('Guest contact consent is required.');
    const email = dto.channel === 'email';
    const recipient = dto.recipientRole === 'guest'
      ? (email ? inquiry.guest_email : inquiry.guest_phone)
      : (email ? row?.operator_email : row?.operator_contact) ?? dto.recipient?.trim();
    if (!recipient || !(email ? emailPattern : phonePattern).test(recipient)) throw new BadRequestException('Enter a valid recipient for this channel.');
    const [delivery] = await this.db.query(
      `INSERT INTO assisted_deliveries (inquiry_id,recipient_role,recipient,channel,purpose,message,status,actor_id)
       VALUES ($1,$2,$3,$4,'outreach',$5,'draft',$6) RETURNING id`,
      [inquiryId,dto.recipientRole,recipient,dto.channel,required(dto.message,'Message'),actor],
    );
    if (email) await this.sendEmail(delivery.id);
    return this.getStaff(inquiryId);
  }

  private async locklessInquiry(id: string): Promise<Inquiry> {
    const [row] = await this.db.query('SELECT id,guest_email,guest_phone,consent_contact FROM inquiries WHERE id=$1', [id]);
    if (!row) throw new NotFoundException('Enquiry not found.');
    return row;
  }

  async retry(inquiryId: string, id: string) {
    const [row] = await this.db.query("SELECT id FROM assisted_deliveries WHERE id=$1 AND inquiry_id=$2 AND channel='email'", [id,inquiryId]);
    if (!row) throw new NotFoundException('Email attempt not found.');
    await this.sendEmail(id);
    return this.getStaff(inquiryId);
  }

  async outcome(inquiryId: string, id: string, actor: string, dto: AssistedDeliveryOutcomeDto) {
    await this.transaction(async (m) => {
      const rows = await m.query(
        `WITH changed AS (UPDATE assisted_deliveries SET status=$3,error=CASE WHEN $3='failed' THEN $4 ELSE NULL END,updated_at=now()
         WHERE id=$1 AND inquiry_id=$2 AND channel<>'email' AND status IN ('draft','submitted','failed')
           AND ($3<>'confirmed' OR status='submitted') RETURNING id) SELECT * FROM changed`,
        [id,inquiryId,dto.status,required(dto.evidence,'Outcome evidence')],
      );
      if (!rows.length) throw new ConflictException('This delivery outcome cannot be recorded yet.');
      await this.event(m, inquiryId, actor, 'outreach_outcome', { deliveryId: id, status: dto.status, evidence: dto.evidence });
    });
    return this.getStaff(inquiryId);
  }

  private async sendEmail(id: string) {
    const [delivery] = await this.db.query(
      `WITH changed AS (UPDATE assisted_deliveries d SET status='sending',attempts=attempts+1,updated_at=now()
        WHERE id=$1 AND channel='email'
          AND (status IN ('draft','failed') OR (status='sending' AND updated_at < now()-interval '5 minutes'))
          AND (purpose<>'offer' OR EXISTS (
            SELECT 1 FROM assisted_reservations a WHERE a.id=d.reservation_id AND a.version=d.version
             AND a.status IN ('offered','accepted') AND a.expires_at>now()
          )) RETURNING d.*) SELECT * FROM changed`, [id],
    ) as Delivery[];
    if (!delivery) return;
    const result = await this.notifications.sendEmailOnce(delivery.recipient, 'assisted.reservation_update', {
      message: delivery.purpose === 'offer' ? 'Review the written terms and accept before the offer expires.' : delivery.message,
      purpose: delivery.purpose,
      offerLink: delivery.purpose === 'offer' ? delivery.message.slice('Review your written stay offer: '.length) : undefined,
    }, `assisted-${id}`).catch(() => ({ ok: false, error: 'Email provider unavailable.', providerId: undefined }));
    const status = result.ok ? 'submitted' : 'failed';
    await this.db.transaction(async (m) => {
      const rows = await m.query(
        `WITH changed AS (UPDATE assisted_deliveries SET status=$2,error=$3,provider_id=$4,updated_at=now()
         WHERE id=$1 AND attempts=$5 RETURNING id) SELECT * FROM changed`,
        [id,status,result.ok ? null : (result.error ?? 'Email provider is not configured.').slice(0,1000),result.providerId ?? null,delivery.attempts],
      );
      if (rows.length) await this.event(m, delivery.inquiry_id, null, 'assisted_email_attempt', { deliveryId: id, attempt: delivery.attempts, status });
    });
  }

  async forHost(userId: string) {
    return this.db.query(
      `SELECT a.reference,a.status,a.check_in::text,a.check_out::text,a.accommodation_paise,
              l.draft_data #>> '{property_details,title}' AS property_name
       FROM assisted_reservations a JOIN listings l ON l.id=a.listing_id
       WHERE l.host_id=$1 AND NOT l.is_discovered AND a.status IN ('confirmed','completed')
       ORDER BY a.check_in DESC`, [userId],
    );
  }
}
