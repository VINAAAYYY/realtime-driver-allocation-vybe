import { Entity, PrimaryGeneratedColumn, Column } from 'typeorm';

@Entity('drivers')
export class Driver {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column()
  name: string;

  @Column({ default: true })
  isAvailable: boolean;

  @Column('double precision', { default: 0 })
  latitude: number;

  @Column('double precision', { default: 0 })
  longitude: number;

  @Column({ nullable: true })
  socketId: string;
}
