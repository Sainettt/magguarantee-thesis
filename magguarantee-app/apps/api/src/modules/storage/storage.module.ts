import { Module } from '@nestjs/common';

import { StorageService } from './storage.service';

/**
 * S3-compatible object storage module (MinIO in dev). Provides the generic
 * `StorageService` to any feature module that needs to persist file bytes —
 * the carrier / vehicle / trailer / driver document modules and the claim
 * attachments.
 */
@Module({
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
