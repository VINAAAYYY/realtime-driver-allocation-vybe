import { Module, forwardRef } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AllocationService } from './allocation.service';
import { AllocationConsumer } from './allocation.consumer';
import { RideModule } from '../ride/ride.module';
import { DriverModule } from '../driver/driver.module';
import { NotifyGateway } from '../notify/notify.gateway';

@Module({
  imports: [
    BullModule.registerQueue({ name: 'allocation-timeout' }),
    forwardRef(() => RideModule),
    DriverModule,
  ],
  providers: [AllocationService, AllocationConsumer, NotifyGateway],
  exports: [AllocationService],
})
export class AllocationModule {}
