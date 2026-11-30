import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { AuthModule } from '../auth/auth.module';
import { LessonsModule } from '../lessons/lessons.module';
import { MaterialsModule } from '../materials/materials.module';
import { StorageModule } from '../storage/storage.module';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { FileExtractionService } from './file-extraction.service';
import { PdfSlidesService } from './pdf-slides.service';
import { LLM_PROVIDER } from './providers/llm-provider.interface';
import { createLlmProvider } from './providers/select-provider';

/**
 * AI assistant module — Socratic chat (SSE) and AI workbook generation.
 *
 * - `AuthModule` is imported so the controller's `JwtAuthGuard` / `RolesGuard`
 *   resolve their JWT strategy providers.
 * - `LessonsModule` is imported for `BlocksService`, used to persist
 *   AI-generated blocks.
 * - `StorageModule` is imported for `StorageService.getObjectBuffer`, used by
 *   `POST /lessons/:id/blocks/generate-from-file` to read back an
 *   already-uploaded material before extracting its text.
 * - `MaterialsModule` is imported for `MaterialsService.assertMaterialInOrg`,
 *   the org-scoping check that endpoint runs before reading any file bytes.
 * - The active LLM vendor is chosen here by binding `LLM_PROVIDER` (see
 *   `providers/select-provider.ts`): env LLM_PROVIDER = claude | groq | mock;
 *   unset → Claude if ANTHROPIC_API_KEY, else Groq if GROQ_API_KEY, else the
 *   offline mock. Speech-to-text: ElevenLabs if ELEVENLABS_API_KEY, else
 *   Groq Whisper. Nothing else depends on a concrete SDK (CLAUDE.md rule #5).
 */
@Module({
  imports: [AuthModule, LessonsModule, MaterialsModule, StorageModule],
  controllers: [AiController],
  providers: [
    AiService,
    FileExtractionService,
    PdfSlidesService,
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => createLlmProvider(config),
    },
  ],
  // LLM_PROVIDER is exported for the lesson-analysis module (transcription
  // + report), which must go through the same vendor abstraction.
  exports: [AiService, LLM_PROVIDER],
})
export class AiModule {}
