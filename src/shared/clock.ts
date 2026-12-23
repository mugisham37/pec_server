import { Injectable } from '@nestjs/common';
import { kigaliDate } from '../domain/dates.js';

/** The only source of "now". Tests: `.overrideProvider(Clock).useValue(Clock.at('2026-12-21T09:30:00+02:00'))`. */
@Injectable()
export class Clock {
  private source: () => Date = () => new Date();

  static at(instant: string | Date): Clock {
    const clock = new Clock();
    clock.source = () => new Date(instant);
    return clock;
  }

  now(): Date {
    return this.source();
  }
  /** Kigali calendar date, "2026-12-21". */
  today(): string {
    return kigaliDate(this.now());
  }
}
