import { Global, Logger, Module, OnModuleInit } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { dataSourceOptions } from './data-source';
import { ALL_ENTITIES } from './entities';
import { seedCatalog } from './seed';

@Global()
@Module({
  imports: [TypeOrmModule.forRootAsync({ useFactory: () => dataSourceOptions() }), TypeOrmModule.forFeature(ALL_ENTITIES)],
  exports: [TypeOrmModule],
})
export class DatabaseModule implements OnModuleInit {
  private readonly log = new Logger('Database');
  constructor(private readonly ds: DataSource) {}

  async onModuleInit() {
    const { restaurants, dishes } = await seedCatalog(this.ds);
    this.log.log(`Catalogue seeded: ${restaurants} restaurants, ${dishes} dishes`);
  }
}
