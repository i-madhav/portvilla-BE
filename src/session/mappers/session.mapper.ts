import { SessionResponseDto } from '../dto/create-session.dto';
import { ISessionRecord } from '../domain/session.interface';

export class SessionMapper {
  /** The token comes straight from the mint: it is never stored, so the record has none. */
  static toResponseDto(
    record: ISessionRecord,
    livekitUrl: string,
    participantToken: string,
  ): SessionResponseDto {
    const dto = new SessionResponseDto();
    dto.sessionId = record.id;
    dto.livekitUrl = livekitUrl;
    dto.participantToken = participantToken;
    dto.roomName = record.roomName;
    dto.type = record.type;
    dto.status = record.status;
    dto.agentName = record.agentName;
    return dto;
  }
}
