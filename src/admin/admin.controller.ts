import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../auth/admin.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/types';
import { DisputeOfferDto } from '../bookings/dto/dispute-offer.dto';
import { AdminService } from './admin.service';
import { BadRequestException } from '@nestjs/common';
import { parseActivityRange } from './activity.util';
import { ResponseMessage } from '../common/decorators/response-message.decorator';

@Controller('api/admin')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Get('audits')
  getAudits() {
    return this.adminService.getAudits();
  }

  @Get('properties')
  getProperties(
    @Query('status') status?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const parsedPage = page ? Number.parseInt(page, 10) || 1 : 1;
    const parsedPageSize = pageSize ? Math.min(Number.parseInt(pageSize, 10) || 20, 100) : 20;
    return this.adminService.getProperties(status, q, parsedPage, parsedPageSize);
  }

  @Get('properties/:id/walkthrough-url')
  getWalkthroughVideoUrl(@Param('id') id: string) {
    return this.adminService.getWalkthroughVideoUrl(id);
  }

  @ResponseMessage((_r, req) => ({ live: 'Listing approved and published.', changes_needed: 'Changes requested from the host.', rejected: 'Listing rejected.', paused: 'Listing paused.', in_review: 'Listing moved back to review.' } as Record<string, string>)[req.body?.status] ?? (req.body?.markVisitPassed ? 'Site visit marked as passed.' : 'Listing updated.'))
  @Patch('properties/:id')
  reviewProperty(@Param('id') id: string, @CurrentUser() admin: AuthUser, @Body() body: unknown) {
    return this.adminService.reviewProperty(id, admin.userId, body);
  }

  @Get('activity')
  getActivity(@Query('range') range?: string) {
    const parsed = parseActivityRange(range ?? '7d');
    if (!parsed) throw new BadRequestException('range must be one of 7d, 30d, 90d, 1y');
    return this.adminService.getActivity(parsed);
  }

  @Get('stats')
  getStats() {
    return this.adminService.getStats();
  }

  @Get('users')
  getUsers(
    @Query('role') role?: string,
    @Query('q') q?: string,
    @Query('page') page?: string,
    @Query('pageSize') pageSize?: string,
  ) {
    const parsedPage = page ? Number.parseInt(page, 10) || 1 : 1;
    const parsedPageSize = pageSize ? Math.min(Number.parseInt(pageSize, 10) || 20, 100) : 20;
    return this.adminService.getUsers(role, q, parsedPage, parsedPageSize);
  }

  @Get('users/:id')
  getUserDetail(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.adminService.getUserDetail(id);
  }

  @ResponseMessage((_r, req) => (req.body?.isHost ? 'User is now a host.' : 'Host access removed from this user.'))
  @Patch('users/:id')
  setIsHost(@Param('id') id: string, @Body('isHost') isHost: unknown) {
    return this.adminService.setIsHost(id, isHost as boolean);
  }

  @Get('payments')
  getPayments(@Query('status') status?: string) {
    return this.adminService.getPayments(status);
  }

  @Get('disputes')
  getDisputes() {
    return this.adminService.getDisputes();
  }

  @Get('disputes/:bookingId')
  getDisputeCase(@Param('bookingId') bookingId: string) {
    return this.adminService.getDisputeCase(bookingId);
  }

  @ResponseMessage('Dispute resolved.')
  @Patch('disputes/:bookingId')
  resolveDispute(
    @Param('bookingId') bookingId: string,
    @CurrentUser() admin: AuthUser,
    @Body() dto: DisputeOfferDto,
  ) {
    return this.adminService.resolveDispute(bookingId, admin.userId, dto.amountToGuest, dto.message);
  }

  @ResponseMessage('Appeal decided.')
  @Patch('disputes/:bookingId/appeal')
  resolveAppeal(
    @Param('bookingId') bookingId: string,
    @CurrentUser() admin: AuthUser,
    @Body() dto: DisputeOfferDto,
  ) {
    return this.adminService.resolveAppeal(bookingId, admin.userId, dto.amountToGuest, dto.message);
  }

}
