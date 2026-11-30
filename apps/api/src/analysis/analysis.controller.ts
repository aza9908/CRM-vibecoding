import {
  BadRequestException,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ANALYSIS_AUDIO_PIECE_MAX_BYTES,
  finishAnalysisSchema,
  generateProtocolSchema,
  uploadAnalysisAudioSchema,
  type AuthUserPayload,
  type FinishAnalysisDto,
  type GenerateProtocolDto,
  type UploadAnalysisAudioDto,
} from '@lms/shared';
import { ZodBody } from '../common/zod-body.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { AnalysisService } from './analysis.service';

/**
 * «ИИ-разбор урока» — REST surface.
 *
 * Staff only (`aud=user` JWT + role), and every call is scoped to the
 * caller's organisation inside AnalysisService: a session or lesson of
 * another organisation answers 403/404 like the neighbouring endpoints, and a
 * participant token never gets here (JwtAuthGuard accepts user tokens only).
 */
@Controller()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('teacher', 'methodist', 'admin')
export class AnalysisController {
  constructor(private readonly analysis: AnalysisService) {}

  /**
   * POST /sessions/:id/analysis/audio — one piece of the recording's audio
   * (multipart: `file` + `recordingId` + `seq`). Sent in order while the
   * lesson is being recorded, so no single request is large.
   */
  @Post('sessions/:id/analysis/audio')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: ANALYSIS_AUDIO_PIECE_MAX_BYTES },
    }),
  )
  uploadAudio(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @ZodBody(uploadAnalysisAudioSchema) body: UploadAnalysisAudioDto,
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('file_required');
    return this.analysis.appendAudio(user.orgId, id, body.recordingId, body.seq, file.buffer);
  }

  /** POST /sessions/:id/analysis/finish — recording stopped: start the analysis. */
  @Post('sessions/:id/analysis/finish')
  finish(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(finishAnalysisSchema) dto: FinishAnalysisDto,
  ) {
    return this.analysis.finish(user.orgId, id, dto);
  }

  /**
   * GET /sessions/:id/analysis — `{ analysis, recordingAvailable }`: the
   * session's latest analysis (or null) and whether a server call recording
   * exists for «Сформировать протокол».
   */
  @Get('sessions/:id/analysis')
  latest(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.analysis.latestForSession(user.orgId, id);
  }

  /**
   * POST /sessions/:id/analysis/protocol — «Сформировать протокол» after the
   * lesson from the server's call recording. One job per session (a running
   * one is returned), rate-limited, org-scoped.
   */
  @Post('sessions/:id/analysis/protocol')
  generateProtocol(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(generateProtocolSchema) dto: GenerateProtocolDto,
  ) {
    return this.analysis.generateFromRecording(user.orgId, user.sub, id, dto.locale);
  }

  /** GET /analyses/overview — every recorded lesson with its protocol and «Норма контроля» state. */
  @Get('analyses/overview')
  overview(@CurrentUser() user: AuthUserPayload) {
    return this.analysis.overview(user.orgId);
  }

  /** POST /sessions/:id/analysis/quality — run (or re-run) the quality agent on the protocol. */
  @Post('sessions/:id/analysis/quality')
  runQuality(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.analysis.runQuality(user.orgId, id);
  }

  /** GET /analyses — every AI protocol of the organisation, newest first (no transcripts). */
  @Get('analyses')
  listAll(@CurrentUser() user: AuthUserPayload) {
    return this.analysis.listForOrg(user.orgId);
  }

  /** GET /lessons/:id/analyses — every analysis of a lesson, newest first. */
  @Get('lessons/:id/analyses')
  list(
    @CurrentUser() user: AuthUserPayload,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.analysis.listForLesson(user.orgId, id);
  }
}
