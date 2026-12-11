import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  IsUrl,
} from 'class-validator';

export const MAX_STORY_MEDIA = 8;

export class CreateStoryDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  body: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  town: string;

  @IsOptional()
  @IsUUID()
  listingId?: string;

  @IsOptional()
  @IsUUID()
  eventId?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_STORY_MEDIA)
  @IsUrl({ protocols: ['https', 'http'], require_protocol: true, require_tld: false }, { each: true })
  mediaUrls?: string[];

  // No default: the author must state a choice, an omitted value is rejected.
  @IsBoolean()
  marketingConsent: boolean;
}
