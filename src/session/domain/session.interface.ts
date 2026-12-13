import { Document, Types } from 'mongoose';

// ─── Enums ────────────────────────────────────────────────────────────────────

export enum SessionType {
  USER = 'user',
  GUEST = 'guest',
}

export enum SessionStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  ENDED = 'ended',
}

// Must exactly match the `agent_name` values registered in the Python worker —
// `@server.rtc_session(agent_name=...)` in `agent/main.py` and `agent/portfolio.py`.
// A mismatch is silent: LiveKit accepts the dispatch and simply never routes it.
// Since 2026-12-10 portfolio sessions also dispatch to WELCOME: only that agent is
// deployed, and it routes on dispatch metadata.
export enum AgentName {
  WELCOME = 'portvilla-intro',
  PORTFOLIO = 'portvilla-portfolio',
}

// ─── Persisted document shape ─────────────────────────────────────────────────
// The LiveKit participant token is not part of it: it is minted, returned once in the
// response and never stored (docs/decisions/2026-12-08-stop-storing-participant-tokens.md).

export interface ISession {
  type: SessionType;
  status: SessionStatus;
  roomName: string;
  participantIdentity: string;
  agentName: AgentName;
  agentDispatchMetadata: string;
  profileId?: Types.ObjectId;
  endedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

// ─── Mongoose document (repository layer only) ────────────────────────────────

export type SessionDocument = ISession & Document<Types.ObjectId>;

// ─── Service-layer record (safe to return from repository) ────────────────────
// profileId is stringified.

export interface ISessionRecord {
  id: string;
  type: SessionType;
  status: SessionStatus;
  roomName: string;
  participantIdentity: string;
  agentName: AgentName;
  agentDispatchMetadata: string;
  profileId?: string;
  endedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}
