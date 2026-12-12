import { Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AdminGuard } from '../auth/admin.guard';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/types';
import { AssistedReservationsService } from './assisted-reservations.service';
import { AssistedConfirmationDto, AssistedDecisionDto, AssistedDeliveryOutcomeDto, AssistedLifecycleDto, AssistedOutreachDto, AssistedQuoteDto, AssistedShareOfferDto } from './dto/assisted-reservation.dto';

@Controller('api/admin/inquiries/:inquiryId/assisted')
@UseGuards(AdminGuard)
export class AdminAssistedReservationsController {
  constructor(private readonly assisted: AssistedReservationsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  get(@Param('inquiryId', ParseUUIDPipe) id: string) { return this.assisted.getStaff(id); }

  @Post('quote')
  quote(@Param('inquiryId', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Body() dto: AssistedQuoteDto) {
    return this.assisted.quote(id, actor.userId, dto);
  }

  @Post('share-offer')
  share(@Param('inquiryId', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Body() dto: AssistedShareOfferDto) {
    return this.assisted.shareOffer(id, actor.userId, dto.channel);
  }

  @Post('confirm')
  confirm(@Param('inquiryId', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Body() dto: AssistedConfirmationDto) {
    return this.assisted.confirm(id, actor.userId, dto);
  }

  @Post('lifecycle')
  lifecycle(@Param('inquiryId', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Body() dto: AssistedLifecycleDto) {
    return this.assisted.lifecycle(id, actor.userId, dto);
  }

  @Post('outreach')
  outreach(@Param('inquiryId', ParseUUIDPipe) id: string, @CurrentUser() actor: AuthUser, @Body() dto: AssistedOutreachDto) {
    return this.assisted.outreach(id, actor.userId, dto);
  }

  @Post('deliveries/:id/retry')
  retry(@Param('inquiryId', ParseUUIDPipe) inquiry: string, @Param('id', ParseUUIDPipe) id: string) {
    return this.assisted.retry(inquiry, id);
  }

  @Post('deliveries/:id/outcome')
  outcome(@Param('inquiryId', ParseUUIDPipe) inquiry: string, @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() actor: AuthUser, @Body() dto: AssistedDeliveryOutcomeDto) {
    return this.assisted.outcome(inquiry, id, actor.userId, dto);
  }
}

@Controller('api/assisted-reservations')
@Throttle({ default: { ttl: 60_000, limit: 30 } })
export class GuestAssistedReservationsController {
  constructor(private readonly assisted: AssistedReservationsService) {}

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  get(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') token?: string) {
    return this.assisted.guestView(id, token);
  }

  @Post(':id/decision')
  decide(@Param('id', ParseUUIDPipe) id: string, @Headers('authorization') token: string | undefined, @Body() dto: AssistedDecisionDto) {
    return this.assisted.decide(id, token, dto.decision);
  }
}

@Controller('api/host/assisted-reservations')
@UseGuards(AuthGuard)
export class HostAssistedReservationsController {
  constructor(private readonly assisted: AssistedReservationsService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async get(@CurrentUser() actor: AuthUser) { return { reservations: await this.assisted.forHost(actor.userId) }; }
}
