import {
  WebSocketGateway,
  WebSocketServer,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Inject } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import Redis from 'ioredis';
import { DriverService } from '../driver/driver.service';
import { REDIS_CLIENT } from '../redis/redis.module';

@WebSocketGateway({ namespace: '/notify' })
export class NotifyGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  constructor(
    private readonly driverService: DriverService,
    @Inject(REDIS_CLIENT)
    private readonly redis: Redis,
  ) {}

  async handleConnection(client: Socket) {
    const driverId = client.handshake.auth?.driverId as string;
    if (driverId) {
      await this.driverService.setSocketId(driverId, client.id);
    }
  }

  async handleDisconnect(client: Socket) {
    const driverId = client.handshake.auth?.driverId as string;
    if (driverId) {
      await this.driverService.setSocketId(driverId, null);
    }
  }

  @SubscribeMessage('driver:join-rider-room')
  handleJoinRiderRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { riderId: string },
  ) {
    client.join(`rider:${data.riderId}`);
  }

  emitToDriver(socketId: string, event: string, data: any) {
    this.server.to(socketId).emit(event, data);
  }

  emitToRider(riderId: string, event: string, data: any) {
    this.server.to(`rider:${riderId}`).emit(event, data);
  }

  async emitToNotifiedDrivers(rideId: string, event: string, data: any) {
    const driverIds = await this.redis.smembers(`ride:${rideId}:notified`);
    for (const driverId of driverIds) {
      const driver = await this.driverService.findById(driverId).catch(() => null);
      if (driver?.socketId) {
        this.server.to(driver.socketId).emit(event, data);
      }
    }
  }
}
