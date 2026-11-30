import { Global, Module } from '@nestjs/common';
import { SessionEventsService } from './session-events.service';

/**
 * Light persistent log of live-session signals (see SessionEventsService).
 * Global: written by the realtime gateway, read by the lesson-analysis job.
 */
@Global()
@Module({
  providers: [SessionEventsService],
  exports: [SessionEventsService],
})
export class SessionEventsModule {}
