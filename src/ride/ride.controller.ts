import { Controller, Post, Get, Param, Body, Inject, forwardRef, ParseUUIDPipe } from '@nestjs/common';
import { RideService } from './ride.service';
import { AllocationService } from '../allocation/allocation.service';
import { CreateRideDto } from './dto/create-ride.dto';
import { AcceptRideDto } from './dto/accept-ride.dto';

@Controller('rides')
export class RideController {
  constructor(
    private readonly rideService: RideService,
    @Inject(forwardRef(() => AllocationService))
    private readonly allocationService: AllocationService,
  ) {}

  @Post()
  async createRide(@Body() dto: CreateRideDto) {
    const ride = await this.rideService.createRide(dto.riderId);
    await this.allocationService.startAllocation(ride.id, dto.riderId, dto.lat, dto.lng);
    return ride;
  }

  @Post(':id/accept')
  acceptRide(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AcceptRideDto) {
    return this.allocationService.acceptRide(id, dto.driverId);
  }

  @Get(':id')
  getRide(@Param('id', ParseUUIDPipe) id: string) {
    return this.rideService.getById(id);
  }
}
