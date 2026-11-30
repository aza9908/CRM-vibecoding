import { Module } from '@nestjs/common';

import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { LessonsModule } from '../lessons/lessons.module';
import { SessionsModule } from '../sessions/sessions.module';
import { RecordingsModule } from '../recordings/recordings.module';
import { AnalysisController } from './analysis.controller';
import { AnalysisService } from './analysis.service';
import { AudioExtractorService } from './audio-extractor.service';

/**
 * «ИИ-разбор урока»: audio intake for recorded lessons and the background job
 * that transcribes them and writes the AI review.
 *
 *  - AiModule provides the bound `LLM_PROVIDER` (transcription + completion go
 *    through the vendor abstraction — CLAUDE.md hard rule #5).
 *  - SessionsModule / LessonsModule provide the org-scoping assertions.
 *  - AuthModule provides the guards' JWT strategy.
 *  - RecordingsModule: finished call recordings of a session (audio fallback,
 *    «Сформировать протокол» after the lesson).
 *  - SessionEventsModule (global): persisted live signals for the protocol.
 */
@Module({
  imports: [AuthModule, AiModule, SessionsModule, LessonsModule, RecordingsModule],
  controllers: [AnalysisController],
  providers: [AnalysisService, AudioExtractorService],
})
export class AnalysisModule {}
