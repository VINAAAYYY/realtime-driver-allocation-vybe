import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { AllocationService } from './allocation.service';

@Processor('allocation-timeout')
export class AllocationConsumer extends WorkerHost {
  constructor(private readonly allocationService: AllocationService) {
    super();
  }

  async process(job: Job<{ rideId: string; retryCount: number; riderId: string; lat: number; lng: number }>) {
    const { rideId, retryCount, riderId, lat, lng } = job.data;
    await this.allocationService.handleTimeout(rideId, retryCount, riderId, lat, lng);
  }
}
