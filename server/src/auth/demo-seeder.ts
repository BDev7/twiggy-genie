import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserEntity } from '../database/entities';
import { AuthService } from './auth.service';

/** Public demo accounts for reviewers (listed in the README). Created once, never overwritten. */
export const DEMO_USERS = [
  { email: 'demo.veg@twiggy.app', name: 'Asha (veg, no peanuts)', diet: 'veg' as const, allergens: ['peanut'], city: 'Bengaluru', locality: 'Koramangala', budget: 500 },
  { email: 'demo.jain@twiggy.app', name: 'Rohan (Jain, gluten-free)', diet: 'jain' as const, allergens: ['gluten'], city: 'Mumbai', locality: 'Bandra', budget: 400 },
  { email: 'demo.nonveg@twiggy.app', name: 'Meera (non-veg, shellfish allergy)', diet: 'nonveg' as const, allergens: ['shellfish'], city: 'Hyderabad', locality: 'Banjara Hills', budget: null },
];

@Injectable()
export class DemoSeeder implements OnApplicationBootstrap {
  private readonly log = new Logger('DemoSeeder');
  constructor(
    private readonly auth: AuthService,
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
  ) {}

  async onApplicationBootstrap() {
    const password = process.env.DEMO_PASSWORD;
    if (!password) return;
    for (const d of DEMO_USERS) {
      if (await this.users.exist({ where: { email: d.email } })) continue;
      await this.auth.signup({ ...d, password, address_line: undefined });
      this.log.log(`Created demo user ${d.email}`);
    }
  }
}
