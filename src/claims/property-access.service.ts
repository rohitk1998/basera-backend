import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ListingEntity } from '../entities';

@Injectable()
export class PropertyAccess {
  constructor(
    @InjectRepository(ListingEntity) private readonly listings: Repository<ListingEntity>,
  ) {}

  async canManage(userId: string, listingId: string): Promise<boolean> {
    if (!userId || !listingId) return false;
    const listing = await this.listings.findOne({
      where: { id: listingId },
      select: { host_id: true },
    });
    return listing?.host_id === userId;
  }
}
