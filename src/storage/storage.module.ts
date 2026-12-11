import { Global, Module } from '@nestjs/common';
import { PublicMediaController, StorageController } from './storage.controller';
import { StorageService } from './storage.service';
import { AuthModule } from '../auth/auth.module';

@Global()
@Module({
  imports: [AuthModule],
  controllers: [StorageController, PublicMediaController],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
