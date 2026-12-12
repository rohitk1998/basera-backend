import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BookingEntity, UserEntity } from '../entities';
import {
  SocialAccessService,
  SOCIAL_ELIGIBLE_BOOKING_STATUSES,
  applyInProgressWindow,
} from './social-access.service';
import { toFirstName, isUuid } from './social-name.util';
import type {
  GuestCardDto,
  GuestProfileDto,
  ListingSummaryDto,
} from './dto/guest-profile.dto';
import type { UpdateGuestProfileDto } from './dto/update-guest-profile.dto';

const GUESTS_LIST_LIMIT = 100;

@Injectable()
export class GuestProfileService {
  constructor(
    @InjectRepository(UserEntity)
    private readonly usersRepo: Repository<UserEntity>,
    @InjectRepository(BookingEntity)
    private readonly bookingsRepo: Repository<BookingEntity>,
    private readonly access: SocialAccessService,
  ) {}

  async getProfile(userId: string): Promise<GuestProfileDto> {
    const row = await this.usersRepo.findOne({
      where: { id: userId },
      select: {
        guest_profile_visible: true,
        guest_profile_headline: true,
        guest_profile_home_country: true,
        guest_profile_work_status: true,
      },
    });
    return toProfileDto(row);
  }

  async updateProfile(
    userId: string,
    dto: UpdateGuestProfileDto,
  ): Promise<GuestProfileDto> {
    const values = {
      guest_profile_visible: dto.visible,
      guest_profile_headline: dto.headline ?? null,
      guest_profile_home_country: dto.homeCountry ?? null,
      guest_profile_work_status: dto.workStatus ?? null,
      guest_profile_updated_at: new Date(),
    };
    await this.usersRepo.update(userId, values);
    return toProfileDto(values);
  }

  /** Public: a bare count of opted-in guests with a stay at the listing. No identities. */
  async getListingSummary(listingId: string): Promise<ListingSummaryDto> {
    if (!isUuid(listingId)) return { guestsHereCount: 0 };
    const guestsHereCount = await this.usersRepo
      .createQueryBuilder('p')
      .where('p.guest_profile_visible = true')
      .andWhere((qb) => {
        const subQb = qb
          .subQuery()
          .select('1')
          .from(BookingEntity, 'b')
          .where('b.guest_id = p.id AND b.listing_id = :listingId')
          .andWhere('b.status IN (:...statuses)');
        const sub = applyInProgressWindow(subQb, 'b').getQuery();
        return `EXISTS ${sub}`;
      })
      .setParameters({ listingId, statuses: SOCIAL_ELIGIBLE_BOOKING_STATUSES })
      .getCount();
    return { guestsHereCount };
  }

  /** Guests-only list of opted-in guests. First name plus optional profile fields; nothing else. */
  async listGuests(
    requesterId: string,
    listingId: string,
  ): Promise<{ count: number; guests: GuestCardDto[] }> {
    await this.access.assertGuestOfListing(requesterId, listingId);
    const ids = await this.access.listEligibleGuestIds(listingId, requesterId);
    if (ids.length === 0) return { count: 0, guests: [] };

    const users = await this.usersRepo
      .createQueryBuilder('p')
      .select([
        'p.id',
        'p.full_name',
        'p.avatar_url',
        'p.guest_profile_headline',
        'p.guest_profile_home_country',
        'p.guest_profile_work_status',
      ])
      .where('p.id IN (:...ids) AND p.guest_profile_visible = true', { ids })
      .orderBy('p.guest_profile_updated_at', 'DESC')
      .limit(GUESTS_LIST_LIMIT)
      .getMany();

    const guests = users.map((user): GuestCardDto => ({
      userId: user.id,
      firstName: toFirstName(user.full_name),
      avatarUrl: user.avatar_url ?? null,
      headline: user.guest_profile_headline ?? null,
      homeCountry: user.guest_profile_home_country ?? null,
      workStatus: user.guest_profile_work_status ?? null,
    }));
    return { count: guests.length, guests };
  }
}

function toProfileDto(
  row: Pick<
    UserEntity,
    'guest_profile_visible' | 'guest_profile_headline' | 'guest_profile_home_country' | 'guest_profile_work_status'
  > | null,
): GuestProfileDto {
  return {
    visible: row?.guest_profile_visible ?? false,
    headline: row?.guest_profile_headline ?? null,
    homeCountry: row?.guest_profile_home_country ?? null,
    workStatus: row?.guest_profile_work_status ?? null,
  };
}
