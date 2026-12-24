import 'reflect-metadata';
import { DataSource, DataSourceOptions } from 'typeorm';
import { config } from '../config';
import { ALL_ENTITIES } from './entities';
import { Init1766300000000 } from './migrations/1766300000000-init';
import { OauthAndGroups1766600000000 } from './migrations/1766600000000-oauth-and-groups';

export function dataSourceOptions(url = config.databaseUrl): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : false,
    entities: ALL_ENTITIES,
    migrations: [Init1766300000000, OauthAndGroups1766600000000],
    migrationsRun: true,
    synchronize: false,
    logging: ['error'],
    extra: { max: 10 },
  };
}

export const AppDataSource = new DataSource(dataSourceOptions());
