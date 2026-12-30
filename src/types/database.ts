export type UserRole = 'admin' | 'member';
export type UserStatus = 'pending' | 'approved' | 'rejected' | 'locked';
export type ConnectionStatus = 'connected' | 'reconnecting';

export interface UserProfile {
  id: string;
  email: string;
  display_name: string;
  avatar_url: string | null;
  role: UserRole;
  status: UserStatus;
  profile_customized: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApprovedMemberSummary {
  id: string;
  display_name: string;
  avatar_url: string | null;
  role: UserRole;
  in_room_id: string | null;
  in_room_name: string | null;
  in_temporary_room: boolean;
  is_screen_sharing: boolean;
}

export interface RoomParticipantSummary {
  user_id: string;
  display_name: string;
  avatar_url: string | null;
  role: UserRole;
  connection_status: ConnectionStatus;
  is_screen_sharing: boolean;
  joined_at: string;
}

export interface PublicRoom {
  id: string;
  name: string;
  sort_order: number;
  max_participants: number;
  is_temporary: boolean;
  created_at: string;
  participant_count: number;
}

export interface RoomWithParticipants extends PublicRoom {
  participants: RoomParticipantSummary[];
  participants_hidden: boolean;
}

export interface RoomParticipant {
  id: string;
  room_id: string;
  user_id: string;
  connection_status: ConnectionStatus;
  is_screen_sharing: boolean;
  joined_at: string;
  disconnected_at: string | null;
}

export interface RoomMessage {
  id: string;
  room_id: string;
  sender_id: string;
  reply_to_id: string | null;
  content: string | null;
  image_path: string | null;
  is_edited: boolean;
  is_revoked: boolean;
  created_at: string;
  updated_at: string;
}

export interface ReactionUserInfo {
  id: string;
  display_name: string;
}

export interface MessageReactionSummary {
  emoji: string;
  count: number;
  reacted_by_me: boolean;
  users: ReactionUserInfo[];
}

export interface ReplyPreview {
  id: string;
  sender_name: string;
  content: string | null;
  has_image: boolean;
  is_revoked: boolean;
}

export interface ChatMessageItem {
  id: string;
  room_id: string;
  sender_id: string;
  sender_name: string;
  sender_avatar_url: string | null;
  reply_to_id: string | null;
  reply_preview: ReplyPreview | null;
  content: string | null;
  image_url: string | null;
  is_edited: boolean;
  is_revoked: boolean;
  is_ai?: boolean;
  reactions: MessageReactionSummary[];
  created_at: string;
}
