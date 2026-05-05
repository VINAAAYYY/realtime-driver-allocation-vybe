import { Injectable, Inject, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import Redis from 'ioredis';
import { Driver } from './driver.entity';
import { REDIS_CLIENT } from '../redis/redis.module';

const GEO_KEY = 'drivers:locations';

@Injectable()
export class DriverService {
  constructor(
    @InjectRepository(Driver)
    private readonly driverRepo: Repository<Driver>,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
  ) {}

  async updateLocation(driverId: string, lat: number, lng: number): Promise<Driver> {
    const driver = await this.findById(driverId);
    driver.latitude = lat;
    driver.longitude = lng;
    await this.driverRepo.save(driver);
    await this.redis.geoadd(GEO_KEY, lng, lat, driverId);
    return driver;
  }

  async setAvailable(driverId: string, available: boolean): Promise<Driver> {
    const driver = await this.findById(driverId);
    driver.isAvailable = available;
    return this.driverRepo.save(driver);
  }

  async setSocketId(driverId: string, socketId: string | null): Promise<void> {
    await this.driverRepo.update(driverId, { socketId });
  }

  async findById(driverId: string): Promise<Driver> {
    const driver = await this.driverRepo.findOne({ where: { id: driverId } });
    if (!driver) {
      throw new NotFoundException(`Driver ${driverId} not found`);
    }
    return driver;
  }
}
