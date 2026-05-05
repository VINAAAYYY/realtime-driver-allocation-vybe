import {
  Injectable,
  Inject,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  forwardRef,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { RideService } from '../ride/ride.service';
import { DriverService } from '../driver/driver.service';
import { NotifyGateway } from '../notify/notify.gateway';
import { RideStatus } from '../ride/ride.entity';
import { REDIS_CLIENT } from '../redis/redis.module';

const GEO_KEY = 'drivers:locations';
const SEARCH_RADIUS_KM = 5;
const BATCH_SIZE = 5;
const TIMEOUT_DELAY_MS = 30_000;
const NOTIFIED_TTL = 30;
const LOCK_TTL = 60;
const MAX_RETRIES = 2;

const LOCK_LUA = `
local key = KEYS[1]
local driver = ARGV[1]
local ttl = tonumber(ARGV[2])
if redis.call('SET', key, driver, 'NX', 'EX', ttl) then return 1 else return 0 end
`;

@Injectable()
export class AllocationService {
  constructor(
    @Inject(forwardRef(() => RideService))
    private readonly rideService: RideService,
    private readonly driverService: DriverService,
    private readonly notifyGateway: NotifyGateway,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
    @InjectQueue('allocation-timeout')
    private readonly timeoutQueue: Queue,
  ) {}

  async startAllocation(
    rideId: string,
    riderId: string,
    lat: number,
    lng: number,
  ): Promise<void> {
    await this.rideService.updateStatus(rideId, RideStatus.SEARCHING);

    const ride = await this.rideService.getById(rideId);
    const count = (ride.retryCount + 1) * BATCH_SIZE;

    const nearbyDriverIds: string[] = await this.redis.call(
      'GEORADIUS',
      GEO_KEY,
      lng,
      lat,
      SEARCH_RADIUS_KM,
      'km',
      'ASC',
      'COUNT',
      count,
    ) as string[];

    const alreadyNotified = await this.redis.smembers(`ride:${rideId}:notified`);
    const alreadyNotifiedSet = new Set(alreadyNotified);

    const candidates: string[] = [];
    for (const driverId of nearbyDriverIds) {
      if (alreadyNotifiedSet.has(driverId)) continue;
      const driver = await this.driverService.findById(driverId).catch(() => null);
      if (driver?.isAvailable) {
        candidates.push(driverId);
      }
      if (candidates.length >= BATCH_SIZE) break;
    }

    if (candidates.length > 0) {
      const pipeline = this.redis.pipeline();
      for (const driverId of candidates) {
        pipeline.sadd(`ride:${rideId}:notified`, driverId);
      }
      pipeline.expire(`ride:${rideId}:notified`, NOTIFIED_TTL);
      await pipeline.exec();

      for (const driverId of candidates) {
        const driver = await this.driverService.findById(driverId).catch(() => null);
        if (driver?.socketId) {
          this.notifyGateway.emitToDriver(driver.socketId, 'ride:request', {
            rideId,
            riderId,
          });
        }
      }
    }

    await this.timeoutQueue.add(
      'allocation-timeout',
      { rideId, retryCount: ride.retryCount, riderId, lat, lng },
      { delay: TIMEOUT_DELAY_MS },
    );
  }

  async acceptRide(rideId: string, driverId: string) {
    const ride = await this.rideService.getById(rideId);

    if (ride.status !== RideStatus.SEARCHING) {
      throw new NotFoundException(`Ride ${rideId} is not in SEARCHING state`);
    }

    const isNotified = await this.redis.sismember(`ride:${rideId}:notified`, driverId);
    if (!isNotified) {
      throw new ForbiddenException(`Driver ${driverId} was not notified for ride ${rideId}`);
    }

    const result = await this.redis.eval(
      LOCK_LUA,
      1,
      `ride:${rideId}:lock`,
      driverId,
      LOCK_TTL,
    );

    if (result === 0) {
      throw new ConflictException('Ride already assigned');
    }

    const assignedRide = await this.rideService.assignDriver(rideId, driverId);
    await this.driverService.setAvailable(driverId, false);

    this.notifyGateway.emitToRider(ride.riderId, 'ride:assigned', {
      rideId,
      driverId,
    });

    await this.notifyGateway.emitToNotifiedDrivers(rideId, 'ride:assigned', {
      rideId,
      winnerId: driverId,
    });

    return assignedRide;
  }

  async handleTimeout(
    rideId: string,
    retryCount: number,
    riderId: string,
    lat: number,
    lng: number,
  ): Promise<void> {
    const ride = await this.rideService.getById(rideId);

    if (ride.status === RideStatus.ASSIGNED) {
      return;
    }

    if (retryCount >= MAX_RETRIES) {
      await this.rideService.updateStatus(rideId, RideStatus.TIMEOUT);
      this.notifyGateway.emitToRider(riderId, 'ride:timeout', { rideId });
      return;
    }

    await this.rideService.incrementRetryCount(rideId);
    await this.startAllocation(rideId, riderId, lat, lng);
  }
}
