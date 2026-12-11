import { Logger, UseGuards } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { createHash, randomUUID } from 'crypto';
import { Server, Socket } from 'socket.io';
import {
  WS_EVENTS,
  WS_NAMESPACE,
  type AuthUserPayload,
  type ChatMessagePayload,
  type ChatSendPayload,
  type ClientToServerEvents,
  type FocusSetPayload,
  type ParticipantPayload,
  PULSE_DURATION_MS,
  PULSE_QUESTION_MAX,
  PULSE_VALUES,
  pulseUnderstanding,
  type TimerStatePayload,
  type PulseAck,
  type PulseAnswerPayload,
  type PulseClosePayload,
  type PulseStartPayload,
  type PulseStatePayload,
  type PulseValue,
  type QaAskPayload,
  type QaQuestion,
  type QaStatusPayload,
  type QaVotePayload,
  type ResponseSavePayload,
  type RtcAck,
  type RtcCallEndPayload,
  type RtcRecordingPayload,
  type RtcConsumeAck,
  type RtcConsumePayload,
  type RtcConsumerLayersPayload,
  type RtcConsumerPausePayload,
  type RtcJoinAck,
  type RtcProduceAck,
  type RtcProducePayload,
  type RtcProducerClosePayload,
  type RtcProducerPausePayload,
  type RtcTransportConnectPayload,
  type RtcTransportCreateAck,
  type RtcTransportCreatePayload,
  type RtcTransportRestartIceAck,
  type RtcTransportRestartIcePayload,
  type RtcJoinPayload,
  type RtcLeavePayload,
  type RtcModeratePayload,
  type RtcPeer,
  type RtcReactionPayload,
  RTC_REACTION_LIMIT,
  isRtcReaction,
  RTC_DIAG_DETAIL_MAX,
  RTC_DIAG_LIMIT,
  isRtcDiagKind,
  type RtcDiagHintPayload,
  type RtcDiagIssue,
  type RtcDiagKind,
  type RtcDiagPayload,
  type RtcStatePayload,
  type ServerToClientEvents,
  type SessionJoinPayload,
} from '@lms/shared';
import { AuthService } from '../auth/auth.service';
import { Roles } from '../auth/decorators/roles.decorator';
import { WsRolesGuard } from '../auth/guards/ws-roles.guard';
import { SessionsService } from '../sessions/sessions.service';
import { ResponsesService } from '../responses/responses.service';
import { SessionEventsService } from '../session-events/session-events.service';
import {
  VIDEO_ROOM_MAX_PEERS,
  VideoRoomService,
  isRtcSource,
  sanitizeMedia,
} from './video-room.service';

type SocketIdentity = AuthUserPayload | ParticipantPayload;

interface LiveSocketData {
  identity?: SocketIdentity;
  /** Times (ms) of this socket's recent call reactions — rate limit. */
  reactionTimes?: number[];
  /** Times (ms) of this socket's recent `rtc:diag` reports — rate limit. */
  diagTimes?: number[];
  /** Times (ms) of this socket's recent `rtc:diag-hint` sends — rate limit. */
  hintTimes?: number[];
}

type LiveSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  LiveSocketData
>;

type LiveServer = Server<ClientToServerEvents, ServerToClientEvents>;

/** WebSocket flood guard: sustained events per second, bucket depth, and
 * how many dropped events before the connection is closed. */
/** How long a dropped connection keeps its place in the call. */
const PEER_AWAY_GRACE_MS = Number(process.env.RTC_PEER_AWAY_GRACE_MS ?? 90_000);
const WS_PER_SECOND = 40;
const WS_BURST = 300;
const WS_STRIKES_BEFORE_DISCONNECT = 500;

const room = (sessionId: string) => `session:${sessionId}`;
const teachersRoom = (sessionId: string) => `session:${sessionId}:teachers`;
const rtcRoom = (sessionId: string) => `session:${sessionId}:rtc`;

/** Teacher/Methodist/Admin have identical live-session permissions
 * (TZ_LMS_roles_promocodes.md §3.1). Only checked on non-participant
 * identities — callers must guard `isParticipant()` first. */
const isStaffRole = (role: AuthUserPayload['role']): boolean =>
  role === 'teacher' || role === 'methodist' || role === 'admin';

const CHAT_MAX_LEN = 500;
const QA_MAX_LEN = 300;
const QA_CAP = 100;
const CHAT_HISTORY_CAP = 100;
/** Most problems one sync may carry (= size of the allow-list). */
const RTC_DIAG_KINDS_MAX = 32;
/** A dropped connection becomes a «reconnecting» problem after this long. */
const DIAG_RECONNECT_AFTER_MS = 10_000;

/** One person's open technical problems («Помощник тренера»). */
interface DiagPeer {
  name: string;
  issues: Map<RtcDiagKind, { since: number; detail?: string }>;
}

/** One «Пульс класса» check — running, or the last closed one. */
interface PulseRun {
  id: string;
  sessionId: string;
  orgId: string | null;
  question: string;
  startedAt: number;
  endsAt: number;
  closed: boolean;
  /** Everyone who was asked: id → display name. */
  people: Map<string, string>;
  answers: Map<string, PulseValue>;
  timer: NodeJS.Timeout | null;
}

function isParticipant(id: SocketIdentity): id is ParticipantPayload {
  return id.aud === 'participant';
}

function parseCorsOrigin(): string | string[] | boolean {
  const raw = process.env.WEB_ORIGIN ?? '*';
  if (raw === '*') return true;
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length <= 1 ? (list[0] ?? true) : list;
}

/**
 * Realtime core for live sessions.
 *
 * Auth runs in Socket.IO middleware (before `connection`) so `session:join`
 * never races an empty `socket.data.identity` — that race was breaking focus,
 * chat, and answer sync in production.
 */
@WebSocketGateway({
  namespace: WS_NAMESPACE,
  cors: { origin: parseCorsOrigin(), credentials: true },
  transports: ['websocket', 'polling'],
})
export class SessionGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer() io!: LiveServer;

  private readonly logger = new Logger(SessionGateway.name);
  private readonly chatBySession = new Map<string, ChatMessagePayload[]>();
  private readonly chatRate = new Map<string, number[]>();
  /** Q&A queue per session — in-memory like the chat buffer. */
  private readonly qaBySession = new Map<string, QaQuestion[]>();
  /** «Пульс класса»: the running (or last closed) check per session. */
  private readonly pulseBySession = new Map<string, PulseRun>();
  private readonly pulseRate = new Map<string, number>();
  /** «Помощник тренера»: open problems per session, then per peer. In
   * memory (single API instance, like the Q&A queue). */
  private readonly diagBySession = new Map<string, Map<string, DiagPeer>>();
  /** `${sessionId}:${peerId}` → timer that marks a dropped peer «reconnecting». */
  private readonly diagAwayTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
    private readonly responses: ResponsesService,
    private readonly video: VideoRoomService,
    private readonly events: SessionEventsService,
  ) {}

  /** «Протокол урока»: a technical problem opened / closed (persisted, see SessionEventsService). */
  private logDiag(sessionId: string, peerId: string, kind: RtcDiagKind, open: boolean): void {
    this.events.record(sessionId, open ? 'diag_open' : 'diag_resolve', peerId, { kind });
  }

  /**
   * Authenticate BEFORE the socket is fully connected. Fixes the race where
   * the client emits `session:join` on `connect` while handleConnection is
   * still verifying the JWT.
   */
  afterInit(server: LiveServer): void {
    server.use(async (socket, next) => {
      try {
        const token = this.extractToken(socket as LiveSocket);
        if (!token) {
          next(new Error('missing_token'));
          return;
        }
        const payload = await this.auth.verifySocketToken(token);
        (socket.data as LiveSocketData).identity = payload;
        next();
      } catch (err) {
        this.logger.debug(
          `WS auth failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        next(new Error('unauthorized'));
      }
    });
    this.video.onSpeakers = (sessionId, speakers) => {
      this.io?.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcSpeakers, { speakers });
    };
    this.video.onIdle = (sessionId) => this.endCall(sessionId);
    this.video.onReset = (sessionIds) => {
      for (const id of sessionIds) this.io?.to(rtcRoom(id)).emit(WS_EVENTS.rtcReset);
    };
    this.logger.log('Socket.IO /live middleware auth installed');
  }

  handleConnection(socket: LiveSocket): void {
    // Per-connection flood guard: a token bucket of events. Joining a call
    // sends a burst of signalling, so the bucket is deep; a script that keeps
    // firing events is cut off instead of loading the server.
    let tokens = WS_BURST;
    let last = Date.now();
    let strikes = 0;
    socket.use((_packet, next) => {
      const now = Date.now();
      tokens = Math.min(WS_BURST, tokens + ((now - last) / 1000) * WS_PER_SECOND);
      last = now;
      if (tokens >= 1) {
        tokens -= 1;
        next();
        return;
      }
      strikes += 1;
      if (strikes === 1) this.logger.warn(`WS flood from ${socket.id}: events dropped`);
      if (strikes > WS_STRIKES_BEFORE_DISCONNECT) {
        this.logger.warn(`WS flood from ${socket.id}: disconnected`);
        socket.disconnect(true);
      }
    });
    const id = socket.data.identity;
    this.logger.debug(
      `WS connected ${socket.id} aud=${id?.aud ?? '?'} sub=${id?.sub ?? '?'}`,
    );
  }

  handleDisconnect(socket: LiveSocket): void {
    // A dropped connection (reload, Wi-Fi blip) is not a departure: the
    // person keeps their place in the call while they reconnect.
    const sub = socket.data.identity?.sub;
    this.leaveVideo(socket, { away: !(sub && this.removedSubs.has(sub)) });
  }

  /** Participants the teacher removed: their disconnect is a real departure. */
  private readonly removedSubs = new Set<string>();

  /**
   * People whose connection dropped during a running call, by session, then
   * peerId. They stay in everyone's call (marked «reconnecting») for
   * PEER_AWAY_GRACE_MS; coming back replaces the entry, otherwise they are
   * reported as left when the time is up.
   */
  private readonly awayPeers = new Map<
    string,
    Map<string, { info: RtcPeer; sub: string | null; timer: NodeJS.Timeout }>
  >();

  private clearAway(sessionId: string, peerId?: string): void {
    const map = this.awayPeers.get(sessionId);
    if (!map) return;
    for (const [id, entry] of map) {
      if (peerId && id !== peerId) continue;
      clearTimeout(entry.timer);
      map.delete(id);
    }
    if (map.size === 0) this.awayPeers.delete(sessionId);
  }

  /** Call state; people reconnecting still count as in the call. */
  private roomState(sessionId: string) {
    const st = this.video.state(sessionId);
    const away = this.awayList(sessionId).filter((p) => !this.video.peer(sessionId, p.peerId)).length;
    return { ...st, count: st.count + away };
  }

  private awayList(sessionId: string): RtcPeer[] {
    return [...(this.awayPeers.get(sessionId)?.values() ?? [])].map((e) => e.info);
  }

  // ── Video room ─────────────────────────────────────────────────────────
  // Media goes through the server-side SFU (VideoRoomService). This gateway
  // authorises people, keeps the roster and carries the SFU signaling.

  /**
   * Who may enter a session's video room:
   *  - a participant token issued for THIS session;
   *  - a user account whose org owns the session (staff become hosts).
   */
  private async videoIdentity(
    identity: SocketIdentity,
    sessionId: string,
  ): Promise<{ role: RtcPeer['role']; name: string } | null> {
    let session;
    try {
      session = await this.sessions.get(sessionId);
    } catch {
      return null;
    }
    if (session.status === 'ended') return null;
    if (isParticipant(identity)) {
      if (identity.sessionId !== sessionId) return null;
      const name = await this.sessions.getParticipantName(identity.sub);
      return { role: 'participant', name: name ?? 'Участник' };
    }
    if (!identity.orgId || session.organizationId !== identity.orgId) {
      return null;
    }
    const name = await this.sessions.getUserName(identity.sub);
    const host = isStaffRole(identity.role);
    return {
      role: host ? 'host' : 'participant',
      name: name ?? (host ? 'Преподаватель' : 'Участник'),
    };
  }

  @SubscribeMessage(WS_EVENTS.rtcJoin)
  async onRtcJoin(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcJoinPayload,
  ): Promise<RtcJoinAck> {
    const identity = socket.data.identity;
    const sessionId = body?.sessionId;
    if (!identity || typeof sessionId !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    const who = await this.videoIdentity(identity, sessionId);
    if (!who) return { ok: false, error: 'forbidden' };

    // Stable id per (account, tab): a reload or reconnect replaces the old
    // entry instead of showing the person twice. Bound to the token's
    // subject so nobody can take over someone else's id.
    const clientId =
      typeof body.clientId === 'string' && /^[\w-]{8,64}$/.test(body.clientId)
        ? body.clientId
        : socket.id;
    const peerId = createHash('sha256')
      .update(`${identity.sub}:${clientId}`)
      .digest('hex')
      .slice(0, 20);

    // One video room per socket — re-joining replaces the previous entry.
    this.leaveVideo(socket, { silent: true });
    const wasAway = !!this.awayPeers.get(sessionId)?.has(peerId);
    // Back after a dropped connection: take the reserved place again.
    this.clearAway(sessionId, peerId);
    this.cancelDiagAway(sessionId, peerId);
    const returning = !!this.video.peer(sessionId, peerId);
    if (!returning && this.video.size(sessionId) >= VIDEO_ROOM_MAX_PEERS) {
      return { ok: false, error: 'room_full' };
    }

    const peer: RtcPeer = {
      peerId,
      name: who.name,
      role: who.role,
      media: sanitizeMedia(body.media),
    };
    let added;
    try {
      added = await this.video.add(sessionId, socket.id, peer);
    } catch (err) {
      this.logger.error(`rtc join failed: ${err instanceof Error ? err.message : String(err)}`);
      return { ok: false, error: 'media_unavailable' };
    }
    if (added.replacedSocketId && added.replacedSocketId !== socket.id) {
      void this.io.in(added.replacedSocketId).socketsLeave(rtcRoom(sessionId));
    }
    await socket.join(rtcRoom(sessionId));
    if (!returning && !wasAway) {
      this.events.record(sessionId, 'call_join', identity.sub, { peer: peerId, role: who.role });
    }
    socket.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcPeerJoined, peer);
    this.broadcastRoomState(sessionId);
    return {
      ok: true,
      selfId: peerId,
      role: who.role,
      peers: [
        ...this.video.peers(sessionId),
        ...this.awayList(sessionId).filter((p) => !this.video.peer(sessionId, p.peerId)),
      ].filter((p) => p.peerId !== peerId),
      producers: this.video.producers(sessionId, peerId),
      routerRtpCapabilities: this.video.routerCapabilities(sessionId),
      startedAt: this.video.state(sessionId).startedAt,
    };
  }

  @SubscribeMessage(WS_EVENTS.rtcLeave)
  onRtcLeave(@ConnectedSocket() socket: LiveSocket): void {
    this.leaveVideo(socket);
  }

  /** Host ends the call for everybody. */
  @SubscribeMessage(WS_EVENTS.rtcCallEnd)
  onRtcCallEnd(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcCallEndPayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || me.sessionId !== body?.sessionId || me.info.role !== 'host') return;
    this.endCall(me.sessionId);
  }

  /** Host started / stopped recording — everyone sees the «REC» mark. */
  @SubscribeMessage(WS_EVENTS.rtcRecording)
  onRtcRecording(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcRecordingPayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || me.sessionId !== body?.sessionId) return;
    if (this.video.setRecording(me, body.on === true)) {
      this.broadcastRoomState(me.sessionId);
    }
  }

  private endCall(sessionId: string): void {
    const call = this.video.state(sessionId);
    if (call.active || call.count > 0) this.events.record(sessionId, 'call_end');
    this.clearAway(sessionId);
    this.clearDiag(sessionId);
    this.io?.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcCallEnded, { sessionId });
    this.video.close(sessionId);
    this.io?.in(rtcRoom(sessionId)).socketsLeave(rtcRoom(sessionId));
    this.broadcastRoomState(sessionId);
  }

  @SubscribeMessage(WS_EVENTS.rtcState)
  onRtcState(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcStatePayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || body?.sessionId !== me.sessionId) return;
    const media = sanitizeMedia(body.media);
    this.video.setMedia(me, media);
    socket
      .to(rtcRoom(me.sessionId))
      .emit(WS_EVENTS.rtcPeerState, { peerId: me.info.peerId, media });
  }

  @SubscribeMessage(WS_EVENTS.rtcTransportCreate)
  async onRtcTransportCreate(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcTransportCreatePayload,
  ): Promise<RtcTransportCreateAck> {
    const me = this.video.peerOfSocket(socket.id);
    const direction = body?.direction;
    if (!me || (direction !== 'send' && direction !== 'recv')) {
      return { ok: false, error: 'bad_request' };
    }
    try {
      const params = await this.video.createTransport(me);
      this.video.tagTransport(me, params.id, direction);
      return { ok: true, params };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
  }

  @SubscribeMessage(WS_EVENTS.rtcTransportConnect)
  async onRtcTransportConnect(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcTransportConnectPayload,
  ): Promise<RtcAck> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.transportId !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    try {
      await this.video.connectTransport(me, body.transportId, body.dtlsParameters);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
  }

  @SubscribeMessage(WS_EVENTS.rtcTransportRestartIce)
  async onRtcTransportRestartIce(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcTransportRestartIcePayload,
  ): Promise<RtcTransportRestartIceAck> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.transportId !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    try {
      return { ok: true, iceParameters: await this.video.restartIce(me, body.transportId) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
  }

  @SubscribeMessage(WS_EVENTS.rtcProduce)
  async onRtcProduce(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcProducePayload,
  ): Promise<RtcProduceAck> {
    const me = this.video.peerOfSocket(socket.id);
    if (
      !me ||
      typeof body?.transportId !== 'string' ||
      (body.kind !== 'audio' && body.kind !== 'video') ||
      !isRtcSource(body.source)
    ) {
      return { ok: false, error: 'bad_request' };
    }
    const audioSource = body.source === 'mic' || body.source === 'screen-audio';
    if (audioSource !== (body.kind === 'audio')) {
      return { ok: false, error: 'bad_request' };
    }
    try {
      const info = await this.video.produce(
        me,
        body.transportId,
        body.kind,
        body.rtpParameters,
        body.source,
      );
      const sessionId = me.sessionId;
      const owner = me;
      // Tell the room when this producer goes away (close, leave, replace).
      owner.producers.get(info.producerId)?.observer.on('close', () => {
        this.io?.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcProducerClosed, {
          producerId: info.producerId,
          peerId: info.peerId,
        });
      });
      socket.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcProducerNew, info);
      return { ok: true, producerId: info.producerId };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
  }

  @SubscribeMessage(WS_EVENTS.rtcProducerClose)
  onRtcProducerClose(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcProducerClosePayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.producerId !== 'string') return;
    this.video.closeProducer(me, body.producerId);
  }

  @SubscribeMessage(WS_EVENTS.rtcProducerPause)
  async onRtcProducerPause(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcProducerPausePayload,
  ): Promise<void> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.producerId !== 'string') return;
    await this.video
      .pauseProducer(me, body.producerId, body.paused === true)
      .catch(() => undefined);
  }

  @SubscribeMessage(WS_EVENTS.rtcConsume)
  async onRtcConsume(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcConsumePayload,
  ): Promise<RtcConsumeAck> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.producerId !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    try {
      const params = await this.video.consume(
        me,
        body.producerId,
        body.rtpCapabilities,
        () => undefined,
      );
      return { ok: true, params };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'failed' };
    }
  }

  @SubscribeMessage(WS_EVENTS.rtcConsumerPause)
  async onRtcConsumerPause(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcConsumerPausePayload,
  ): Promise<RtcAck> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.consumerId !== 'string') {
      return { ok: false, error: 'bad_request' };
    }
    const ok = await this.video
      .pauseConsumer(me, body.consumerId, body.paused === true)
      .catch(() => false);
    return { ok };
  }

  @SubscribeMessage(WS_EVENTS.rtcConsumerLayers)
  async onRtcConsumerLayers(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcConsumerLayersPayload,
  ): Promise<void> {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || typeof body?.consumerId !== 'string') return;
    await this.video.setConsumerLayer(me, body.consumerId, Number(body.spatialLayer) || 0);
  }

  @SubscribeMessage(WS_EVENTS.rtcModerate)
  onRtcModerate(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcModeratePayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || body?.sessionId !== me.sessionId || me.info.role !== 'host') return;
    const sessionId = me.sessionId;
    const action = body.action;
    if (action !== 'mute' && action !== 'stop-video' && action !== 'lower-hand') {
      return;
    }
    if (body.target === '*') {
      socket.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcModerate, { action });
      return;
    }
    const target =
      typeof body.target === 'string' ? this.video.peer(sessionId, body.target) : undefined;
    if (target) this.io.to(target.socketId).emit(WS_EVENTS.rtcModerate, { action });
  }

  /**
   * Quick emoji reaction. Only a peer currently in this session's video
   * room may send one, only from the shared allow-list, and at most one per
   * 700 ms / 6 per 10 s per socket — extras are dropped silently. Goes to
   * the whole call, the sender included (one source of truth for the UI).
   */
  @SubscribeMessage(WS_EVENTS.rtcReaction)
  onRtcReaction(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcReactionPayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || body?.sessionId !== me.sessionId || !isRtcReaction(body.emoji)) return;
    const now = Date.now();
    const recent = (socket.data.reactionTimes ?? []).filter(
      (at) => now - at < RTC_REACTION_LIMIT.windowMs,
    );
    const last = recent[recent.length - 1];
    if (
      (last !== undefined && now - last < RTC_REACTION_LIMIT.minGapMs) ||
      recent.length >= RTC_REACTION_LIMIT.burst
    ) {
      socket.data.reactionTimes = recent;
      return;
    }
    recent.push(now);
    socket.data.reactionTimes = recent;
    this.io?.to(rtcRoom(me.sessionId)).emit(WS_EVENTS.rtcReaction, {
      peerId: me.info.peerId,
      name: me.info.name,
      emoji: body.emoji,
    });
  }

  // ── «Помощник тренера» ─────────────────────────────────────────────────
  // Each browser detects its own technical problems (mic blocked, camera
  // busy, bad network…) and reports them here. Only teachers ever see them:
  // updates go to teachersRoom, never to the session room or the call.

  /**
   * A participant's own problem appeared / was resolved, or a full sync of
   * what is open. Only a peer currently in this session's video room may
   * report, only allow-listed kinds, at most 10 reports / 10 s per socket.
   */
  @SubscribeMessage(WS_EVENTS.rtcDiag)
  onRtcDiag(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcDiagPayload,
  ): void {
    const me = this.video.peerOfSocket(socket.id);
    if (!me || body?.sessionId !== me.sessionId) return;
    const now = Date.now();
    const recent = (socket.data.diagTimes ?? []).filter(
      (at) => now - at < RTC_DIAG_LIMIT.windowMs,
    );
    if (recent.length >= RTC_DIAG_LIMIT.max) {
      socket.data.diagTimes = recent;
      return;
    }
    recent.push(now);
    socket.data.diagTimes = recent;
    const { sessionId } = me;
    const peerId = me.info.peerId;
    const cleanDetail = (d: unknown): string | undefined =>
      typeof d === 'string' && d.trim()
        ? d.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, RTC_DIAG_DETAIL_MAX)
        : undefined;

    if (Array.isArray(body.open)) {
      // Full sync: exactly these are open now (kept `since` for old ones).
      const prev = this.diagBySession.get(sessionId)?.get(peerId);
      const issues: DiagPeer['issues'] = new Map();
      for (const entry of body.open.slice(0, RTC_DIAG_KINDS_MAX)) {
        if (!isRtcDiagKind(entry?.kind) || issues.has(entry.kind)) continue;
        issues.set(entry.kind, {
          since: prev?.issues.get(entry.kind)?.since ?? now,
          detail: cleanDetail(entry.detail),
        });
      }
      for (const kind of prev?.issues.keys() ?? []) {
        if (!issues.has(kind)) this.logDiag(sessionId, peerId, kind, false);
      }
      for (const kind of issues.keys()) {
        if (!prev?.issues.has(kind)) this.logDiag(sessionId, peerId, kind, true);
      }
      const same =
        (prev?.issues.size ?? 0) === issues.size &&
        [...issues].every(([k, v]) => {
          const old = prev?.issues.get(k);
          return !!old && old.detail === v.detail;
        });
      this.setDiagPeer(sessionId, peerId, me.info.name, issues);
      if (!same) this.broadcastDiagList(sessionId);
      return;
    }

    if (!isRtcDiagKind(body.kind)) return;
    const kind = body.kind;
    if (body.resolved === true) {
      const entry = this.diagBySession.get(sessionId)?.get(peerId);
      const open = entry?.issues.get(kind);
      if (!entry || !open) return;
      entry.issues.delete(kind);
      this.logDiag(sessionId, peerId, kind, false);
      if (entry.issues.size === 0) this.setDiagPeer(sessionId, peerId, entry.name, entry.issues);
      this.emitDiagUpdate(sessionId, peerId, entry.name, kind, open, true);
      return;
    }
    this.raiseDiag(sessionId, peerId, me.info.name, kind, cleanDetail(body.detail));
  }

  /**
   * A teacher sends a ready fix to one person: it goes ONLY to that
   * person's call connection (shown there as a toast in their language).
   */
  @SubscribeMessage(WS_EVENTS.rtcDiagHint)
  async onRtcDiagHint(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: RtcDiagHintPayload,
  ): Promise<RtcAck> {
    const identity = socket.data.identity;
    const sessionId = body?.sessionId;
    if (
      !identity ||
      isParticipant(identity) ||
      !isStaffRole(identity.role) ||
      typeof sessionId !== 'string' ||
      typeof body.peerId !== 'string' ||
      !isRtcDiagKind(body.kind)
    ) {
      return { ok: false, error: 'bad_request' };
    }
    const now = Date.now();
    const recent = (socket.data.hintTimes ?? []).filter((at) => now - at < 10_000);
    if (recent.length >= 20) return { ok: false, error: 'too_fast' };
    recent.push(now);
    socket.data.hintTimes = recent;
    // Tenant isolation: the session must belong to the teacher's org.
    if (!socket.rooms.has(teachersRoom(sessionId))) {
      try {
        await this.sessions.assertSessionInOrg(sessionId, identity.orgId);
      } catch {
        return { ok: false, error: 'forbidden' };
      }
    }
    const target = this.video.peer(sessionId, body.peerId);
    if (!target) return { ok: false, error: 'not_in_call' };
    const from = (await this.sessions.getUserName(identity.sub)) ?? 'Преподаватель';
    this.io.to(target.socketId).emit(WS_EVENTS.rtcDiagHint, { kind: body.kind, from });
    return { ok: true };
  }

  private raiseDiag(
    sessionId: string,
    peerId: string,
    name: string,
    kind: RtcDiagKind,
    detail?: string,
  ): void {
    let byPeer = this.diagBySession.get(sessionId);
    if (!byPeer) this.diagBySession.set(sessionId, (byPeer = new Map()));
    let entry = byPeer.get(peerId);
    if (!entry) byPeer.set(peerId, (entry = { name, issues: new Map() }));
    entry.name = name;
    const old = entry.issues.get(kind);
    if (old && old.detail === detail) return; // nothing new for teachers
    const next = { since: old?.since ?? Date.now(), detail };
    entry.issues.set(kind, next);
    if (!old) this.logDiag(sessionId, peerId, kind, true);
    this.emitDiagUpdate(sessionId, peerId, name, kind, next, false);
  }

  private setDiagPeer(
    sessionId: string,
    peerId: string,
    name: string,
    issues: DiagPeer['issues'],
  ): void {
    let byPeer = this.diagBySession.get(sessionId);
    if (issues.size === 0) {
      byPeer?.delete(peerId);
      if (byPeer?.size === 0) this.diagBySession.delete(sessionId);
      return;
    }
    if (!byPeer) this.diagBySession.set(sessionId, (byPeer = new Map()));
    byPeer.set(peerId, { name, issues });
  }

  private emitDiagUpdate(
    sessionId: string,
    peerId: string,
    name: string,
    kind: RtcDiagKind,
    issue: { since: number; detail?: string },
    resolved: boolean,
  ): void {
    this.io?.to(teachersRoom(sessionId)).emit(WS_EVENTS.rtcDiagUpdate, {
      sessionId,
      peerId,
      name,
      kind,
      since: new Date(issue.since).toISOString(),
      ...(issue.detail ? { detail: issue.detail } : {}),
      ...(resolved ? { resolved: true } : {}),
    });
  }

  private diagIssues(sessionId: string): RtcDiagIssue[] {
    const out: RtcDiagIssue[] = [];
    for (const [peerId, entry] of this.diagBySession.get(sessionId) ?? []) {
      for (const [kind, issue] of entry.issues) {
        out.push({
          peerId,
          name: entry.name,
          kind,
          since: new Date(issue.since).toISOString(),
          ...(issue.detail ? { detail: issue.detail } : {}),
        });
      }
    }
    return out;
  }

  private broadcastDiagList(sessionId: string): void {
    this.io
      ?.to(teachersRoom(sessionId))
      .emit(WS_EVENTS.rtcDiagList, { sessionId, issues: this.diagIssues(sessionId) });
  }

  /** The person left the call for good (or was removed): forget their problems. */
  private dropDiagPeer(sessionId: string, peerId: string): void {
    this.cancelDiagAway(sessionId, peerId);
    const byPeer = this.diagBySession.get(sessionId);
    for (const kind of byPeer?.get(peerId)?.issues.keys() ?? []) {
      this.logDiag(sessionId, peerId, kind, false);
    }
    if (!byPeer?.delete(peerId)) return;
    if (byPeer.size === 0) this.diagBySession.delete(sessionId);
    this.broadcastDiagList(sessionId);
  }

  private clearDiag(sessionId: string): void {
    for (const [key, timer] of this.diagAwayTimers) {
      if (!key.startsWith(`${sessionId}:`)) continue;
      clearTimeout(timer);
      this.diagAwayTimers.delete(key);
    }
    for (const [peerId, entry] of this.diagBySession.get(sessionId) ?? []) {
      for (const kind of entry.issues.keys()) this.logDiag(sessionId, peerId, kind, false);
    }
    if (this.diagBySession.delete(sessionId)) this.broadcastDiagList(sessionId);
  }

  /** A dropped connection that does not come back within 10 s is shown to
   * teachers as «reconnecting» (the browser cannot report it itself). */
  private scheduleDiagAway(sessionId: string, peerId: string, name: string): void {
    this.cancelDiagAway(sessionId, peerId);
    const key = `${sessionId}:${peerId}`;
    const timer = setTimeout(() => {
      this.diagAwayTimers.delete(key);
      if (this.video.peer(sessionId, peerId)) return;
      if (!this.awayPeers.get(sessionId)?.has(peerId)) return;
      this.raiseDiag(sessionId, peerId, name, 'reconnecting');
    }, DIAG_RECONNECT_AFTER_MS);
    timer.unref?.();
    this.diagAwayTimers.set(key, timer);
  }

  private cancelDiagAway(sessionId: string, peerId: string): void {
    const key = `${sessionId}:${peerId}`;
    const timer = this.diagAwayTimers.get(key);
    if (!timer) return;
    clearTimeout(timer);
    this.diagAwayTimers.delete(key);
  }

  /**
   * The socket's peer leaves the room. The call itself keeps running — it
   * ends only when a host ends it or the session ends.
   */
  private leaveVideo(
    socket: LiveSocket,
    opts: { silent?: boolean; away?: boolean } = {},
  ): void {
    const peer = this.video.removeSocket(socket.id);
    if (!peer) return;
    void socket.leave(rtcRoom(peer.sessionId));
    // Replaced by a newer socket of the same tab → not a real departure.
    const current = this.video.peer(peer.sessionId, peer.info.peerId);
    if (current) return;
    if (opts.away && this.video.state(peer.sessionId).active) {
      const sessionId = peer.sessionId;
      const peerId = peer.info.peerId;
      const sub = socket.data.identity?.sub ?? null;
      this.clearAway(sessionId, peerId);
      const info: RtcPeer = {
        ...peer.info,
        away: true,
        media: {
          ...peer.info.media,
          audio: false,
          video: false,
          screen: false,
          cameraStreamId: null,
          screenStreamId: null,
        },
      };
      const timer = setTimeout(() => {
        const map = this.awayPeers.get(sessionId);
        if (!map || map.get(peerId)?.timer !== timer) return;
        map.delete(peerId);
        if (map.size === 0) this.awayPeers.delete(sessionId);
        if (this.video.peer(sessionId, peerId)) return;
        this.dropDiagPeer(sessionId, peerId);
        this.events.record(sessionId, 'call_leave', sub, { peer: peerId });
        this.io?.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcPeerLeft, { peerId });
        this.broadcastRoomState(sessionId);
      }, PEER_AWAY_GRACE_MS);
      timer.unref?.();
      let map = this.awayPeers.get(sessionId);
      if (!map) this.awayPeers.set(sessionId, (map = new Map()));
      map.set(peerId, { info, sub: socket.data.identity?.sub ?? null, timer });
      this.scheduleDiagAway(sessionId, peerId, peer.info.name);
      // Everyone keeps the tile, now marked «reconnecting».
      this.io?.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcPeerJoined, info);
      return;
    }
    this.dropDiagPeer(peer.sessionId, peer.info.peerId);
    this.events.record(peer.sessionId, 'call_leave', socket.data.identity?.sub ?? null, {
      peer: peer.info.peerId,
    });
    this.io
      ?.to(rtcRoom(peer.sessionId))
      .emit(WS_EVENTS.rtcPeerLeft, { peerId: peer.info.peerId });
    if (!opts.silent) this.broadcastRoomState(peer.sessionId);
  }

  /** Everyone in the session learns whether a call is running (auto-join). */
  private broadcastRoomState(sessionId: string): void {
    this.io
      ?.to(room(sessionId))
      .emit(WS_EVENTS.rtcRoomState, { sessionId, ...this.roomState(sessionId) });
  }

  @SubscribeMessage(WS_EVENTS.sessionJoin)
  async onJoin(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: SessionJoinPayload,
  ): Promise<{ ok: boolean; focusedBlockId: string | null }> {
    const identity = socket.data.identity;
    if (!identity) {
      socket.disconnect();
      return { ok: false, focusedBlockId: null };
    }
    const sessionId = body?.sessionId;
    if (!sessionId) return { ok: false, focusedBlockId: null };

    if (isParticipant(identity) && identity.sessionId !== sessionId) {
      this.logger.warn(
        `participant ${identity.sub} attempted to join foreign session ${sessionId}`,
      );
      return { ok: false, focusedBlockId: null };
    }
    // Tenant isolation: a user may only join sessions of their own org.
    // Room membership is what the other handlers trust, so check it here.
    if (!(await this.userInSessionOrg(identity, sessionId))) {
      this.logger.warn(`user ${identity.sub} attempted to join foreign-org session ${sessionId}`);
      return { ok: false, focusedBlockId: null };
    }

    await socket.join(room(sessionId));

    if (!isParticipant(identity) && isStaffRole(identity.role)) {
      await socket.join(teachersRoom(sessionId));
    }

    let focusedBlockId: string | null = null;
    try {
      const session = await this.sessions.get(sessionId);
      focusedBlockId = session.focusedBlockId ?? null;
    } catch (err) {
      this.logger.warn(
        `session join get failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    socket.emit(WS_EVENTS.focusChanged, { blockId: focusedBlockId });

    const history = this.chatBySession.get(sessionId) ?? [];
    if (history.length > 0) {
      socket.emit(WS_EVENTS.chatHistory, { sessionId, messages: history });
    }
    socket.emit(WS_EVENTS.rtcRoomState, { sessionId, ...this.roomState(sessionId) });

    const questions = this.qaBySession.get(sessionId);
    if (questions?.length) {
      socket.emit(WS_EVENTS.qaList, { sessionId, questions });
    }
    // Joined in the middle of a «Пульс класса» check → show it right away.
    const timer = this.timerState(sessionId);
    if (timer.endsAt) socket.emit(WS_EVENTS.timerState, timer);
    // Teachers (re)loading the page get the open technical problems.
    if (!isParticipant(identity) && isStaffRole(identity.role)) {
      socket.emit(WS_EVENTS.rtcDiagList, { sessionId, issues: this.diagIssues(sessionId) });
    }
    const pulse = this.pulseBySession.get(sessionId);
    if (pulse && !pulse.closed) {
      socket.emit(WS_EVENTS.pulseState, this.pulsePublic(pulse));
      if (!isParticipant(identity) && isStaffRole(identity.role)) {
        socket.emit(WS_EVENTS.pulseDetail, this.pulseDetail(pulse));
      }
    }

    if (isParticipant(identity)) {
      const name = await this.sessions.getParticipantName(identity.sub);
      const payload = {
        participantId: identity.sub,
        name: name ?? 'Participant',
      };
      // Teachers hear joins on both rooms (main + teachers).
      this.io.to(teachersRoom(sessionId)).emit(WS_EVENTS.participantJoined, payload);
      socket.to(room(sessionId)).emit(WS_EVENTS.participantJoined, payload);
    }

    return { ok: true, focusedBlockId };
  }

  /**
   * The teacher removed a participant: tell everyone in the session (their
   * page closes, rosters drop them) and cut that person's live connections,
   * including the video call. Works across API instances (Redis adapter).
   */
  async removeParticipant(sessionId: string, participantId: string): Promise<void> {
    if (!this.io) return;
    const payload = { sessionId, participantId };
    this.io.to(room(sessionId)).emit(WS_EVENTS.participantRemoved, payload);
    this.io.to(teachersRoom(sessionId)).emit(WS_EVENTS.participantRemoved, payload);
    this.removedSubs.add(participantId);
    // A removed person does not keep a reserved place in the call.
    for (const [peerId, entry] of this.awayPeers.get(sessionId) ?? []) {
      if (entry.sub !== participantId) continue;
      this.clearAway(sessionId, peerId);
      this.dropDiagPeer(sessionId, peerId);
      this.events.record(sessionId, 'call_leave', participantId, { peer: peerId, removed: true });
      this.io.to(rtcRoom(sessionId)).emit(WS_EVENTS.rtcPeerLeft, { peerId });
    }
    const sockets = await this.io.in(room(sessionId)).fetchSockets();
    for (const s of sockets) {
      const id = (s.data as LiveSocketData).identity;
      if (id?.aud === 'participant' && id.sub === participantId) {
        // Give the "you were removed" event a moment to arrive first.
        setTimeout(() => s.disconnect(true), 300);
      }
    }
  }

  @UseGuards(WsRolesGuard)
  @Roles('teacher', 'methodist', 'admin')
  @SubscribeMessage(WS_EVENTS.focusSet)
  async onFocus(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: FocusSetPayload,
  ): Promise<{ ok: boolean }> {
    const identity = socket.data.identity;
    if (!identity || isParticipant(identity)) {
      return { ok: false };
    }
    if (!isStaffRole(identity.role)) {
      return { ok: false };
    }

    const { sessionId, blockId } = body ?? ({} as FocusSetPayload);
    if (!sessionId || !blockId) return { ok: false };
    if (!socket.rooms.has(teachersRoom(sessionId)) && !(await this.userInSessionOrg(identity, sessionId))) {
      return { ok: false };
    }

    // Ensure teacher is in the room even if join raced.
    await socket.join(room(sessionId));
    await socket.join(teachersRoom(sessionId));

    await this.sessions.setFocus(sessionId, blockId);
    this.events.record(sessionId, 'focus', identity.sub, { blockId });
    this.io.to(room(sessionId)).emit(WS_EVENTS.focusChanged, { blockId });
    this.logger.debug(`focus set session=${sessionId} block=${blockId}`);
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.responseSave)
  async onResponse(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: ResponseSavePayload,
  ): Promise<{ ok: boolean }> {
    const identity = socket.data.identity;
    if (!identity) {
      socket.disconnect();
      return { ok: false };
    }
    if (!isParticipant(identity)) return { ok: false };
    if (!body?.sessionId || !body.blockId) return { ok: false };
    if (identity.sessionId !== body.sessionId) return { ok: false };

    const participantId = identity.sub;
    const saved = await this.responses.upsert(
      participantId,
      body.blockId,
      body.answerText ?? '',
      body.completed,
    );

    const payload = {
      participantId,
      blockId: body.blockId,
      answerText: body.answerText ?? '',
      at: (saved?.updatedAt ?? new Date()).toISOString(),
    };

    // Teachers room (preferred) + main room fanout so a missed teachers-join
    // still delivers. Students listen but do not render peer answers in UI.
    this.io.to(teachersRoom(body.sessionId)).emit(WS_EVENTS.responseUpdated, payload);
    this.io.to(room(body.sessionId)).emit(WS_EVENTS.responseUpdated, payload);
    return { ok: true };
  }

  // ── Q&A ────────────────────────────────────────────────────────────────

  /**
   * True when a user (teacher/student/admin) belongs to the session's org.
   * Participants are bound to one session by their token and are checked by
   * the callers, so they pass here.
   */
  private async userInSessionOrg(identity: SocketIdentity, sessionId: string): Promise<boolean> {
    if (isParticipant(identity)) return true;
    try {
      await this.sessions.assertSessionInOrg(sessionId, identity.orgId);
      return true;
    } catch {
      return false;
    }
  }

  /** Resolve sender + make sure the socket may act in this session. */
  private async qaActor(
    socket: LiveSocket,
    sessionId: unknown,
  ): Promise<{ identity: SocketIdentity; sessionId: string } | null> {
    const identity = socket.data.identity;
    if (!identity || typeof sessionId !== 'string' || !sessionId) return null;
    if (isParticipant(identity) && identity.sessionId !== sessionId) return null;
    if (!socket.rooms.has(room(sessionId))) {
      // Same rule as session:join: users must belong to the session's org.
      if (!isParticipant(identity)) {
        try {
          await this.sessions.assertSessionInOrg(sessionId, identity.orgId);
        } catch {
          return null;
        }
      }
      await socket.join(room(sessionId));
    }
    return { identity, sessionId };
  }

  private broadcastQa(sessionId: string): void {
    const questions = this.qaBySession.get(sessionId) ?? [];
    this.io.to(room(sessionId)).emit(WS_EVENTS.qaList, { sessionId, questions });
  }

  @SubscribeMessage(WS_EVENTS.qaAsk)
  async onQaAsk(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: QaAskPayload,
  ): Promise<{ ok: boolean }> {
    const actor = await this.qaActor(socket, body?.sessionId);
    const text = (typeof body?.text === 'string' ? body.text : '')
      .trim()
      .slice(0, QA_MAX_LEN);
    if (!actor || !text) return { ok: false };
    if (!this.allowChat(actor.identity.sub)) return { ok: false };
    const { identity, sessionId } = actor;
    const authorName = isParticipant(identity)
      ? ((await this.sessions.getParticipantName(identity.sub)) ?? 'Участник')
      : ((await this.sessions.getUserName(identity.sub)) ??
        (isStaffRole(identity.role) ? 'Преподаватель' : 'Участник'));
    const list = this.qaBySession.get(sessionId) ?? [];
    const questionId = randomUUID();
    this.events.record(sessionId, 'qa_ask', identity.sub, {
      id: questionId,
      text,
      staff: !isParticipant(identity) && isStaffRole(identity.role),
    });
    list.push({
      id: questionId,
      sessionId,
      authorId: identity.sub,
      authorName,
      text,
      votes: 0,
      voterIds: [],
      status: 'open',
      at: new Date().toISOString(),
    });
    while (list.length > QA_CAP) list.shift();
    this.qaBySession.set(sessionId, list);
    this.broadcastQa(sessionId);
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.qaVote)
  async onQaVote(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: QaVotePayload,
  ): Promise<{ ok: boolean }> {
    const actor = await this.qaActor(socket, body?.sessionId);
    if (!actor) return { ok: false };
    const q = this.qaBySession
      .get(actor.sessionId)
      ?.find((x) => x.id === body.questionId);
    if (!q || q.status === 'answered') return { ok: false };
    const me = actor.identity.sub;
    // Toggle: a second tap takes the vote back.
    q.voterIds = q.voterIds.includes(me)
      ? q.voterIds.filter((v) => v !== me)
      : [...q.voterIds, me];
    q.votes = q.voterIds.length;
    this.broadcastQa(actor.sessionId);
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.qaStatus)
  async onQaStatus(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: QaStatusPayload,
  ): Promise<{ ok: boolean }> {
    const actor = await this.qaActor(socket, body?.sessionId);
    if (!actor) return { ok: false };
    const { identity, sessionId } = actor;
    if (isParticipant(identity) || !isStaffRole(identity.role)) {
      return { ok: false };
    }
    const status = body.status;
    if (status !== 'open' && status !== 'live' && status !== 'answered') {
      return { ok: false };
    }
    const list = this.qaBySession.get(sessionId) ?? [];
    const q = list.find((x) => x.id === body.questionId);
    if (!q) return { ok: false };
    // Only one question has the floor at a time.
    if (status === 'live') {
      for (const other of list) if (other.status === 'live') other.status = 'open';
    }
    q.status = status;
    this.events.record(sessionId, 'qa_status', identity.sub, { id: q.id, status });
    this.broadcastQa(sessionId);
    if (status === 'live') {
      const sockets = await this.io.in(room(sessionId)).fetchSockets();
      for (const s of sockets) {
        const sid = (s.data as LiveSocketData).identity?.sub;
        if (sid === q.authorId) {
          s.emit(WS_EVENTS.qaFloor, { sessionId, questionId: q.id, text: q.text });
        }
      }
    }
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.chatSend)
  async onChat(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: ChatSendPayload,
  ): Promise<{ ok: boolean }> {
    const identity = socket.data.identity;
    if (!identity) {
      socket.disconnect();
      return { ok: false };
    }
    const sessionId = body?.sessionId;
    const text = (body?.text ?? '').trim().slice(0, CHAT_MAX_LEN);
    if (!text || !sessionId) return { ok: false };

    if (isParticipant(identity) && identity.sessionId !== sessionId) {
      return { ok: false };
    }

    // Auto-join if the client skipped/raced session:join.
    if (!socket.rooms.has(room(sessionId))) {
      if (!(await this.userInSessionOrg(identity, sessionId))) return { ok: false };
      await socket.join(room(sessionId));
      if (!isParticipant(identity) && isStaffRole(identity.role)) {
        await socket.join(teachersRoom(sessionId));
      }
    }

    if (!this.allowChat(identity.sub)) return { ok: false };

    let senderName = 'Участник';
    let role: 'teacher' | 'participant' = 'participant';
    if (isParticipant(identity)) {
      senderName =
        (await this.sessions.getParticipantName(identity.sub)) ?? 'Участник';
      role = 'participant';
    } else if (isStaffRole(identity.role)) {
      role = 'teacher';
      senderName = 'Преподаватель';
    }

    const message: ChatMessagePayload = {
      id: randomUUID(),
      sessionId,
      senderId: identity.sub,
      senderName,
      role,
      text,
      at: new Date().toISOString(),
    };

    const buf = this.chatBySession.get(sessionId) ?? [];
    buf.push(message);
    while (buf.length > CHAT_HISTORY_CAP) buf.shift();
    this.chatBySession.set(sessionId, buf);

    this.io.to(room(sessionId)).emit(WS_EVENTS.chatMessage, message);
    return { ok: true };
  }

  // ── Class timer ────────────────────────────────────────────────────────
  // A countdown the teacher starts for everyone (e.g. 30 minutes of
  // practice). In memory, like the chat buffer: single API instance.
  private readonly timerBySession = new Map<string, { endsAt: number; durationSec: number }>();

  timerState(sessionId: string): TimerStatePayload {
    const timer = this.timerBySession.get(sessionId);
    const live = timer && timer.endsAt > Date.now() - 60_000 ? timer : undefined;
    if (timer && !live) this.timerBySession.delete(sessionId);
    return {
      sessionId,
      endsAt: live ? new Date(live.endsAt).toISOString() : null,
      durationSec: live?.durationSec ?? 0,
      serverNow: new Date().toISOString(),
    };
  }

  /** Start (`seconds` > 0), extend (`add`) or stop (`seconds` = 0) the timer. */
  setTimer(sessionId: string, seconds: number, add = false): TimerStatePayload {
    const current = this.timerBySession.get(sessionId);
    if (seconds <= 0) {
      this.timerBySession.delete(sessionId);
    } else if (add && current && current.endsAt > Date.now()) {
      current.endsAt += seconds * 1000;
      current.durationSec += seconds;
    } else {
      this.timerBySession.set(sessionId, {
        endsAt: Date.now() + seconds * 1000,
        durationSec: seconds,
      });
    }
    const state = this.timerState(sessionId);
    this.io?.to(room(sessionId)).emit(WS_EVENTS.timerState, state);
    return state;
  }

  /** The teacher opened / locked lesson sections (REST POST /sessions/:id/sections). */
  broadcastBoard(sessionId: string, blockId: string, state: Record<string, number>): void {
    this.io?.to(room(sessionId)).emit(WS_EVENTS.boardChanged, { sessionId, blockId, state });
  }

  broadcastSections(sessionId: string, unlocked: number): void {
    this.io?.to(room(sessionId)).emit(WS_EVENTS.sectionsChanged, { sessionId, unlocked });
  }

  /** Also used by REST POST /sessions/:id/focus as a WS-independent path. */
  async broadcastFocus(sessionId: string, blockId: string): Promise<void> {
    this.events.record(sessionId, 'focus', null, { blockId });
    this.io?.to(room(sessionId)).emit(WS_EVENTS.focusChanged, { blockId });
  }

  broadcastResponseUpdated(
    sessionId: string,
    payload: {
      participantId: string;
      blockId: string;
      answerText: string;
      at: string;
    },
  ): void {
    this.io?.to(teachersRoom(sessionId)).emit(WS_EVENTS.responseUpdated, payload);
    this.io?.to(room(sessionId)).emit(WS_EVENTS.responseUpdated, payload);
  }

  broadcastChatMessage(sessionId: string, message: ChatMessagePayload): void {
    this.io?.to(room(sessionId)).emit(WS_EVENTS.chatMessage, message);
  }

  broadcastSessionEnded(sessionId: string): void {
    this.io?.to(room(sessionId)).emit(WS_EVENTS.sessionEnded, { sessionId });
    this.chatBySession.delete(sessionId);
    const qa = this.qaBySession.get(sessionId);
    if (qa?.length) {
      this.events.record(sessionId, 'qa_snapshot', null, {
        questions: qa.map((q) => ({ id: q.id, authorId: q.authorId, text: q.text, votes: q.votes, status: q.status })),
      });
    }
    this.qaBySession.delete(sessionId);
    this.timerBySession.delete(sessionId);
    const pulse = this.pulseBySession.get(sessionId);
    if (pulse && !pulse.closed) this.closePulse(pulse);
    this.pulseBySession.delete(sessionId);
    this.endCall(sessionId);
  }

  // ── Class pulse («всё понятно?») ─────────────────────────────────────────
  // The teacher asks, everyone answers with an emoji; the room sees the
  // aggregate, teachers also see who answered what and who stayed silent.
  // The running check is in memory (single API instance, like the Q&A
  // queue); a closed check is stored in `pulse_checks` for reports.

  private pulsePublic(run: PulseRun): PulseStatePayload {
    const counts: Record<PulseValue, number> = { yes: 0, partly: 0, no: 0 };
    for (const v of run.answers.values()) counts[v] += 1;
    const answered = run.answers.size;
    const eligible = run.people.size;
    return {
      sessionId: run.sessionId,
      id: run.id,
      question: run.question,
      startedAt: new Date(run.startedAt).toISOString(),
      endsAt: new Date(run.endsAt).toISOString(),
      closed: run.closed,
      eligible,
      answered,
      counts,
      understanding: pulseUnderstanding(counts),
      participation: eligible > 0 ? Math.round((100 * answered) / eligible) : 0,
    };
  }

  private pulseDetail(run: PulseRun) {
    const answers = [];
    const pending = [];
    for (const [id, name] of run.people) {
      const value = run.answers.get(id);
      if (value) answers.push({ id, name, value });
      else pending.push({ id, name });
    }
    return { sessionId: run.sessionId, id: run.id, answers, pending };
  }

  private broadcastPulse(run: PulseRun): void {
    this.io?.to(room(run.sessionId)).emit(WS_EVENTS.pulseState, this.pulsePublic(run));
    this.io
      ?.to(teachersRoom(run.sessionId))
      .emit(WS_EVENTS.pulseDetail, this.pulseDetail(run));
  }

  private closePulse(run: PulseRun): void {
    if (run.closed) return;
    run.closed = true;
    run.endsAt = Math.min(run.endsAt, Date.now());
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    this.broadcastPulse(run);
    const pub = this.pulsePublic(run);
    const detail = this.pulseDetail(run);
    void this.sessions
      .savePulseCheck({
        id: run.id,
        sessionId: run.sessionId,
        organizationId: run.orgId,
        question: run.question,
        startedAt: new Date(run.startedAt),
        closedAt: new Date(),
        eligible: pub.eligible,
        answered: pub.answered,
        understanding: pub.understanding,
        answers: detail.answers,
        pending: detail.pending,
      })
      .catch((err: unknown) =>
        this.logger.warn(
          `pulse save failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
  }

  /** Display name of a non-staff member of the session. */
  private async pulseName(identity: SocketIdentity): Promise<string> {
    const name = isParticipant(identity)
      ? await this.sessions.getParticipantName(identity.sub)
      : await this.sessions.getUserName(identity.sub);
    return name ?? 'Участник';
  }

  @SubscribeMessage(WS_EVENTS.pulseStart)
  async onPulseStart(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: PulseStartPayload,
  ): Promise<PulseAck> {
    const actor = await this.qaActor(socket, body?.sessionId);
    if (!actor) return { ok: false, error: 'forbidden' };
    const { identity, sessionId } = actor;
    if (isParticipant(identity) || !isStaffRole(identity.role)) {
      return { ok: false, error: 'forbidden' };
    }
    const current = this.pulseBySession.get(sessionId);
    if (current && !current.closed) return { ok: false, error: 'already_running' };

    let orgId: string | null = identity.orgId || null;
    try {
      const session = await this.sessions.get(sessionId);
      if (session.status === 'ended') return { ok: false, error: 'session_ended' };
      if (session.organizationId !== identity.orgId) {
        return { ok: false, error: 'forbidden' };
      }
      orgId = session.organizationId ?? orgId;
    } catch {
      return { ok: false, error: 'forbidden' };
    }

    const question = (typeof body?.question === 'string' ? body.question : '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, PULSE_QUESTION_MAX);

    // Everyone asked = the students connected right now (staff do not count).
    const people = new Map<string, string>();
    const sockets = await this.io.in(room(sessionId)).fetchSockets();
    const asked = new Map<string, SocketIdentity>();
    for (const s of sockets) {
      const id = (s.data as LiveSocketData).identity;
      if (!id) continue;
      if (!isParticipant(id) && isStaffRole(id.role)) continue;
      asked.set(id.sub, id);
    }
    await Promise.all(
      [...asked.values()].map(async (id) => {
        people.set(id.sub, await this.pulseName(id));
      }),
    );
    // A second teacher may have started one while we were looking names up.
    const raced = this.pulseBySession.get(sessionId);
    if (raced && !raced.closed) return { ok: false, error: 'already_running' };

    const now = Date.now();
    const run: PulseRun = {
      id: randomUUID(),
      sessionId,
      orgId,
      question,
      startedAt: now,
      endsAt: now + PULSE_DURATION_MS,
      closed: false,
      people,
      answers: new Map(),
      timer: null,
    };
    run.timer = setTimeout(() => this.closePulse(run), PULSE_DURATION_MS);
    run.timer.unref?.();
    this.pulseBySession.set(sessionId, run);
    this.broadcastPulse(run);
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.pulseAnswer)
  async onPulseAnswer(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: PulseAnswerPayload,
  ): Promise<PulseAck> {
    const actor = await this.qaActor(socket, body?.sessionId);
    if (!actor) return { ok: false, error: 'forbidden' };
    const { identity, sessionId } = actor;
    // Staff run the check; they are not part of the audience.
    if (!isParticipant(identity) && isStaffRole(identity.role)) {
      return { ok: false, error: 'forbidden' };
    }
    const value = body?.value;
    if (!PULSE_VALUES.includes(value)) return { ok: false, error: 'bad_request' };
    const run = this.pulseBySession.get(sessionId);
    if (!run || run.closed) return { ok: false, error: 'closed' };

    const now = Date.now();
    const rateKey = `${sessionId}:${identity.sub}`;
    if (now - (this.pulseRate.get(rateKey) ?? 0) < 300) {
      return { ok: false, error: 'too_fast' };
    }
    this.pulseRate.set(rateKey, now);
    if (this.pulseRate.size > 5000) this.pulseRate.clear();

    if (!run.people.has(identity.sub)) {
      // Came in after the question was asked — still counts.
      const name = await this.pulseName(identity);
      if (run.closed) return { ok: false, error: 'closed' };
      run.people.set(identity.sub, name);
    }
    if (run.answers.get(identity.sub) === value) return { ok: true };
    run.answers.set(identity.sub, value);
    this.io?.to(room(sessionId)).emit(WS_EVENTS.pulseReaction, { sessionId, value });
    if (run.answers.size >= run.people.size) this.closePulse(run);
    else this.broadcastPulse(run);
    return { ok: true };
  }

  @SubscribeMessage(WS_EVENTS.pulseClose)
  async onPulseClose(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: PulseClosePayload,
  ): Promise<PulseAck> {
    const actor = await this.qaActor(socket, body?.sessionId);
    if (!actor) return { ok: false, error: 'forbidden' };
    const { identity, sessionId } = actor;
    if (isParticipant(identity) || !isStaffRole(identity.role)) {
      return { ok: false, error: 'forbidden' };
    }
    const run = this.pulseBySession.get(sessionId);
    if (!run || run.closed) return { ok: false, error: 'closed' };
    this.closePulse(run);
    return { ok: true };
  }

  private allowChat(senderId: string): boolean {
    const now = Date.now();
    const windowMs = 10_000;
    const max = 8;
    const prev = (this.chatRate.get(senderId) ?? []).filter(
      (t) => now - t < windowMs,
    );
    if (prev.length >= max) {
      this.chatRate.set(senderId, prev);
      return false;
    }
    prev.push(now);
    this.chatRate.set(senderId, prev);
    return true;
  }

  private extractToken(socket: LiveSocket): string | undefined {
    const fromAuth = socket.handshake.auth?.token;
    if (typeof fromAuth === 'string' && fromAuth.length > 0) return fromAuth;
    const header = socket.handshake.headers?.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice('Bearer '.length);
    }
    const q = socket.handshake.query?.token;
    if (typeof q === 'string' && q.length > 0) return q;
    return undefined;
  }
}
