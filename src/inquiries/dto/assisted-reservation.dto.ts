import { Equals, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CreateInquiryDto } from './create-inquiry.dto';

export class ManualInquiryDto extends CreateInquiryDto {
  @IsIn(['phone', 'whatsapp']) channel: 'phone' | 'whatsapp';
}

export class AssistedQuoteDto {
  @Equals(true) singleAccommodation: true;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) checkIn: string;
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) checkOut: string;
  @IsString() @MinLength(2) @MaxLength(160) operatorName: string;
  @Matches(/^\+[1-9]\d{7,14}$/) operatorContact: string;
  @IsOptional() @IsEmail() @MaxLength(160) operatorEmail?: string;
  @IsString() @MinLength(5) @MaxLength(4000) authorityEvidence: string;
  @IsString() @MinLength(5) @MaxLength(4000) operatorTermsEvidence: string;
  @IsString() @MinLength(5) @MaxLength(4000) commissionAgreementEvidence: string;
  @IsInt() @Min(1) @Max(100_000_000) accommodationPaise: number;
  @IsInt() @Min(0) @Max(100_000_000) depositPaise: number;
  @IsString() @MinLength(5) @MaxLength(4000) terms: string;
  @IsInt() @Min(1) @Max(168) validityHours: number;
  @IsInt() @Min(0) version: number;
}

export class AssistedConfirmationDto {
  @Equals(true) availabilityVerified: true;
  @IsInt() @Min(1) version: number;
  @IsString() @MinLength(5) @MaxLength(4000) externalConfirmation: string;
  @IsOptional() @IsString() @MaxLength(4000) depositEvidence?: string;
}

export class AssistedLifecycleDto {
  @IsIn(['cancel', 'complete', 'invoice', 'paid']) action: 'cancel' | 'complete' | 'invoice' | 'paid';
  @IsString() @MinLength(3) @MaxLength(4000) evidence: string;
}

export class AssistedOutreachDto {
  @IsIn(['guest', 'operator']) recipientRole: 'guest' | 'operator';
  @IsIn(['call', 'whatsapp', 'email']) channel: 'call' | 'whatsapp' | 'email';
  @IsString() @MinLength(3) @MaxLength(4000) message: string;
  @IsOptional() @IsString() @MaxLength(160) recipient?: string;
}

export class AssistedDeliveryOutcomeDto {
  @IsIn(['submitted', 'failed', 'confirmed']) status: 'submitted' | 'failed' | 'confirmed';
  @IsString() @MinLength(3) @MaxLength(1000) evidence: string;
}

export class AssistedDecisionDto {
  @IsIn(['accept', 'decline']) decision: 'accept' | 'decline';
}

export class AssistedShareOfferDto {
  @IsIn(['email', 'whatsapp']) channel: 'email' | 'whatsapp';
}
