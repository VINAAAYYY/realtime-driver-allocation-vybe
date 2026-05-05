import { IsString, IsNumber } from 'class-validator';

export class CreateRideDto {
  @IsString()
  riderId: string;

  @IsNumber()
  lat: number;

  @IsNumber()
  lng: number;
}
