import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Ride, RideStatus } from './ride.entity';

@Injectable()
export class RideService {
  constructor(
    @InjectRepository(Ride)
    private readonly rideRepo: Repository<Ride>,
  ) {}

  async createRide(riderId: string): Promise<Ride> {
    const ride = this.rideRepo.create({ riderId, status: RideStatus.REQUESTED });
    return this.rideRepo.save(ride);
  }

  async updateStatus(rideId: string, status: RideStatus): Promise<Ride> {
    const ride = await this.getById(rideId);
    ride.status = status;
    return this.rideRepo.save(ride);
  }

  async assignDriver(rideId: string, driverId: string): Promise<Ride> {
    const ride = await this.getById(rideId);
    ride.assignedDriverId = driverId;
    ride.status = RideStatus.ASSIGNED;
    return this.rideRepo.save(ride);
  }

  async incrementRetryCount(rideId: string): Promise<Ride> {
    const ride = await this.getById(rideId);
    ride.retryCount += 1;
    return this.rideRepo.save(ride);
  }

  async getById(rideId: string): Promise<Ride> {
    const ride = await this.rideRepo.findOne({ where: { id: rideId } });
    if (!ride) {
      throw new NotFoundException(`Ride ${rideId} not found`);
    }
    return ride;
  }
}
