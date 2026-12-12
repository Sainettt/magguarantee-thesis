import { Module } from '@nestjs/common';

import { CarriersModule } from '../carriers/carriers.module';
import { DataFillModeModule } from '../data-fill-mode/data-fill-mode.module';
import { StorageModule } from '../storage/storage.module';
import { TrailerTypesModule } from '../trailer-types/trailer-types.module';
import { TrailerAttachmentsRepository } from './trailer-attachments.repository';
import { TrailerCarrierFieldsController } from './trailer-carrier-fields.controller';
import { TrailersController } from './trailers.controller';
import { TrailersRepository } from './trailers.repository';
import { TrailersService } from './trailers.service';

@Module({
  imports: [CarriersModule, TrailerTypesModule, StorageModule, DataFillModeModule],
  // docs/38 — PATCH /carriers/:id/trailers/:trailerId/carrier-fields.
  controllers: [TrailersController, TrailerCarrierFieldsController],
  providers: [TrailersService, TrailersRepository, TrailerAttachmentsRepository],
  exports: [TrailersService, TrailersRepository],
})
export class TrailersModule {}
