import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Ride } from './ride.entity';
import { RideService } from './ride.service';
import { RideController } from './ride.controller';
import { AllocationModule } from '../allocation/allocation.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Ride]),
    forwardRef(() => AllocationModule),
  ],
  controllers: [RideController],
  providers: [RideService],
  exports: [RideService],
})
export class RideModule {}
