import { Controller, Patch, Param, Body, ParseUUIDPipe } from '@nestjs/common';
import { DriverService } from './driver.service';
import { UpdateLocationDto } from './dto/update-location.dto';
import { UpdateAvailabilityDto } from './dto/update-availability.dto';

@Controller('drivers')
export class DriverController {
  constructor(private readonly driverService: DriverService) {}

  @Patch(':id/location')
  updateLocation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLocationDto) {
    return this.driverService.updateLocation(id, dto.lat, dto.lng);
  }

  @Patch(':id/availability')
  updateAvailability(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAvailabilityDto) {
    return this.driverService.setAvailable(id, dto.available);
  }
}
